// Access logs (design phase 3, section 2): who opened an artifact, for its managers and for cleaning up unused ones.
import { createHmac } from 'node:crypto';
import { AppError } from '@artifact-center/core';
import { accessLog, artifacts, tempLinks, user as userTable, type ViewVia } from '@artifact-center/db';
import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  max,
  or,
  sql,
} from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, canRead, isSharedWith, loadArtifact, loadManaged, notFound, teamRoleOf } from './access';

const BUCKET_SECONDS = 30 * 60;
const LAST_VIEWED_STEP_MS = 60 * 60_000;
const RECENT_MAX = 10_000;
/**
 * Anonymous viewers recorded per artifact in one 30-minute window. Visitors choose their user agent (and, without a
 * proxy in front, their forwarded address), so this bounds how fast anyone can grow the log or inflate the counts.
 */
const ANONYMOUS_PER_BUCKET = 200;

/** Repeats seen by this server instance, so most of them skip the database. Key → bucket. */
const recent = new Map<string, number>();

export interface Viewer {
  /** A signed-in person. */
  userId?: string | null;
  /** A temporary link. */
  linkId?: string | null;
  /** For anonymous visitors: the client address and user agent, hashed with a daily key and never stored. */
  ip?: string | null;
  userAgent?: string | null;
}

/** The key of the day for anonymous visitors: derived from the server secret and the date, the same on every instance. */
function dayKey(ctx: AppContext, now: Date): Buffer {
  return createHmac('sha256', ctx.config.contentTokenSecret)
    .update(`visitor:${now.toISOString().slice(0, 10)}`)
    .digest();
}

export function viewerKey(ctx: AppContext, viewer: Viewer, now: Date): string {
  if (viewer.userId) return `user:${viewer.userId}`;
  if (viewer.linkId) return `link:${viewer.linkId}`;
  const hash = createHmac('sha256', dayKey(ctx, now))
    .update(`${viewer.ip ?? ''}|${viewer.userAgent ?? ''}`)
    .digest('base64url');
  return `anon:${hash.slice(0, 22)}`;
}

async function viaOf(ctx: AppContext, artifact: ArtifactRow, viewer: Viewer): Promise<ViewVia> {
  if (viewer.linkId) return 'link';
  if (!viewer.userId) return 'public';
  if (!artifact.teamId && artifact.ownerId === viewer.userId) return 'owner';
  if (artifact.teamId && (await teamRoleOf(ctx, artifact.teamId, viewer.userId))) return 'team';
  const [person] = await ctx.db
    .select({ email: userTable.email })
    .from(userTable)
    .where(eq(userTable.id, viewer.userId))
    .limit(1);
  if (person && (await isSharedWith(ctx, artifact.id, person.email))) return 'share';
  return 'public';
}

/**
 * Records a view after the response. Repeats by the same viewer in the same 30-minute window are dropped, in memory on
 * this instance and by the unique index across instances. Also moves `last_viewed_at` forward (at most once an hour).
 */
export function recordView(ctx: AppContext, artifact: ArtifactRow, version: number | null, viewer: Viewer): void {
  const now = ctx.now();
  const bucket = Math.floor(now.getTime() / 1000 / BUCKET_SECONDS);
  const key = viewerKey(ctx, viewer, now);
  const cacheKey = `${artifact.id}|${key}`;
  if (recent.get(cacheKey) === bucket) return;
  recent.delete(cacheKey);
  recent.set(cacheKey, bucket);
  if (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value!);
  ctx.defer(
    (async () => {
      if (key.startsWith('anon:')) {
        const [row] = await ctx.db
          .select({ n: count() })
          .from(accessLog)
          .where(
            and(
              eq(accessLog.artifactId, artifact.id),
              eq(accessLog.bucket, bucket),
              like(accessLog.viewerKey, 'anon:%'),
            ),
          );
        if ((row?.n ?? 0) >= ANONYMOUS_PER_BUCKET) return;
      }
      const via = await viaOf(ctx, artifact, viewer);
      await ctx.db
        .insert(accessLog)
        .values({
          artifactId: artifact.id,
          version,
          at: now,
          userId: viewer.userId ?? null,
          linkId: viewer.linkId ?? null,
          via,
          viewerKey: key,
          bucket,
        })
        .onConflictDoNothing();
      await ctx.db
        .update(artifacts)
        .set({ lastViewedAt: now })
        .where(
          and(
            eq(artifacts.id, artifact.id),
            or(
              isNull(artifacts.lastViewedAt),
              lt(artifacts.lastViewedAt, new Date(now.getTime() - LAST_VIEWED_STEP_MS)),
            ),
          ),
        );
    })().catch((error) => console.error('[views] could not record a view', error)),
  );
}

