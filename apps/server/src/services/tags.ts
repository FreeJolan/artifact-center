// Tags across a list (design phase 3, section 1): the tags in use with counts, the latest artifacts of each tag, editing
// the tags of many artifacts at once, and renaming or removing a tag in every space someone manages. Tags are plain
// text on each artifact; there is no table of tags, so a tag exists while an artifact has it.
import { AppError, isArtifactId, type Locale, MAX_TAGS, normalizeTag, normalizeTags } from '@artifact-center/core';
import { artifacts, teamMembers, teams } from '@artifact-center/db';
import { and, count, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import { canPublish } from '../auth/roles';
import type { AppContext } from '../context';
import { notFound } from './access';
import {
  type ListScope,
  scopeCondition,
  searchCondition,
  selectListed,
  summarizeListed,
  tagCondition,
} from './artifacts';
import { similarTagHints, spaceOf, tagsIn } from './hints';
import { canPublishTo, teamBySlug, teamNotFound } from './teams';

/** At most this many artifacts in one bulk edit. */
export const MAX_BULK_IDS = 300;
/** With `per`, the latest artifacts of at most this many tags (the most recently updated ones). */
const MAX_GROUPS = 100;
const MAX_PER_GROUP = 12;

function bad(code: string, en: string, zh: string): AppError {
  return new AppError(400, code, { en, zh });
}

/**
 * The tags used in a list, most recently updated first, with how many artifacts have each and when the latest of them
 * was updated. `tags` narrows the list to artifacts with all of them (the counts are then for those artifacts), `q` to
 * a search. With `per`, each tag also lists its `per` latest artifacts, and so do the untagged ones: the list grouped
 * by tag. An artifact with several tags is in each of their groups.
 */
export async function tagsInUse(
  ctx: AppContext,
  principal: Principal,
  options: { scope: ListScope; team?: string; deleted: boolean; tags?: string[]; q?: string; per?: number },
) {
  const where = and(
    await scopeCondition(ctx, principal, options),
    tagCondition(options.tags),
    searchCondition(options.q),
  )!;
  const latest = sql`max(${artifacts.updatedAt})`;
  const tagged = ctx.db
    .select({ tag: sql<string>`unnest(${artifacts.tags})`.as('tag'), updatedAt: artifacts.updatedAt })
    .from(artifacts)
    .where(where)
    .as('tagged');
  const latestTagged = sql`max(${tagged.updatedAt})`;
  const rows = await ctx.db
    .select({ tag: tagged.tag, count: count(), latestAt: latestTagged.mapWith(artifacts.updatedAt) })
    .from(tagged)
    .groupBy(tagged.tag)
    .orderBy(desc(latestTagged), desc(count()), tagged.tag);
  const none = sql`cardinality(${artifacts.tags}) = 0`;
  const [totals] = await ctx.db
    .select({
      total: count(),
      untagged: sql<number>`count(*) filter (where ${none})`.mapWith(Number),
      untaggedAt: sql`max(${artifacts.updatedAt}) filter (where ${none})`.mapWith(artifacts.updatedAt),
      latestAt: latest.mapWith(artifacts.updatedAt),
    })
    .from(artifacts)
    .where(where);
  const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
  const result = {
    total: totals?.total ?? 0,
    untagged: { count: totals?.untagged ?? 0, latestAt: iso(totals?.untaggedAt) },
    tags: rows.map((row) => ({ tag: row.tag, count: row.count, latestAt: iso(row.latestAt)! })),
  };
  const per = Math.min(MAX_PER_GROUP, Math.max(0, Math.trunc(Number(options.per) || 0)));
  if (per === 0) return result;

  // The `per` latest artifacts of each tag, ranked in the database, then loaded like the list loads them.
  const groups = result.tags.slice(0, MAX_GROUPS).map((entry) => entry.tag);
  const ranked =
    groups.length > 0
      ? (
          await ctx.db.execute<{ id: string; tag: string }>(sql`
            SELECT id, tag FROM (
              SELECT ${artifacts.id} AS id, t.tag,
                row_number() OVER (PARTITION BY t.tag ORDER BY ${artifacts.updatedAt} DESC, ${artifacts.id} DESC) AS rank
              FROM ${artifacts}, unnest(${artifacts.tags}) AS t(tag)
              WHERE ${where} AND t.tag IN ${groups}
            ) ranked
            WHERE rank <= ${per}`)
        ).rows
      : [];
  const untaggedRows = await selectListed(ctx)
    .where(and(where, none))
    .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
    .limit(per);
  const ids = [...new Set(ranked.map((row) => row.id))];
  const taggedRows =
    ids.length > 0
      ? await selectListed(ctx)
          .where(and(where, inArray(artifacts.id, ids)))
          .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
      : [];
  const listed = await summarizeListed(ctx, options.scope, [...taggedRows, ...untaggedRows]);
  const byId = new Map(listed.map((item) => [item.id, item]));
  const inGroup = new Map<string, Set<string>>();
  for (const row of ranked) inGroup.set(row.tag, (inGroup.get(row.tag) ?? new Set()).add(row.id));
  // `listed` is in update order, so each group is too.
  const latestOf = (tag: string) => listed.filter((item) => inGroup.get(tag)?.has(item.id));
  return {
    ...result,
    untagged: { ...result.untagged, artifacts: untaggedRows.map((row) => byId.get(row.artifact.id)!) },
    tags: result.tags.map((entry) => ({ ...entry, artifacts: groups.includes(entry.tag) ? latestOf(entry.tag) : [] })),
  };
}

/**
 * Adds and removes tags on many artifacts: `{ ids, add?, remove? }`. Each artifact is checked on its own; those that
 * cannot be changed (missing, not managed by this person, deleted, blocked, or over the tag limit) are reported in
 * `failed` and the rest are changed. Editing tags does not count as an update, so the lists keep their order.
 */
export async function editTagsBulk(
  ctx: AppContext,
  principal: Principal,
  body: Record<string, unknown>,
  locale: Locale,
) {
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
  if (ids.length === 0 || ids.length > MAX_BULK_IDS || ids.some((id) => typeof id !== 'string')) {
    throw bad(
      'INVALID_IDS',
      `ids must list 1 to ${MAX_BULK_IDS} artifact IDs.`,
      `ids 必须是 1 到 ${MAX_BULK_IDS} 个产物 ID。`,
    );
  }
  const add = normalizeTags(body.add ?? []);
  const remove = normalizeTags(body.remove ?? []);
  if (add.length === 0 && remove.length === 0) {
    throw bad('INVALID_TAGS', 'Give tags to add or to remove.', '请给出要加上或去掉的标签。');
  }
  const user = principal.user;
  const wanted = (ids as string[]).filter(isArtifactId);
  // Whether someone manages a team's artifacts depends on the team only (see canManage). Asked before the transaction,
  // so that it never holds one connection while waiting for another.
  const teamIds = wanted.length
    ? await ctx.db
        .selectDistinct({ teamId: artifacts.teamId })
        .from(artifacts)
        .where(and(inArray(artifacts.id, wanted), isNotNull(artifacts.teamId)))
    : [];
  const teamRights = new Map(
    await Promise.all(
      teamIds.map(async ({ teamId }) => [teamId!, await canPublishTo(ctx, teamId!, principal)] as const),
    ),
  );
  const manages = (row: typeof artifacts.$inferSelect) =>
    row.teamId ? teamRights.get(row.teamId) === true : row.ownerId === user.id;
  const failure = (id: string, error: AppError) => ({ id, code: error.code, message: error.messages[locale] });
  const tooMany = new AppError(400, 'TOO_MANY_TAGS', {
    en: `An artifact has at most ${MAX_TAGS} tags.`,
    zh: `一个产物最多 ${MAX_TAGS} 个标签。`,
  });

  return ctx.db.transaction(async (tx) => {
    // Locked in ID order, like everything else that locks many artifacts, so two changes cannot deadlock.
    const rows = wanted.length
      ? await tx.select().from(artifacts).where(inArray(artifacts.id, wanted)).orderBy(artifacts.id).for('update')
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const planned: { row: typeof artifacts.$inferSelect; tags: string[]; changed: boolean }[] = [];
    const failed: { id: string; code: string; message: string }[] = [];
    for (const id of ids as string[]) {
      const row = byId.get(id);
      if (!row || !manages(row)) {
        failed.push(failure(id, notFound()));
        continue;
      }
      if (row.deletedAt || row.blockedAt) {
        failed.push(
          failure(
            id,
            row.blockedAt
              ? new AppError(451, 'ARTIFACT_BLOCKED', {
                  en: 'An administrator has taken this artifact down.',
                  zh: '这个产物已被管理员下架。',
                })
              : new AppError(410, 'ARTIFACT_DELETED', {
                  en: 'This artifact was deleted. Restore it first.',
                  zh: '这个产物已经删除，请先恢复。',
                }),
          ),
        );
        continue;
      }
      const kept = row.tags.filter((tag) => !remove.includes(tag));
      const next = [...kept, ...add.filter((tag) => !kept.includes(tag))];
      if (next.length > MAX_TAGS) {
        failed.push(failure(id, tooMany));
        continue;
      }
      planned.push({ row, tags: next, changed: next.join(',') !== row.tags.join(',') });
    }
    // Tags added where they were not used yet are compared with the tags in use there, before the change.
    const fresh = add.filter((tag) => planned.some((entry) => entry.changed && !entry.row.tags.includes(tag)));
    const spaces = new Map(planned.map((entry) => [entry.row.teamId ?? `user:${entry.row.ownerId}`, entry.row]));
    const warnings =
      fresh.length > 0 ? similarTagHints(fresh, await tagsIn(tx, or(...[...spaces.values()].map(spaceOf))!)) : [];
    for (const entry of planned) {
      if (entry.changed) await tx.update(artifacts).set({ tags: entry.tags }).where(eq(artifacts.id, entry.row.id));
    }
    return {
      ok: true as const,
      updated: planned.map((entry) => ({ id: entry.row.id, tags: entry.tags, changed: entry.changed })),
      failed,
      warnings,
    };
  });
}

interface ManagedSpace {
  team: { id: string; slug: string; name: string } | null;
  where: SQL;
}

/**
 * The spaces whose artifacts someone manages: their personal space and the teams where they are a member or admin
 * (and may publish on this instance). `team` picks one of those teams, `scope: 'mine'` the personal space alone.
 */
async function managedSpaces(
  ctx: AppContext,
  principal: Principal,
  body: Record<string, unknown>,
): Promise<ManagedSpace[]> {
  const user = principal.user;
  const personal: ManagedSpace = {
    team: null,
    where: and(eq(artifacts.ownerId, user.id), isNull(artifacts.teamId))!,
  };
  const teamSpace = (team: { id: string; slug: string; name: string }): ManagedSpace => ({
    team: { id: team.id, slug: team.slug, name: team.name },
    where: eq(artifacts.teamId, team.id),
  });
  if (body.team !== undefined && body.team !== null && body.team !== '') {
    const slug = typeof body.team === 'string' ? body.team : '';
    const team = slug ? await teamBySlug(ctx, slug) : null;
    // Managing a team's artifacts takes what publishing to it takes (see canManage).
    if (!team || !(await canPublishTo(ctx, team.id, principal))) throw teamNotFound(slug);
    return [teamSpace(team)];
  }
  if (body.scope === 'mine') return [personal];
  if (body.scope !== undefined && body.scope !== 'all') {
    throw bad('INVALID_SCOPE', 'scope must be "all" or "mine".', 'scope 必须是 all 或 mine。');
  }
  if (!canPublish(user.role)) return [personal];
  const rows = await ctx.db
    .select({ id: teams.id, slug: teams.slug, name: teams.name })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      and(eq(teamMembers.userId, user.id), inArray(teamMembers.role, ['admin', 'member']), isNull(teams.deletedAt)),
    )
    .orderBy(teams.name);
  return [personal, ...rows.map(teamSpace)];
}

