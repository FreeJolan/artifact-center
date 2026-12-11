import {
  AppError,
  codeLanguage,
  isRoutingMode,
  maybeText,
  normalizeDescription,
  normalizeTags,
  normalizeTitle,
  previewKind,
  type RoutingMode,
} from '@artifact-center/core';
import {
  artifactLanguages,
  artifactShares,
  artifacts,
  teams,
  user as userTable,
  type Visibility,
  versionFiles,
  versions,
} from '@artifact-center/db';
import { and, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import { type Principal, requirePublisher } from '../auth/principal';
import type { AppContext } from '../context';
import {
  type ArtifactRow,
  artifactLinks,
  canManage,
  canRead,
  describeAccess,
  listShares,
  loadArtifact,
  loadManaged,
  notFound,
  teamRoleOf,
} from './access';
import { purgeAt } from './cleanup';
import { deleteArtifactImages } from './comment-images';
import { openThreadCounts } from './comments';
import { releaseDomainsOf } from './domains';
import { likeCounts, likeSummary } from './likes';
import { notify } from './notifications';
import { accessExpandForbidden, insertVersionFiles } from './publish';
import { teamBySlug, teamNotFound } from './teams';
import { spaceToc } from './viewer';

const PAGE_SIZE = 50;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ArtifactSummary {
  id: string;
  title: string;
  description: string;
  tags: string[];
  kind: 'site' | 'file';
  visibility: Visibility;
  latestVersion: number;
  updatedAt: string;
  createdAt: string;
  deletedAt: string | null;
  blocked: boolean;
  owner: { id: string; name: string; email: string } | null;
  /** The team space the artifact is in, or null for a personal space. */
  team: { slug: string; name: string } | null;
  viewUrl: string;
  url: string;
}

function summary(
  ctx: AppContext,
  row: ArtifactRow,
  owner: ArtifactSummary['owner'],
  team: ArtifactSummary['team'] = null,
): ArtifactSummary {
  const links = artifactLinks(ctx, row.id, row.latestVersion);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    tags: row.tags,
    kind: row.kind,
    visibility: row.visibility,
    latestVersion: row.latestVersion,
    updatedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    blocked: Boolean(row.blockedAt),
    owner,
    team,
    viewUrl: links.viewUrl,
    url: links.url,
  };
}

/** Adds each artifact's count of open comment threads and of likes. */
async function withThreadCounts(ctx: AppContext, list: ArtifactSummary[]) {
  const ids = list.map((item) => item.id);
  const [counts, liked] = await Promise.all([openThreadCounts(ctx, ids), likeCounts(ctx, ids)]);
  return list.map((item) => ({ ...item, openThreads: counts.get(item.id) ?? 0, likes: liked.get(item.id) ?? 0 }));
}

/** Cursor: the updated_at and id of the last item on the previous page. */
function parseCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const date = new Date(at ?? '');
  return id && !Number.isNaN(date.getTime()) ? { at: date, id } : null;
}

function cursorOf(row: ArtifactRow): string {
  return Buffer.from(`${row.updatedAt.toISOString()}|${row.id}`).toString('base64url');
}

/** Matches the words of `q` (all of them) in the title or the description, or `q` as an artifact ID. */
export function searchCondition(q: string | undefined) {
  const words = (q ?? '').trim().slice(0, 200).split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return undefined;
  const like = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return or(
    eq(artifacts.id, words[0]!.toLowerCase()),
    and(...words.map((word) => or(ilike(artifacts.title, like(word)), ilike(artifacts.description, like(word))))),
  );
}

export type ListScope = 'mine' | 'shared' | 'team';

/**
 * The artifacts of a list, as a condition on the artifacts table: the personal space, the artifacts shared with the
 * person, or a team's space (for its members). Deleted artifacts are a list of their own; the shared list never has
 * deleted or blocked ones.
 */
export async function scopeCondition(
  ctx: AppContext,
  principal: Principal,
  options: { scope: ListScope; team?: string; deleted: boolean },
): Promise<SQL> {
  const deleted = options.deleted ? isNotNull(artifacts.deletedAt) : isNull(artifacts.deletedAt);
  if (options.scope === 'team') {
    const team = options.team ? await teamBySlug(ctx, options.team) : null;
    if (!team || !(await teamRoleOf(ctx, team.id, principal.user.id))) throw teamNotFound(options.team ?? '');
    return and(eq(artifacts.teamId, team.id), deleted)!;
  }
  if (options.scope === 'mine')
    return and(eq(artifacts.ownerId, principal.user.id), isNull(artifacts.teamId), deleted)!;
  const shared = ctx.db
    .select({ id: artifactShares.artifactId })
    .from(artifactShares)
    .where(eq(artifactShares.email, principal.user.email));
  return and(inArray(artifacts.id, shared), isNull(artifacts.deletedAt), isNull(artifacts.blockedAt))!;
}

