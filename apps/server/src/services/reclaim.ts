// Reclaiming stored bytes (design phase 3, section 4): blobs no version refers to are deleted, by mark and sweep.
//
// An upload that reuses a blob does not send it again, and its version refers to the blob only when the upload
// completes. So: creating an upload holds the blobs it reuses until the upload expires; the hourly job marks blobs
// that nothing refers to and nothing holds; 24 hours later it deletes those still unreferenced, each with its row
// locked and checked again; and completing an upload locks the rows of every blob it needs and fails if one is gone.
import { blobs, storageDeletions } from '@artifact-center/db';
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { bucketStore } from './buckets';

const GRACE_MS = 24 * 60 * 60_000;
/** Blobs younger than this are left alone: their upload may still be completing. */
const MIN_AGE_MS = 60 * 60_000;
const BATCH = 500;
const KEEP_FINISHED_MS = 30 * 86_400_000;

const unreferenced = sql`NOT EXISTS (SELECT 1 FROM version_files vf WHERE vf.sha256 = ${blobs.sha256} AND vf.bucket_id = ${blobs.bucketId})`;

/** Holds blobs an upload reuses until it expires, and clears their mark. */
export async function holdBlobs(ctx: AppContext, bucketId: string, shas: string[], until: Date): Promise<void> {
  if (shas.length === 0) return;
  await ctx.db
    .update(blobs)
    .set({ heldUntil: until, orphanedAt: null })
    .where(
      and(
        eq(blobs.bucketId, bucketId),
        inArray(blobs.sha256, shas),
        or(isNull(blobs.heldUntil), lt(blobs.heldUntil, until)),
      ),
    );
}

/** Marks blobs nothing refers to or holds, and unmarks marked ones that are referenced again. */
async function mark(ctx: AppContext): Promise<number> {
  const now = ctx.now();
  await ctx.db
    .update(blobs)
    .set({ orphanedAt: null })
    .where(and(isNotNull(blobs.orphanedAt), sql`NOT (${unreferenced})`));
  const marked = await ctx.db.execute(sql`
    UPDATE ${blobs} SET orphaned_at = ${now}
    WHERE (${blobs.bucketId}, ${blobs.sha256}) IN (
      SELECT ${blobs.bucketId}, ${blobs.sha256} FROM ${blobs}
      WHERE ${blobs.orphanedAt} IS NULL
        AND ${blobs.createdAt} < ${new Date(now.getTime() - MIN_AGE_MS)}
        AND (${blobs.heldUntil} IS NULL OR ${blobs.heldUntil} < ${now})
        AND ${unreferenced}
      LIMIT 5000
    )`);
  return marked.rowCount ?? 0;
}

/** Deletes one marked blob if it is still garbage, with its row locked; queues its object for deletion. */
async function sweepOne(
  ctx: AppContext,
  bucketId: string,
  sha256: string,
): Promise<{ key: string; size: number } | null> {
  const now = ctx.now();
  const which = and(eq(blobs.bucketId, bucketId), eq(blobs.sha256, sha256));
  return ctx.db.transaction(async (tx) => {
    // Completing an upload holds this row FOR SHARE: the lock waits for it, and the checks below run afterwards.
    const [row] = await tx.select().from(blobs).where(which).for('update');
    if (!row?.orphanedAt || row.orphanedAt.getTime() > now.getTime() - GRACE_MS) return null;
    if (row.heldUntil && row.heldUntil.getTime() >= now.getTime()) return null;
    const referenced = await tx.execute(
      sql`SELECT 1 FROM version_files WHERE sha256 = ${sha256} AND bucket_id = ${bucketId} LIMIT 1`,
    );
    if ((referenced.rowCount ?? 0) > 0) return null;
    await tx.delete(blobs).where(which);
    await tx
      .insert(storageDeletions)
      .values({ storageKey: row.storageKey, bucketId, size: row.size, createdAt: now })
      .onConflictDoNothing();
    return { key: row.storageKey, size: row.size };
  });
}

/** Deletes queued objects from storage; failures stay queued for the next run. */
async function deleteQueued(ctx: AppContext, deadline: number): Promise<number> {
  let done = 0;
  while (Date.now() < deadline) {
    const queued = await ctx.db
      .select({ key: storageDeletions.storageKey, bucketId: storageDeletions.bucketId })
      .from(storageDeletions)
      .where(and(isNull(storageDeletions.deletedAt), lt(storageDeletions.attempts, 20)))
      .limit(BATCH);
    if (queued.length === 0) break;
    for (const { key, bucketId } of queued) {
      try {
        await (await bucketStore(ctx, bucketId)).delete(key);
        await ctx.db.update(storageDeletions).set({ deletedAt: ctx.now() }).where(eq(storageDeletions.storageKey, key));
        done += 1;
      } catch (error) {
        console.error('[reclaim] could not delete', key, error);
        await ctx.db
          .update(storageDeletions)
          .set({ attempts: sql`${storageDeletions.attempts} + 1` })
          .where(eq(storageDeletions.storageKey, key));
      }
    }
    if (queued.length < BATCH) break;
  }
  return done;
}

/** Hourly: mark, sweep what was marked more than 24 hours ago, and delete the queued objects. */
export async function reclaimStorage(
  ctx: AppContext,
  deadline: number,
): Promise<{ marked: number; deleted: number; bytes: number }> {
  const marked = await mark(ctx);
  const now = ctx.now();
  let deleted = 0;
  let bytes = 0;
  while (Date.now() < deadline) {
    const candidates = await ctx.db
      .select({ bucketId: blobs.bucketId, sha256: blobs.sha256 })
      .from(blobs)
      .where(
        and(
          isNotNull(blobs.orphanedAt),
          lt(blobs.orphanedAt, new Date(now.getTime() - GRACE_MS)),
          or(isNull(blobs.heldUntil), lt(blobs.heldUntil, now)),
        ),
      )
      .limit(BATCH);
    if (candidates.length === 0) break;
    let swept = 0;
    for (const { bucketId, sha256 } of candidates) {
      const gone = await sweepOne(ctx, bucketId, sha256);
      if (gone) {
        deleted += 1;
        bytes += gone.size;
        swept += 1;
      }
    }
    if (candidates.length < BATCH || swept === 0) break;
  }
  await deleteQueued(ctx, deadline);
  await ctx.db
    .delete(storageDeletions)
    .where(
      and(
        isNotNull(storageDeletions.deletedAt),
        lt(storageDeletions.deletedAt, new Date(now.getTime() - KEEP_FINISHED_MS)),
      ),
    );
  return { marked, deleted, bytes };
}