/**
 * Changes one tag on every artifact that has it in the spaces someone manages (deleted ones too, so they come back
 * with the new tag). Everything is computed and checked first, then written in one transaction; `dryRun` only
 * reports what would change. Throws TAG_NOT_FOUND when no artifact in those spaces has the tag.
 */
async function changeTagEverywhere(
  ctx: AppContext,
  principal: Principal,
  body: Record<string, unknown>,
  tag: string,
  change: (tags: string[]) => string[],
  /** Another tag to look for in the same spaces before the change (a rename's new name). */
  other?: string,
) {
  const spaces = await managedSpaces(ctx, principal, body);
  // Artifacts an administrator took down stay as they are, like everything else about them.
  const inSpaces = and(or(...spaces.map((space) => space.where)), isNull(artifacts.blockedAt));
  const has = (name: string) => sql`${artifacts.tags} @> ARRAY[${name}]::text[]`;
  const dryRun = body.dryRun === true;
  return ctx.db.transaction(async (tx) => {
    // Locked in ID order, like the bulk edit, so the two cannot deadlock.
    const rows = await tx
      .select({ id: artifacts.id, teamId: artifacts.teamId, tags: artifacts.tags })
      .from(artifacts)
      .where(and(inSpaces, has(tag)))
      .orderBy(artifacts.id)
      .for('update');
    if (rows.length === 0) {
      throw new AppError(404, 'TAG_NOT_FOUND', {
        en: `None of the artifacts you manage has the tag "${tag}".`,
        zh: `你管理的产物里没有带标签「${tag}」的。`,
      });
    }
    // Every new list is checked before anything is written: one that breaks the rules fails the whole change.
    const changes = rows.map((row) => ({ ...row, next: normalizeTags(change(row.tags)) }));
    const [found] = other
      ? await tx
          .select({ n: count() })
          .from(artifacts)
          .where(and(inSpaces, has(other)))
      : [];
    if (!dryRun) {
      for (const entry of changes) {
        await tx.update(artifacts).set({ tags: entry.next }).where(eq(artifacts.id, entry.id));
      }
    }
    const counted = spaces
      .map((space) => ({
        team: space.team ? { slug: space.team.slug, name: space.team.name } : null,
        count: changes.filter((entry) => entry.teamId === (space.team?.id ?? null)).length,
      }))
      .filter((space) => space.count > 0);
    return { count: changes.length, spaces: counted, dryRun, otherInUse: (found?.n ?? 0) > 0 };
  });
}

