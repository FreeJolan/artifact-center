// Cleanup policies (design phase 3, section 5): keep at most N versions, delete old versions, move unused artifacts to
// the trash, and purge the trash after a while. Nothing is cleaned up unless someone turns a rule on.
import { AppError } from '@artifact-center/core';
import { artifacts, cleanupPolicies, teamMembers, teams, tempLinks, versionFiles, versions } from '@artifact-center/db';
import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { deleteArtifactImages } from './comment-images';
import { releaseDomainsOf } from './domains';
import { notify } from './notifications';
import { getInstanceSettings, type Space } from './quotas';

export interface CleanupPolicy {
  /** Keep the newest N versions. */
  keepVersions: number | null;
  /** Delete versions older than D days. */
  versionDays: number | null;
  /** Move artifacts nobody opened for D days to the trash. */
  unusedDays: number | null;
}

export type PolicyOwner = { kind: 'instance' } | Space;

const OFF: CleanupPolicy = { keepVersions: null, versionDays: null, unusedDays: null };
const RULES: Record<keyof CleanupPolicy, [number, number]> = {
  keepVersions: [1, 1000],
  versionDays: [1, 3650],
  unusedDays: [7, 3650],
};
/** Versions younger than this are always kept. */
const YOUNG_MS = 24 * 60 * 60_000;
const DAY_MS = 86_400_000;

function ownerId(owner: PolicyOwner): string {
  return owner.kind === 'instance' ? '' : owner.id;
}

export function parsePolicy(body: Record<string, unknown>): CleanupPolicy {
  const policy = { ...OFF };
  for (const [key, [min, max]] of Object.entries(RULES) as [keyof CleanupPolicy, [number, number]][]) {
    const value = body[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new AppError(400, 'INVALID_POLICY', {
        en: `${key} must be empty or a whole number from ${min} to ${max}.`,
        zh: `${key} 必须为空，或者是 ${min} 到 ${max} 之间的整数。`,
      });
    }
    policy[key] = value;
  }
  return policy;
}

async function policyRow(ctx: AppContext, owner: PolicyOwner): Promise<CleanupPolicy | null> {
  const [row] = await ctx.db
    .select()
    .from(cleanupPolicies)
    .where(and(eq(cleanupPolicies.ownerKind, owner.kind), eq(cleanupPolicies.ownerId, ownerId(owner))))
    .limit(1);
  return row ? { keepVersions: row.keepVersions, versionDays: row.versionDays, unusedDays: row.unusedDays } : null;
}

/** A space's own policy (or null when it follows the instance's), and the instance's. */
export async function getPolicy(ctx: AppContext, owner: PolicyOwner) {
  const instance = (await policyRow(ctx, { kind: 'instance' })) ?? OFF;
  if (owner.kind === 'instance') return { ok: true as const, policy: instance, instance };
  return { ok: true as const, policy: await policyRow(ctx, owner), instance };
}

/** Which artifacts a policy applies to, as SQL on `artifacts`. */
function scope(owner: PolicyOwner) {
  if (owner.kind === 'team') return sql`${artifacts.teamId} = ${owner.id}`;
  if (owner.kind === 'user') return sql`${artifacts.ownerId} = ${owner.id} AND ${artifacts.teamId} IS NULL`;
  // The instance policy: artifacts whose space has no policy of its own.
  return sql`NOT EXISTS (
    SELECT 1 FROM ${cleanupPolicies} p
    WHERE (${artifacts.teamId} IS NOT NULL AND p.owner_kind = 'team' AND p.owner_id = ${artifacts.teamId})
       OR (${artifacts.teamId} IS NULL AND p.owner_kind = 'user' AND p.owner_id = ${artifacts.ownerId}))`;
}

/** Versions the policy removes now: never the latest, never one younger than a day. */
function removableVersions(ctx: AppContext, owner: PolicyOwner, policy: CleanupPolicy, limit: number) {
  const now = ctx.now();
  const rules = [];
  if (policy.keepVersions !== null) {
    rules.push(
      sql`(SELECT count(*) FROM ${versions} newer WHERE newer.artifact_id = ${versions.artifactId} AND newer.lang IS NOT DISTINCT FROM ${versions.lang} AND newer.number > ${versions.number}) >= ${policy.keepVersions}`,
    );
  }
  if (policy.versionDays !== null) {
    rules.push(sql`${versions.createdAt} < ${new Date(now.getTime() - policy.versionDays * DAY_MS)}`);
  }
  if (rules.length === 0) return Promise.resolve([]);
  return ctx.db
    .select({ artifactId: versions.artifactId, number: versions.number })
    .from(versions)
    .innerJoin(artifacts, eq(artifacts.id, versions.artifactId))
    .where(
      and(
        scope(owner),
        sql`${artifacts.deletedAt} IS NULL`,
        // An administrator's takedown freezes the artifact, its history included.
        sql`${artifacts.blockedAt} IS NULL`,
        sql`${versions.number} <> ${artifacts.latestVersion}`,
        // Nor the latest version of a language line.
        sql`NOT EXISTS (
          SELECT 1 FROM artifact_languages al
          WHERE al.artifact_id = ${versions.artifactId} AND al.latest_version = ${versions.number})`,
        // A temporary link pinned to the version keeps it until the link ends.
        sql`NOT EXISTS (
          SELECT 1 FROM ${tempLinks} l
          WHERE l.artifact_id = ${versions.artifactId} AND l.version = ${versions.number}
            AND l.revoked_at IS NULL AND l.expires_at > ${now})`,
        lt(versions.createdAt, new Date(now.getTime() - YOUNG_MS)),
        sql`(${sql.join(rules, sql` OR `)})`,
      ),
    )
    .limit(limit);
}

