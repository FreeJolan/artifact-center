// Buckets of one's own (design "later", section 5): administrators register S3-compatible buckets and assign them to
// teams. A team's new content is written to its bucket; every blob records its bucket, and is read from there.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { AppError, randomId } from '@artifact-center/core';
import { blobs, buckets, storageDeletions, teams, uploads } from '@artifact-center/db';
import { type BlobStore, S3BlobStore, type S3Config } from '@artifact-center/storage';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import type { Space } from './quotas';

/** The instance's own storage. */
export const DEFAULT_BUCKET = '';

function key(ctx: AppContext): Buffer {
  return createHash('sha256').update(`artifact-center/bucket-secrets\0${ctx.config.authSecret}`).digest();
}

export function encryptSecret(ctx: AppContext, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(ctx), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
}

export function decryptSecret(ctx: AppContext, sealed: string): string {
  const [iv, tag, data] = sealed.split('.').map((part) => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer];
  const decipher = createDecipheriv('aes-256-gcm', key(ctx), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** Builds the store for a bucket's settings; replaceable in tests. */
let factory: (config: S3Config, id: string) => BlobStore = (config) => new S3BlobStore(config);
export function useBucketStoreFactory(next: (config: S3Config, id: string) => BlobStore): void {
  factory = next;
}

const stores = new WeakMap<AppContext, Map<string, BlobStore>>();

/** The store for a bucket: the instance's for the default, else one built from the bucket's settings (kept). */
export async function bucketStore(ctx: AppContext, bucketId: string): Promise<BlobStore> {
  if (bucketId === DEFAULT_BUCKET) return ctx.store;
  let byId = stores.get(ctx);
  if (!byId) {
    byId = new Map();
    stores.set(ctx, byId);
  }
  const cached = byId.get(bucketId);
  if (cached) return cached;
  const [row] = await ctx.db.select().from(buckets).where(eq(buckets.id, bucketId)).limit(1);
  if (!row) throw new Error(`Bucket ${bucketId} is not registered.`);
  const store = factory(
    {
      endpoint: row.endpoint ?? undefined,
      region: row.region,
      bucket: row.bucket,
      forcePathStyle: row.forcePathStyle,
      accessKeyId: row.accessKeyId,
      secretAccessKey: decryptSecret(ctx, row.secretEncrypted),
    },
    row.id,
  );
  byId.set(bucketId, store);
  return store;
}

/** Where a space's new content goes: its team's bucket, else the instance's storage. */
export async function bucketOfSpace(ctx: AppContext, space: Space): Promise<string> {
  if (space.kind !== 'team') return DEFAULT_BUCKET;
  const [row] = await ctx.db.select({ bucketId: teams.bucketId }).from(teams).where(eq(teams.id, space.id)).limit(1);
  return row?.bucketId ?? DEFAULT_BUCKET;
}

function bucketView(row: typeof buckets.$inferSelect, teamSlugs: string[], blobCount: number) {
  return {
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    forcePathStyle: row.forcePathStyle,
    accessKeyId: row.accessKeyId,
    teams: teamSlugs,
    blobs: blobCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listBuckets(ctx: AppContext) {
  const rows = await ctx.db.select().from(buckets).orderBy(buckets.name);
  const result = [];
  for (const row of rows) {
    const assigned = await ctx.db
      .select({ slug: teams.slug })
      .from(teams)
      .where(and(eq(teams.bucketId, row.id), isNull(teams.deletedAt)));
    const [stored] = await ctx.db.select({ n: count() }).from(blobs).where(eq(blobs.bucketId, row.id));
    result.push(
      bucketView(
        row,
        assigned.map((team) => team.slug),
        stored?.n ?? 0,
      ),
    );
  }
  return { ok: true as const, buckets: result };
}

function badBucket(message: string): AppError {
  return new AppError(400, 'INVALID_BUCKET', { en: message, zh: message });
}

/** Registers a bucket after writing, reading and deleting a probe object in it. */
export async function createBucket(ctx: AppContext, userId: string, body: Record<string, unknown>) {
  const text = (field: string, required = true) => {
    const value = typeof body[field] === 'string' ? (body[field] as string).trim() : '';
    if (required && !value) throw badBucket(`${field} is required.`);
    return value;
  };
  const name = text('name').slice(0, 80);
  const endpoint = text('endpoint', false);
  if (endpoint && !/^https?:\/\/[^\s/]+/.test(endpoint)) throw badBucket('endpoint must be an http(s) URL.');
  const config: S3Config = {
    endpoint: endpoint || undefined,
    region: text('region'),
    bucket: text('bucket'),
    forcePathStyle: body.forcePathStyle === true,
    accessKeyId: text('accessKeyId'),
    secretAccessKey: text('secretAccessKey'),
  };
  const id = randomId(12);
  const store = factory(config, id);
  const probe = `probe/${randomId(16)}`;
  try {
    const bytes = Buffer.from('artifact-center bucket check');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await store.writeVerified(probe, new Response(bytes).body!, bytes.length, sha256);
    const read = await store.get(probe);
    if (!read) throw new Error('the probe object could not be read back');
    await read.body.cancel();
    await store.delete(probe);
  } catch (error) {
    throw new AppError(400, 'BUCKET_CHECK_FAILED', {
      en: `Artifact Center could not write, read and delete a test object in this bucket: ${(error as Error).message}`,
      zh: `Artifact Center 无法在这个存储桶里写入、读取并删除测试对象：${(error as Error).message}`,
    });
  }
  await ctx.db.insert(buckets).values({
    id,
    name,
    endpoint: config.endpoint ?? null,
    region: config.region,
    bucket: config.bucket,
    forcePathStyle: config.forcePathStyle ?? false,
    accessKeyId: config.accessKeyId,
    secretEncrypted: encryptSecret(ctx, config.secretAccessKey),
    createdBy: userId,
    createdAt: ctx.now(),
  });
  return listBuckets(ctx);
}

/**
 * Removes a bucket that holds nothing, is assigned to no team, and that no open upload or queued deletion still uses
 * (those would fail, or leave objects behind). Deleted teams let go of it.
 */
export async function deleteBucket(ctx: AppContext, id: string) {
  const [stored] = await ctx.db.select({ n: count() }).from(blobs).where(eq(blobs.bucketId, id));
  const [assigned] = await ctx.db
    .select({ n: count() })
    .from(teams)
    .where(and(eq(teams.bucketId, id), isNull(teams.deletedAt)));
  const [open] = await ctx.db
    .select({ n: count() })
    .from(uploads)
    .where(and(eq(uploads.bucketId, id), eq(uploads.status, 'open')));
  const [queued] = await ctx.db
    .select({ n: count() })
    .from(storageDeletions)
    .where(and(eq(storageDeletions.bucketId, id), isNull(storageDeletions.deletedAt)));
  if ((stored?.n ?? 0) + (assigned?.n ?? 0) + (open?.n ?? 0) + (queued?.n ?? 0) > 0) {
    throw new AppError(409, 'BUCKET_IN_USE', {
      en: 'This bucket still holds content, is assigned to a team, or has uploads or deletions in progress.',
      zh: '这个存储桶里还有内容、仍分配给了团队，或者还有进行中的上传或删除。',
    });
  }
  await ctx.db.update(teams).set({ bucketId: null }).where(eq(teams.bucketId, id));
  await ctx.db.delete(buckets).where(eq(buckets.id, id));
  stores.get(ctx)?.delete(id);
  return listBuckets(ctx);
}

/** Assigns a bucket to a team (null: the instance's storage). Content already stored stays where it is. */
export async function assignTeamBucket(ctx: AppContext, teamId: string, bucketId: unknown) {
  if (bucketId !== null) {
    const [row] =
      typeof bucketId === 'string' ? await ctx.db.select().from(buckets).where(eq(buckets.id, bucketId)).limit(1) : [];
    if (!row) throw new AppError(404, 'BUCKET_NOT_FOUND', { en: 'No such bucket.', zh: '没有这个存储桶。' });
  }
  await ctx.db
    .update(teams)
    .set({ bucketId: bucketId as string | null })
    .where(eq(teams.id, teamId));
}
