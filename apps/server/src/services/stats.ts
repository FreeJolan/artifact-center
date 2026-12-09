// Statistics for administrators (design phase 3, section 6). Computed on request and cached for 5 minutes per server
// instance.
import { accessLog, artifacts, blobs, storageDeletions, teams, user as userTable, versions } from '@artifact-center/db';
import { and, count, desc, eq, gte, isNotNull, isNull, sql, sum } from 'drizzle-orm';
import type { AppContext } from '../context';

const CACHE_MS = 5 * 60_000;
const DAYS = 30;
const cache = new WeakMap<AppContext, { at: number; value: Awaited<ReturnType<typeof compute>> }>();

const num = (value: unknown) => Number(value ?? 0);

async function compute(ctx: AppContext) {
  const now = ctx.now();
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const [people] = await ctx.db.select({ n: count() }).from(userTable);
  // Active: signed in (a session was used) or published in the period.
  const active = await ctx.db.execute(sql`
    SELECT count(DISTINCT id)::int AS n FROM (
      SELECT user_id AS id FROM session WHERE updated_at >= ${since}
      UNION SELECT created_by AS id FROM versions WHERE created_at >= ${since}
    ) a`);
  const [teamCount] = await ctx.db.select({ n: count() }).from(teams).where(isNull(teams.deletedAt));
  const [live] = await ctx.db
    .select({ n: count() })
    .from(artifacts)
    .where(and(isNull(artifacts.deletedAt), isNull(artifacts.blockedAt)));
  const [deleted] = await ctx.db.select({ n: count() }).from(artifacts).where(isNotNull(artifacts.deletedAt));
  const [blocked] = await ctx.db.select({ n: count() }).from(artifacts).where(isNotNull(artifacts.blockedAt));
  const [versionCount] = await ctx.db.select({ n: count() }).from(versions);
  const [counted] = await ctx.db.select({ bytes: sum(artifacts.storageBytes) }).from(artifacts);
  const [stored] = await ctx.db.select({ bytes: sum(blobs.size) }).from(blobs);
  const [reclaimed] = await ctx.db
    .select({ bytes: sum(storageDeletions.size) })
    .from(storageDeletions)
    .where(gte(storageDeletions.deletedAt, since));

  const dayOf = (column: typeof versions.createdAt | typeof accessLog.at) =>
    sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD')`;
  const publishes = await ctx.db
    .select({ day: dayOf(versions.createdAt), n: count() })
    .from(versions)
    .where(gte(versions.createdAt, since))
    .groupBy(dayOf(versions.createdAt));
  const views = await ctx.db
    .select({ day: dayOf(accessLog.at), n: count() })
    .from(accessLog)
    .where(gte(accessLog.at, since))
    .groupBy(dayOf(accessLog.at));
  const days = [];
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    const day = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    days.push({
      day,
      publishes: publishes.find((row) => row.day === day)?.n ?? 0,
      views: views.find((row) => row.day === day)?.n ?? 0,
    });
  }

  const topViewed = await ctx.db
    .select({ id: artifacts.id, title: artifacts.title, owner: userTable.email, views: count() })
    .from(accessLog)
    .innerJoin(artifacts, eq(artifacts.id, accessLog.artifactId))
    .innerJoin(userTable, eq(userTable.id, artifacts.ownerId))
    .where(gte(accessLog.at, since))
    .groupBy(artifacts.id, artifacts.title, userTable.email)
    .orderBy(desc(count()))
    .limit(10);
  const largest = await ctx.db
    .select({ id: artifacts.id, title: artifacts.title, owner: userTable.email, bytes: artifacts.storageBytes })
    .from(artifacts)
    .innerJoin(userTable, eq(userTable.id, artifacts.ownerId))
    .orderBy(desc(artifacts.storageBytes))
    .limit(10);
  const peopleBytes = sum(artifacts.storageBytes);
  const topPeople = await ctx.db
    .select({ id: userTable.id, email: userTable.email, name: userTable.name, bytes: peopleBytes })
    .from(artifacts)
    .innerJoin(userTable, eq(userTable.id, artifacts.ownerId))
    .where(isNull(artifacts.teamId))
    .groupBy(userTable.id, userTable.email, userTable.name)
    .orderBy(desc(peopleBytes))
    .limit(10);
  const topTeams = await ctx.db
    .select({ slug: teams.slug, name: teams.name, bytes: peopleBytes })
    .from(artifacts)
    .innerJoin(teams, eq(teams.id, artifacts.teamId))
    .groupBy(teams.slug, teams.name)
    .orderBy(desc(peopleBytes))
    .limit(10);

  return {
    ok: true as const,
    days: DAYS,
    computedAt: now.toISOString(),
    people: { total: people?.n ?? 0, active: num((active.rows[0] as { n?: number } | undefined)?.n) },
    teams: teamCount?.n ?? 0,
    artifacts: { live: live?.n ?? 0, deleted: deleted?.n ?? 0, blocked: blocked?.n ?? 0 },
    versions: versionCount?.n ?? 0,
    storage: { counted: num(counted?.bytes), stored: num(stored?.bytes), reclaimed: num(reclaimed?.bytes) },
    activity: days,
    topViewed,
    largest: largest.map((row) => ({ ...row, bytes: num(row.bytes) })),
    topPeople: topPeople.map((row) => ({ ...row, bytes: num(row.bytes) })),
    topTeams: topTeams.map((row) => ({ ...row, bytes: num(row.bytes) })),
  };
}

export async function instanceStats(ctx: AppContext, fresh = false) {
  const cached = cache.get(ctx);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = await compute(ctx);
  cache.set(ctx, { at: Date.now(), value });
  return value;
}