/** Artifacts with every one of `tags`, or with none at all (`untagged`). */
export function tagCondition(tags: string[] | undefined, untagged = false): SQL | undefined {
  if (untagged) return sql`cardinality(${artifacts.tags}) = 0`;
  const wanted = [...new Set((tags ?? []).map((tag) => tag.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return undefined;
  return sql`${artifacts.tags} @> ARRAY[${sql.join(
    wanted.map((tag) => sql`${tag}`),
    sql`, `,
  )}]::text[]`;
}

/** Adds the file name of each single-file artifact's latest version: the lists show its type. */
async function withFileNames<T extends ArtifactSummary>(ctx: AppContext, list: T[]) {
  const files = list.filter((item) => item.kind === 'file');
  const rows =
    files.length > 0
      ? await ctx.db
          .select({ id: versionFiles.artifactId, path: versionFiles.path })
          .from(versionFiles)
          .where(
            or(
              ...files.map((item) =>
                and(eq(versionFiles.artifactId, item.id), eq(versionFiles.version, item.latestVersion)),
              ),
            ),
          )
      : [];
  const names = new Map(rows.map((row) => [row.id, row.path.slice(row.path.lastIndexOf('/') + 1)]));
  return list.map((item) => ({ ...item, fileName: names.get(item.id) ?? null }));
}

/** Artifacts with their publisher and team, for {@link summarizeListed}. */
export function selectListed(ctx: AppContext) {
  return ctx.db
    .select({
      artifact: artifacts,
      owner: { id: userTable.id, name: userTable.name, email: userTable.email },
      team: { slug: teams.slug, name: teams.name },
    })
    .from(artifacts)
    .innerJoin(userTable, eq(userTable.id, artifacts.ownerId))
    .leftJoin(teams, eq(teams.id, artifacts.teamId));
}

interface ListedRow {
  artifact: ArtifactRow;
  owner: { id: string; name: string; email: string };
  team: { slug: string; name: string } | null;
}

/** The summaries the lists show, with open comment threads and file names, in the order of `rows`. */
export async function summarizeListed(ctx: AppContext, scope: ListScope, rows: ListedRow[]) {
  const list = rows.map((row) =>
    // The personal list is the viewer's own: no publisher to show.
    summary(ctx, row.artifact, scope === 'mine' ? null : row.owner, row.team),
  );
  return withFileNames(ctx, await withThreadCounts(ctx, list));
}

export async function listArtifacts(
  ctx: AppContext,
  principal: Principal,
  options: {
    scope: ListScope;
    team?: string;
    deleted: boolean;
    cursor?: string;
    /** Only artifacts with all of these tags. */
    tags?: string[];
    /** Only artifacts without tags. */
    untagged?: boolean;
    /** Text in the title or the description, or the artifact ID. */
    q?: string;
  },
) {
  const where = await scopeCondition(ctx, principal, options);
  const cursor = parseCursor(options.cursor);
  const rows = await selectListed(ctx)
    .where(
      and(
        where,
        cursor
          ? or(lt(artifacts.updatedAt, cursor.at), and(eq(artifacts.updatedAt, cursor.at), lt(artifacts.id, cursor.id)))
          : undefined,
        tagCondition(options.tags, options.untagged),
        searchCondition(options.q),
      ),
    )
    .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  return {
    artifacts: await summarizeListed(ctx, options.scope, page),
    nextCursor: rows.length > PAGE_SIZE ? cursorOf(page[page.length - 1]!.artifact) : null,
  };
}

export async function getArtifactDetail(ctx: AppContext, principal: Principal | null, id: string) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact) throw notFound();
  const teamRole = principal && artifact.teamId ? await teamRoleOf(ctx, artifact.teamId, principal.user.id) : null;
  // The publisher of a team artifact is an owner only while they are in the team.
  const isOwner = principal?.user.id === artifact.ownerId && (!artifact.teamId || teamRole !== null);
  const manage = principal ? await canManage(ctx, artifact, principal.user) : false;
  if (!isOwner && !manage) {
    const viewer = principal ? { id: principal.user.id, email: principal.user.email } : null;
    if (!(await canRead(ctx, artifact, viewer, null))) throw notFound();
  }
  const [team] = artifact.teamId
    ? await ctx.db.select({ slug: teams.slug, name: teams.name }).from(teams).where(eq(teams.id, artifact.teamId))
    : [];
  const [owner] = await ctx.db
    .select({ id: userTable.id, name: userTable.name, email: userTable.email, image: userTable.image })
    .from(userTable)
    .where(eq(userTable.id, artifact.ownerId));
  const sharedViewer =
    !isOwner && principal ? (await listShares(ctx, artifact.id)).includes(principal.user.email) : false;
  // People let in by name (owner, team, shares) see the history and the owner's email.
  const insider = isOwner || teamRole !== null || sharedViewer;
  const history = insider
    ? await ctx.db
        .select({
          number: versions.number,
          fileCount: versions.fileCount,
          totalBytes: versions.totalBytes,
          createdAt: versions.createdAt,
          restoredFrom: versions.restoredFrom,
          secretsAllowed: versions.secretsAllowed,
          lang: versions.lang,
        })
        .from(versions)
        .where(eq(versions.artifactId, artifact.id))
        .orderBy(desc(versions.number))
    : [];
  const shares = manage ? await listShares(ctx, artifact.id) : null;
  // A file artifact holds one file per version, and each version may hold a different kind of file.
  const fileRows =
    artifact.kind === 'file'
      ? await ctx.db
          .select({
            version: versionFiles.version,
            path: versionFiles.path,
            size: versionFiles.size,
            contentType: versionFiles.contentType,
          })
          .from(versionFiles)
          .where(
            history.length > 0
              ? eq(versionFiles.artifactId, artifact.id)
              : and(
                  eq(versionFiles.artifactId, artifact.id),
                  sql`(${versionFiles.version} = ${artifact.latestVersion} OR ${versionFiles.version} IN (SELECT latest_version FROM artifact_languages WHERE artifact_id = ${artifact.id}))`,
                ),
          )
      : [];
  const fileOf = (version: number) => {
    const row = fileRows.find((candidate) => candidate.version === version);
    return row
      ? {
          path: row.path,
          size: row.size,
          contentType: row.contentType,
          previewKind: previewKind(row.path),
          language: codeLanguage(row.path),
          maybeText: maybeText(row.path),
        }
      : null;
  };
  // People who only reach a `link` artifact through its public link learn the owner's name, not their email.
  const ownerInfo = owner
    ? insider
      ? { id: owner.id, name: owner.name, email: owner.email }
      : principal
        ? { id: owner.id, name: owner.name, email: '' }
        : null
    : null;
  const languageRows = await ctx.db
    .select()
    .from(artifactLanguages)
    .where(eq(artifactLanguages.artifactId, artifact.id))
    .orderBy(artifactLanguages.lang);
  const tocInSpace = await spaceToc(ctx, artifact);
  return {
    ...summary(ctx, artifact, ownerInfo, team ?? null),
    /** The main line's language, when the publisher named it. */
    lang: artifact.lang,
    /** Other languages: each line's latest version, its title, and its links. */
    languages: languageRows.map((row) => ({
      lang: row.lang,
      latestVersion: row.latestVersion,
      title: row.title,
      ...artifactLinks(ctx, artifact.id, row.latestVersion, row.lang),
      file: artifact.kind === 'file' ? fileOf(row.latestVersion) : null,
    })),
    ownerImage: ownerInfo ? (owner?.image ?? null) : null,
    routing: artifact.routing,
    keep: artifact.keep,
    /** The viewer opens with its bars hidden until the reader shows them. */
    collapseHeader: artifact.collapseHeader,
    /** Whether the viewer draws heading navigation: on in the space and not turned off for this artifact. */
    toc: tocInSpace && artifact.toc,
    /** This artifact's own switch, for people who manage it (heading navigation also needs the space's). */
    tocSetting: manage ? { artifact: artifact.toc, space: tocInSpace } : null,
    likes: await likeSummary(ctx, artifact.id, principal?.user.id ?? null, insider || manage),
    purgeAt: manage ? await purgeAt(ctx, artifact.deletedAt) : null,
    isOwner,
    canManage: manage,
    canPurge: principal ? await canManage(ctx, artifact, principal.user, 'purge') : false,
    teamRole,
    canSeeHistory: insider,
    shares,
    access: shares ? describeAccess(artifact.visibility, shares) : null,
    file: fileOf(artifact.latestVersion),
    versions: history.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      versionUrl: artifactLinks(ctx, artifact.id, row.number).versionUrl,
      file: artifact.kind === 'file' ? fileOf(row.number) : null,
    })),
  };
}