function unusedCondition(ctx: AppContext, owner: PolicyOwner, days: number) {
  const cutoff = new Date(ctx.now().getTime() - days * DAY_MS);
  return and(
    scope(owner),
    sql`${artifacts.deletedAt} IS NULL`,
    sql`${artifacts.blockedAt} IS NULL`,
    eq(artifacts.keep, false),
    sql`GREATEST(COALESCE(${artifacts.lastViewedAt}, ${artifacts.updatedAt}), ${artifacts.updatedAt}) < ${cutoff}`,
  );
}

/** What a policy would remove right now (shown before it is saved). */
export async function previewPolicy(ctx: AppContext, owner: PolicyOwner, policy: CleanupPolicy) {
  const removable = await removableVersions(ctx, owner, policy, 100_000);
  let unused = 0;
  if (policy.unusedDays !== null) {
    const [row] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(artifacts)
      .where(unusedCondition(ctx, owner, policy.unusedDays));
    unused = row?.n ?? 0;
  }
  return { versions: removable.length, artifacts: unused };
}

/** Saves a policy (`policy: null` follows the instance's again), or with `dryRun` only says what it would remove. */
export async function setPolicy(ctx: AppContext, userId: string, owner: PolicyOwner, body: Record<string, unknown>) {
  if (body.policy === null && owner.kind !== 'instance') {
    await ctx.db
      .delete(cleanupPolicies)
      .where(and(eq(cleanupPolicies.ownerKind, owner.kind), eq(cleanupPolicies.ownerId, ownerId(owner))));
    return { ...(await getPolicy(ctx, owner)), wouldRemove: null };
  }
  const policy = parsePolicy((body.policy ?? {}) as Record<string, unknown>);
  const wouldRemove = await previewPolicy(ctx, owner, policy);
  if (body.dryRun === true) return { ok: true as const, wouldRemove };
  const values = { ...policy, updatedBy: userId, updatedAt: ctx.now() };
  await ctx.db
    .insert(cleanupPolicies)
    .values({ ownerKind: owner.kind, ownerId: ownerId(owner), ...values })
    .onConflictDoUpdate({ target: [cleanupPolicies.ownerKind, cleanupPolicies.ownerId], set: values });
  return { ...(await getPolicy(ctx, owner)), wouldRemove };
}

/**
 * Removes versions and recomputes the artifacts' storage exactly (the bytes are reclaimed later). The artifact's row is
 * locked first, so a completing upload is either fully counted or waits, and the recount sees what it committed.
 */
async function removeVersions(ctx: AppContext, rows: { artifactId: string; number: number }[]): Promise<void> {
  const byArtifact = new Map<string, number[]>();
  for (const row of rows) byArtifact.set(row.artifactId, [...(byArtifact.get(row.artifactId) ?? []), row.number]);
  for (const [artifactId, numbers] of byArtifact) {
    await ctx.db.transaction(async (tx) => {
      await tx.select({ id: artifacts.id }).from(artifacts).where(eq(artifacts.id, artifactId)).for('update');
      await tx
        .delete(versionFiles)
        .where(and(eq(versionFiles.artifactId, artifactId), inArray(versionFiles.version, numbers)));
      await tx.delete(versions).where(and(eq(versions.artifactId, artifactId), inArray(versions.number, numbers)));
      await tx.execute(sql`
        UPDATE ${artifacts} SET storage_bytes = COALESCE((
          SELECT sum(size) FROM (SELECT DISTINCT bucket_id, sha256, size FROM ${versionFiles} WHERE artifact_id = ${artifactId}) d
        ), 0)
        WHERE ${artifacts.id} = ${artifactId}`);
    });
  }
}