/**
 * Renames a tag: `{ from, to, team?, scope?, dryRun? }`. Renaming to a tag already in use merges the two (`merge`): an
 * artifact with both keeps one. A rename never adds a tag to an artifact, so none can go over the limit.
 */
export async function renameTag(ctx: AppContext, principal: Principal, body: Record<string, unknown>) {
  const from = normalizeTag(body.from, 'from');
  const to = normalizeTag(body.to, 'to');
  if (from === to) {
    throw bad('INVALID_TAGS', 'The new name is the same as the old one.', '新名字和原来的一样。');
  }
  const result = await changeTagEverywhere(
    ctx,
    principal,
    body,
    from,
    (tags) => [...new Set(tags.map((tag) => (tag === from ? to : tag)))],
    to,
  );
  return {
    ok: true as const,
    from,
    to,
    renamed: result.count,
    merge: result.otherInUse,
    spaces: result.spaces,
    dryRun: result.dryRun,
  };
}

/** Removes a tag from every artifact that has it: `{ tag, team?, scope?, dryRun? }`. */
export async function removeTag(ctx: AppContext, principal: Principal, body: Record<string, unknown>) {
  const tag = normalizeTag(body.tag);
  const result = await changeTagEverywhere(ctx, principal, body, tag, (tags) => tags.filter((own) => own !== tag));
  return { ok: true as const, tag, removed: result.count, spaces: result.spaces, dryRun: result.dryRun };
}