/** The viewer page says it showed an artifact (with the person's session, or anonymously for a public artifact). */
export async function viewedInViewer(
  ctx: AppContext,
  principal: Principal | null,
  id: string,
  body: Record<string, unknown>,
  client: { ip: string | null; userAgent: string | null },
) {
  const artifact = await loadArtifact(ctx, id);
  const version = typeof body.version === 'number' && Number.isSafeInteger(body.version) ? body.version : null;
  const person = principal ? { id: principal.user.id, email: principal.user.email } : null;
  if (!artifact || !(await canRead(ctx, artifact, person, version))) throw notFound();
  recordView(ctx, artifact, version, principal ? { userId: principal.user.id } : client);
  return { ok: true as const };
}

/** Views in the last `days` days, for people who manage the artifact. */
export async function viewsOf(ctx: AppContext, principal: Principal, id: string, daysParam: string | undefined) {
  const artifact = await loadManaged(ctx, id, principal, { allowDeleted: true });
  const days = daysParam === undefined ? 30 : Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > ctx.config.accessLogDays) {
    throw new AppError(400, 'INVALID_DAYS', {
      en: `days must be a whole number from 1 to ${ctx.config.accessLogDays}.`,
      zh: `days 必须是 1 到 ${ctx.config.accessLogDays} 之间的整数。`,
    });
  }
  const now = ctx.now();
  const since = new Date(now.getTime() - days * 86_400_000);
  const where = and(eq(accessLog.artifactId, artifact.id), gte(accessLog.at, since));
  const [totals] = await ctx.db
    .select({ views: count(), viewers: countDistinct(accessLog.viewerKey) })
    .from(accessLog)
    .where(where);
  const [anonymous] = await ctx.db
    .select({ views: count(), viewers: countDistinct(accessLog.viewerKey) })
    .from(accessLog)
    .where(and(where, like(accessLog.viewerKey, 'anon:%')));
  const day = sql<string>`to_char(${accessLog.at} at time zone 'UTC', 'YYYY-MM-DD')`;
  const perDay = await ctx.db.select({ day, views: count() }).from(accessLog).where(where).groupBy(day).orderBy(day);
  const people = await ctx.db
    .select({
      id: userTable.id,
      name: userTable.name,
      email: userTable.email,
      views: count(),
      lastAt: max(accessLog.at),
    })
    .from(accessLog)
    .innerJoin(userTable, eq(userTable.id, accessLog.userId))
    .where(and(where, isNotNull(accessLog.userId)))
    .groupBy(userTable.id, userTable.name, userTable.email)
    .orderBy(desc(max(accessLog.at)))
    .limit(100);
  const links = await ctx.db
    .select({ id: accessLog.linkId, views: count(), lastAt: max(accessLog.at) })
    .from(accessLog)
    .where(and(where, isNotNull(accessLog.linkId)))
    .groupBy(accessLog.linkId)
    .orderBy(desc(max(accessLog.at)))
    .limit(100);
  const labels = links.length
    ? await ctx.db
        .select({ id: tempLinks.id, label: tempLinks.label })
        .from(tempLinks)
        .where(
          inArray(
            tempLinks.id,
            links.map((row) => row.id!),
          ),
        )
    : [];
  // Every day of the period, with zero for days without views.
  const counts = new Map(perDay.map((row) => [row.day, row.views]));
  const series = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    series.push({ day: date, views: counts.get(date) ?? 0 });
  }
  return {
    ok: true as const,
    days,
    views: totals?.views ?? 0,
    viewers: totals?.viewers ?? 0,
    anonymous: { views: anonymous?.views ?? 0, viewers: anonymous?.viewers ?? 0 },
    perDay: series,
    people: people.map((row) => ({ ...row, lastAt: row.lastAt ? new Date(row.lastAt).toISOString() : null })),
    links: links.map((row) => ({
      id: row.id,
      label: labels.find((link) => link.id === row.id)?.label ?? null,
      views: row.views,
      lastAt: row.lastAt ? new Date(row.lastAt).toISOString() : null,
    })),
    lastViewedAt: artifact.lastViewedAt ? artifact.lastViewedAt.toISOString() : null,
  };
}

/** Hourly: deletes records older than the retention period, in batches within the time budget. */
export async function pruneAccessLog(ctx: AppContext, deadline: number): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - ctx.config.accessLogDays * 86_400_000);
  let removed = 0;
  while (Date.now() < deadline) {
    const batch = await ctx.db.execute(
      sql`DELETE FROM ${accessLog} WHERE ${accessLog.id} IN (SELECT ${accessLog.id} FROM ${accessLog} WHERE ${accessLog.at} < ${cutoff} LIMIT 5000)`,
    );
    const n = batch.rowCount ?? 0;
    removed += n;
    if (n < 5000) break;
  }
  return removed;
}