export async function updateArtifact(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  const artifact = await loadManaged(ctx, id, principal);
  const patch: Partial<typeof artifacts.$inferInsert> = {};
  if (body.title !== undefined) {
    const title = normalizeTitle(body.title, '');
    if (!title) throw new AppError(400, 'INVALID_TITLE', { en: 'The title cannot be empty.', zh: '标题不能为空。' });
    if (title !== artifact.title) patch.title = title;
  }
  if (body.keep !== undefined) {
    if (typeof body.keep !== 'boolean') {
      throw new AppError(400, 'INVALID_KEEP', { en: 'keep must be true or false.', zh: 'keep 必须是 true 或 false。' });
    }
    patch.keep = body.keep;
  }
  for (const field of ['collapseHeader', 'toc'] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'boolean') {
      throw new AppError(400, 'INVALID_SETTINGS', {
        en: `${field} must be true or false.`,
        zh: `${field} 必须是 true 或 false。`,
      });
    }
    patch[field] = body[field];
  }
  if (body.description !== undefined) patch.description = normalizeDescription(body.description ?? '');
  if (body.tags !== undefined) patch.tags = normalizeTags(body.tags ?? []);
  if (body.routing !== undefined) {
    if (!isRoutingMode(body.routing)) {
      throw new AppError(400, 'INVALID_ROUTING', {
        en: 'routing must be "static" or "spa".',
        zh: 'routing 必须是 static 或 spa。',
      });
    }
    patch.routing = body.routing as RoutingMode;
  }
  if (body.visibility !== undefined && body.visibility !== artifact.visibility) {
    if (body.visibility === 'link') {
      if (principal.via !== 'web') throw accessExpandForbidden();
      requirePublisher(principal);
      patch.visibility = 'link';
    } else if (body.visibility === 'private') {
      patch.visibility = 'private';
      patch.accessEpoch = sql`${artifacts.accessEpoch} + 1` as unknown as number;
    } else {
      throw new AppError(400, 'INVALID_VISIBILITY', {
        en: 'visibility must be "private" or "link".',
        zh: 'visibility 必须是 private 或 link。',
      });
    }
  }
  if (Object.keys(patch).length > 0) {
    // The description and tags only help find the artifact, and the viewer settings only say how it is shown: changing
    // them is not an update, so lists keep their order.
    const update = Object.keys(patch).some((key) => !NOT_AN_UPDATE.has(key));
    await ctx.db
      .update(artifacts)
      .set(update ? { ...patch, updatedAt: ctx.now() } : patch)
      .where(eq(artifacts.id, artifact.id));
  }
  return getArtifactDetail(ctx, principal, id);
}