/** Tells the owner (or the team's admins) which artifacts were moved to the trash. */
async function tellTrashed(
  ctx: AppContext,
  owner: Space,
  trashed: { id: string; title: string; ownerId: string; teamId: string | null }[],
  days: number,
) {
  let userIds: string[] = [];
  let team: { id: string; slug: string; name: string } | undefined;
  if (owner.kind === 'team') {
    [team] = await ctx.db
      .select({ id: teams.id, slug: teams.slug, name: teams.name })
      .from(teams)
      .where(eq(teams.id, owner.id));
    const admins = await ctx.db
      .select({ id: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, owner.id), eq(teamMembers.role, 'admin')));
    userIds = admins.map((row) => row.id);
  } else {
    userIds = [owner.id];
  }
  const titles = trashed.slice(0, 5).map((item) => `“${item.title}”`);
  if (trashed.length > 5) titles.push(`+${trashed.length - 5}`);
  await notify(ctx, {
    kind: 'cleanup.trashed',
    actor: null,
    team,
    userIds,
    extra: {
      count: trashed.length,
      days,
      titles: titles.join(', '),
      url: team ? `${ctx.config.appUrl}/teams/${team.slug}?deleted=1` : `${ctx.config.appUrl}/?deleted=1`,
    },
  });
}

/** Hourly: applies every policy, then purges the trash. Returns what it removed. */
export async function runCleanupPolicies(ctx: AppContext, deadline: number) {
  const rows = await ctx.db.select().from(cleanupPolicies);
  const owners: [PolicyOwner, CleanupPolicy][] = rows.map((row) => [
    row.ownerKind === 'instance' ? { kind: 'instance' } : { kind: row.ownerKind, id: row.ownerId },
    { keepVersions: row.keepVersions, versionDays: row.versionDays, unusedDays: row.unusedDays },
  ]);
  let removedVersions = 0;
  let trashedArtifacts = 0;
  for (const [owner, policy] of owners) {
    while (Date.now() < deadline) {
      const batch = await removableVersions(ctx, owner, policy, 500);
      if (batch.length === 0) break;
      await removeVersions(ctx, batch);
      removedVersions += batch.length;
      if (batch.length < 500) break;
    }
    if (policy.unusedDays !== null && Date.now() < deadline) {
      const trashed = await ctx.db
        .update(artifacts)
        .set({ deletedAt: ctx.now(), updatedAt: ctx.now() })
        .where(unusedCondition(ctx, owner, policy.unusedDays))
        .returning({ id: artifacts.id, title: artifacts.title, ownerId: artifacts.ownerId, teamId: artifacts.teamId });
      trashedArtifacts += trashed.length;
      // One message per space.
      const spaces = new Map<string, { space: Space; items: typeof trashed }>();
      for (const item of trashed) {
        const space: Space = item.teamId ? { kind: 'team', id: item.teamId } : { kind: 'user', id: item.ownerId };
        const key = `${space.kind}:${space.id}`;
        spaces.set(key, { space, items: [...(spaces.get(key)?.items ?? []), item] });
      }
      for (const { space, items } of spaces.values()) await tellTrashed(ctx, space, items, policy.unusedDays);
    }
  }

  // The trash: deleted artifacts older than the retention are purged.
  let purged = 0;
  const { trashDays } = await getInstanceSettings(ctx);
  if (trashDays !== null) {
    const cutoff = new Date(ctx.now().getTime() - trashDays * DAY_MS);
    // Taken-down artifacts stay for the administrators. The conditions are checked again by the delete itself, so an
    // artifact restored after it was selected is not purged.
    const expired = and(isNotNull(artifacts.deletedAt), lt(artifacts.deletedAt, cutoff), isNull(artifacts.blockedAt));
    while (Date.now() < deadline) {
      const old = await ctx.db.select({ id: artifacts.id }).from(artifacts).where(expired).limit(200);
      if (old.length === 0) break;
      await releaseDomainsOf(
        ctx,
        old.map((row) => row.id),
      );
      const gone = await ctx.db.transaction(async (tx) => {
        const deleted = await tx
          .delete(artifacts)
          .where(
            and(
              inArray(
                artifacts.id,
                old.map((row) => row.id),
              ),
              expired,
            ),
          )
          .returning({ id: artifacts.id });
        const ids = deleted.map((row) => row.id);
        if (ids.length > 0) await tx.delete(versionFiles).where(inArray(versionFiles.artifactId, ids));
        return ids;
      });
      await deleteArtifactImages(ctx, gone);
      purged += gone.length;
      if (old.length < 200) break;
    }
  }
  return { versions: removedVersions, trashed: trashedArtifacts, purged };
}

/** When a deleted artifact will be purged by the trash retention, or null. */
export async function purgeAt(ctx: AppContext, deletedAt: Date | null): Promise<string | null> {
  if (!deletedAt) return null;
  const { trashDays } = await getInstanceSettings(ctx);
  return trashDays === null ? null : new Date(deletedAt.getTime() + trashDays * DAY_MS).toISOString();
}