/** Fields whose changes leave the artifact's update time alone. */
const NOT_AN_UPDATE = new Set(['description', 'tags', 'collapseHeader', 'toc']);

export async function updateShares(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  const artifact = await loadManaged(ctx, id, principal);
  const parse = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      throw new AppError(400, 'INVALID_SHARES', {
        en: `${field} must be a list of emails.`,
        zh: `${field} 必须是邮箱列表。`,
      });
    }
    const emails = [...new Set(value.map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : '')))];
    const invalid = emails.filter((email) => !EMAIL_RE.test(email));
    if (invalid.length > 0) {
      throw new AppError(
        400,
        'INVALID_SHARES',
        { en: `Not an email address: ${invalid.join(', ')}`, zh: `不是邮箱地址：${invalid.join(', ')}` },
        { invalid },
      );
    }
    return emails;
  };
  const add = parse(body.add, 'add');
  const remove = parse(body.remove, 'remove');
  if (add.length > 0 && principal.via !== 'web') throw accessExpandForbidden();
  if (add.length > 0) requirePublisher(principal);
  const current = await listShares(ctx, artifact.id);
  if (current.length + add.filter((email) => !current.includes(email)).length > 50) {
    throw new AppError(400, 'INVALID_SHARES', { en: 'Share with at most 50 people.', zh: '最多分享给 50 个人。' });
  }
  await ctx.db.transaction(async (tx) => {
    if (add.length > 0) {
      await tx
        .insert(artifactShares)
        .values(add.map((email) => ({ artifactId: artifact.id, email, createdBy: principal.user.id })))
        .onConflictDoNothing();
    }
    const removed = remove.filter((email) => current.includes(email));
    if (removed.length > 0) {
      await tx
        .delete(artifactShares)
        .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, removed)));
      await tx
        .update(artifacts)
        .set({ accessEpoch: sql`${artifacts.accessEpoch} + 1`, updatedAt: ctx.now() })
        .where(eq(artifacts.id, artifact.id));
    }
  });
  const added = add.filter((email) => !current.includes(email));
  if (added.length > 0) {
    await notify(ctx, { kind: 'share.added', actor: principal.user, artifact, emails: added });
  }
  return getArtifactDetail(ctx, principal, id);
}

/** Publishes a copy of an earlier version as the new latest version. History is never rewritten. */
export async function rollback(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  const artifact = await loadManaged(ctx, id, principal);
  const target = Number(body.version);
  const [source] = Number.isSafeInteger(target)
    ? await ctx.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, artifact.id), eq(versions.number, target)))
        .limit(1)
    : [];
  if (!source)
    throw new AppError(404, 'VERSION_NOT_FOUND', { en: 'That version does not exist.', zh: '这个版本不存在。' });
  // The copy goes to the line of the version it copies (the main line, or a language).
  const line = source.lang;
  const [lineRow] = line
    ? await ctx.db
        .select()
        .from(artifactLanguages)
        .where(and(eq(artifactLanguages.artifactId, artifact.id), eq(artifactLanguages.lang, line)))
    : [];
  if (source.number === (line ? lineRow?.latestVersion : artifact.latestVersion)) {
    return getArtifactDetail(ctx, principal, id);
  }
  const files = await ctx.db
    .select({
      path: versionFiles.path,
      size: versionFiles.size,
      sha256: versionFiles.sha256,
      bucketId: versionFiles.bucketId,
    })
    .from(versionFiles)
    .where(and(eq(versionFiles.artifactId, artifact.id), eq(versionFiles.version, source.number)));
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(artifacts)
      .set(
        line
          ? { versionSeq: sql`${artifacts.versionSeq} + 1`, updatedAt: ctx.now() }
          : {
              latestVersion: sql`${artifacts.versionSeq} + 1`,
              versionSeq: sql`${artifacts.versionSeq} + 1`,
              routing: source.routing,
              updatedAt: ctx.now(),
            },
      )
      .where(eq(artifacts.id, artifact.id))
      .returning();
    const number = updated!.versionSeq;
    if (line) {
      await tx
        .update(artifactLanguages)
        .set({ latestVersion: number, updatedAt: ctx.now() })
        .where(and(eq(artifactLanguages.artifactId, artifact.id), eq(artifactLanguages.lang, line)));
    }
    await tx.insert(versions).values({
      artifactId: artifact.id,
      number,
      contentHash: source.contentHash,
      fileCount: source.fileCount,
      totalBytes: source.totalBytes,
      routing: source.routing,
      createdBy: principal.user.id,
      createdAt: ctx.now(),
      secretsAllowed: source.secretsAllowed,
      restoredFrom: source.number,
      lang: line,
    });
    await insertVersionFiles(tx, artifact.id, number, files);
  });
  return getArtifactDetail(ctx, principal, id);
}

export async function deleteArtifact(ctx: AppContext, principal: Principal, id: string) {
  const artifact = await loadManaged(ctx, id, principal);
  await ctx.db
    .update(artifacts)
    .set({ deletedAt: ctx.now(), updatedAt: ctx.now() })
    .where(eq(artifacts.id, artifact.id));
  return { ok: true, id: artifact.id, deleted: true };
}

export async function restoreArtifact(ctx: AppContext, principal: Principal, id: string) {
  const artifact = await loadManaged(ctx, id, principal, { allowDeleted: true });
  await ctx.db.update(artifacts).set({ deletedAt: null, updatedAt: ctx.now() }).where(eq(artifacts.id, artifact.id));
  return getArtifactDetail(ctx, principal, id);
}

/** Removes the artifact, its versions and shares. Blob bytes are reclaimed by a later garbage collector. */
export async function purgeArtifact(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  const artifact = await loadManaged(ctx, id, principal, { allowDeleted: true, action: 'purge' });
  if (body.confirm !== artifact.id) {
    throw new AppError(400, 'CONFIRMATION_REQUIRED', {
      en: 'Permanent deletion needs { "confirm": "<artifact ID>" }.',
      zh: '彻底删除需要带上 { "confirm": "<产物 ID>" }。',
    });
  }
  await releaseDomainsOf(ctx, [artifact.id]);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(versionFiles).where(eq(versionFiles.artifactId, artifact.id));
    await tx.delete(artifacts).where(eq(artifacts.id, artifact.id));
  });
  await deleteArtifactImages(ctx, [artifact.id]);
  return { ok: true, id: artifact.id, purged: true };
}
