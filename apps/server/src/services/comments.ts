// Comments (design phase 2, section 3): threads on a passage of a page, answered by people and agents.
import { AppError, randomId } from '@artifact-center/core';
import { artifacts, type CommentAnchor, comments, teamMembers, user as userTable, versions } from '@artifact-center/db';
import { and, asc, count, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, canManage, canRead, isInsider, loadArtifact, notFound } from './access';
import { checkImages, imageIdsIn, markImagesUsed, normalizeImageLinks, releaseImages } from './comment-images';

export const MAX_BODY = 5000;
const MAX_QUOTE = 300;
const MAX_CONTEXT = 32;
const MAX_PER_ARTIFACT = 2000;
const PER_MINUTE = 20;

type CommentRow = typeof comments.$inferSelect;

function clean(text: string, max: number): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function bodyOf(value: unknown): string {
  const body = typeof value === 'string' ? clean(value, MAX_BODY + 1).trim() : '';
  if (!body || body.length > MAX_BODY) {
    throw new AppError(400, 'INVALID_COMMENT', {
      en: `A comment has 1 to ${MAX_BODY} characters.`,
      zh: `评论需要 1 到 ${MAX_BODY} 个字符。`,
    });
  }
  return body;
}

function anchorOf(value: unknown): CommentAnchor | null {
  if (value === undefined || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v !== 'object' || typeof v.exact !== 'string' || !v.exact.trim()) {
    throw new AppError(400, 'INVALID_ANCHOR', {
      en: 'An anchor needs the quoted text (exact), and may have prefix and suffix.',
      zh: '锚点需要引用的文字（exact），可以带 prefix 和 suffix。',
    });
  }
  return {
    exact: clean(v.exact, MAX_QUOTE),
    prefix: typeof v.prefix === 'string' ? clean(v.prefix, MAX_CONTEXT) : '',
    suffix: typeof v.suffix === 'string' ? clean(v.suffix, MAX_CONTEXT) : '',
  };
}

function agentNameOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = clean(value, 40).trim();
  return name || null;
}

function signedIn(principal: Principal | null): Principal {
  if (principal) return principal;
  throw new AppError(401, 'SIGN_IN_REQUIRED', { en: 'Sign in to comment.', zh: '请先登录再评论。' });
}

/** The artifact when the principal may read it (and so read and write its comments). */
async function readable(ctx: AppContext, principal: Principal, artifactId: string): Promise<ArtifactRow> {
  const artifact = await loadArtifact(ctx, artifactId);
  if (!artifact || !(await canRead(ctx, artifact, { id: principal.user.id, email: principal.user.email }, null))) {
    throw notFound();
  }
  return artifact;
}

async function rateLimit(ctx: AppContext, principal: Principal): Promise<void> {
  const since = new Date(ctx.now().getTime() - 60_000);
  const [recent] = await ctx.db
    .select({ n: count() })
    .from(comments)
    .where(and(eq(comments.authorId, principal.user.id), gt(comments.createdAt, since)));
  if ((recent?.n ?? 0) >= PER_MINUTE) {
    throw new AppError(429, 'TOO_MANY_COMMENTS', {
      en: 'You are commenting too fast. Wait a minute.',
      zh: '评论太频繁了，请稍等一分钟。',
    });
  }
}

/** Threads and replies together: at most {@link MAX_PER_ARTIFACT} comments on one artifact. */
async function checkTotal(ctx: AppContext, artifactId: string): Promise<void> {
  const [total] = await ctx.db.select({ n: count() }).from(comments).where(eq(comments.artifactId, artifactId));
  if ((total?.n ?? 0) >= MAX_PER_ARTIFACT) {
    throw new AppError(409, 'TOO_MANY_COMMENTS', {
      en: 'This artifact has reached the comment limit.',
      zh: '这个产物的评论数已达上限。',
    });
  }
}

interface Author {
  id: string;
  name: string;
  email: string;
}

/** `insider`: the reader was let in by name (see {@link isInsider}); others see names but not email addresses. */
function view(row: CommentRow, author: Author | undefined, principal: Principal, manage: boolean, insider: boolean) {
  const mine = row.authorId === principal.user.id;
  return {
    id: row.id,
    body: row.body,
    /** The images the body shows, as the server checked them: readers' browsers show only these. */
    images: imageIdsIn(row.body),
    author: author ? { id: author.id, name: author.name, email: insider || mine ? author.email : '' } : null,
    via: row.via,
    agentName: row.agentName,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    byYou: mine,
    canEdit: mine,
    canDelete: mine || manage,
  };
}

async function authorsOf(ctx: AppContext, rows: CommentRow[]): Promise<Map<string, Author>> {
  const ids = [...new Set(rows.map((row) => row.authorId))];
  if (ids.length === 0) return new Map();
  const found = await ctx.db
    .select({ id: userTable.id, name: userTable.name, email: userTable.email })
    .from(userTable)
    .where(inArray(userTable.id, ids));
  return new Map(found.map((row) => [row.id, row]));
}

async function threadsFor(
  ctx: AppContext,
  principal: Principal,
  artifact: ArtifactRow,
  status: 'open' | 'all',
  manage: boolean,
) {
  const roots = await ctx.db
    .select()
    .from(comments)
    .where(
      and(
        eq(comments.artifactId, artifact.id),
        isNull(comments.parentId),
        isNull(comments.deletedAt),
        status === 'open' ? isNull(comments.resolvedAt) : undefined,
      ),
    )
    .orderBy(asc(comments.createdAt))
    .limit(MAX_PER_ARTIFACT);
  const replies = roots.length
    ? await ctx.db
        .select()
        .from(comments)
        .where(
          and(
            inArray(
              comments.parentId,
              roots.map((root) => root.id),
            ),
            isNull(comments.deletedAt),
          ),
        )
        .orderBy(asc(comments.createdAt))
    : [];
  const authors = await authorsOf(ctx, [...roots, ...replies]);
  const insider = manage || (await isInsider(ctx, artifact, { id: principal.user.id, email: principal.user.email }));
  const byParent = new Map<string, CommentRow[]>();
  for (const reply of replies) byParent.set(reply.parentId!, [...(byParent.get(reply.parentId!) ?? []), reply]);
  return roots.map((root) => ({
    ...view(root, authors.get(root.authorId), principal, manage, insider),
    artifactId: artifact.id,
    version: root.version,
    path: root.path,
    hash: root.hash,
    anchor: root.anchor,
    resolved: Boolean(root.resolvedAt),
    resolvedAt: root.resolvedAt ? root.resolvedAt.toISOString() : null,
    canResolve: root.authorId === principal.user.id || manage,
    replies: (byParent.get(root.id) ?? []).map((reply) =>
      view(reply, authors.get(reply.authorId), principal, manage, insider),
    ),
  }));
}

export async function listThreads(
  ctx: AppContext,
  maybe: Principal | null,
  artifactId: string,
  status: 'open' | 'all',
) {
  const principal = signedIn(maybe);
  const artifact = await readable(ctx, principal, artifactId);
  const manage = await canManage(ctx, artifact, principal.user);
  return threadsFor(ctx, principal, artifact, status, manage);
}

/** Open threads on every artifact the principal manages (for agents: `comments` without a link). */
export async function listOpenThreads(ctx: AppContext, maybe: Principal | null) {
  const principal = signedIn(maybe);
  const teams = await ctx.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, principal.user.id), inArray(teamMembers.role, ['admin', 'member'])));
  const teamIds = teams.map((row) => row.teamId);
  const withOpen = await ctx.db
    .selectDistinct({ artifact: artifacts })
    .from(comments)
    .innerJoin(artifacts, eq(artifacts.id, comments.artifactId))
    .where(
      and(
        isNull(comments.parentId),
        isNull(comments.deletedAt),
        isNull(comments.resolvedAt),
        isNull(artifacts.deletedAt),
        or(
          and(eq(artifacts.ownerId, principal.user.id), isNull(artifacts.teamId)),
          teamIds.length && (principal.user.role === 'member' || principal.user.role === 'admin')
            ? inArray(artifacts.teamId, teamIds)
            : undefined,
        ),
      ),
    )
    .limit(200);
  const result = [];
  for (const { artifact } of withOpen) {
    const threads = await threadsFor(ctx, principal, artifact, 'open', true);
    result.push({ artifactId: artifact.id, title: artifact.title, threads });
  }
  return result;
}

export async function createThread(
  ctx: AppContext,
  maybe: Principal | null,
  artifactId: string,
  body: Record<string, unknown>,
) {
  const principal = signedIn(maybe);
  const artifact = await readable(ctx, principal, artifactId);
  const text = normalizeImageLinks(ctx, bodyOf(body.body));
  const anchor = anchorOf(body.anchor);
  let version = artifact.latestVersion;
  if (body.version !== undefined && body.version !== null) {
    version = Number(body.version);
    const [row] = Number.isSafeInteger(version)
      ? await ctx.db
          .select({ n: versions.number })
          .from(versions)
          .where(and(eq(versions.artifactId, artifact.id), eq(versions.number, version)))
          .limit(1)
      : [];
    if (!row)
      throw new AppError(400, 'INVALID_VERSION', { en: 'This version does not exist.', zh: '这个版本不存在。' });
    // People who only reach the latest version (a `link` artifact) comment on that.
    if (version !== artifact.latestVersion && !(await canRead(ctx, artifact, principal.user, version)))
      throw notFound();
  }
  const path = typeof body.path === 'string' && body.path.startsWith('/') ? clean(body.path, 1024) : '/';
  const hash = typeof body.hash === 'string' && body.hash ? clean(body.hash, 512) : null;
  await rateLimit(ctx, principal);
  await checkTotal(ctx, artifact.id);
  const images = await checkImages(ctx, artifact.id, text);
  const agentName = agentNameOf(body.agent);
  const [row] = await ctx.db
    .insert(comments)
    .values({
      id: randomId(16),
      artifactId: artifact.id,
      version,
      path,
      hash,
      anchor,
      body: text,
      authorId: principal.user.id,
      via: agentName ? 'agent' : 'web',
      agentName,
    })
    .returning();
  await markImagesUsed(ctx, images);
  return { artifact, comment: row! };
}

async function loadComment(ctx: AppContext, principal: Principal, id: string) {
  const [row] = await ctx.db
    .select()
    .from(comments)
    .where(and(eq(comments.id, id), isNull(comments.deletedAt)))
    .limit(1);
  if (!row) throw new AppError(404, 'COMMENT_NOT_FOUND', { en: 'There is no such comment.', zh: '没有这条评论。' });
  const artifact = await readable(ctx, principal, row.artifactId);
  if (row.parentId) {
    const [root] = await ctx.db
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.id, row.parentId), isNull(comments.deletedAt)))
      .limit(1);
    if (!root) throw new AppError(404, 'COMMENT_NOT_FOUND', { en: 'There is no such comment.', zh: '没有这条评论。' });
  }
  return { row, artifact };
}

export async function reply(ctx: AppContext, maybe: Principal | null, threadId: string, body: Record<string, unknown>) {
  const principal = signedIn(maybe);
  const { row: root, artifact } = await loadComment(ctx, principal, threadId);
  if (root.parentId) {
    throw new AppError(400, 'NOT_A_THREAD', {
      en: 'Reply to the thread (its first comment), not to a reply.',
      zh: '请回复主题（第一条评论），不要回复某条回复。',
    });
  }
  const text = normalizeImageLinks(ctx, bodyOf(body.body));
  await rateLimit(ctx, principal);
  await checkTotal(ctx, artifact.id);
  const images = await checkImages(ctx, artifact.id, text);
  const agentName = agentNameOf(body.agent);
  const [row] = await ctx.db
    .insert(comments)
    .values({
      id: randomId(16),
      artifactId: artifact.id,
      parentId: root.id,
      version: root.version,
      path: root.path,
      hash: root.hash,
      body: text,
      authorId: principal.user.id,
      via: agentName ? 'agent' : 'web',
      agentName,
    })
    .returning();
  await markImagesUsed(ctx, images);
  return { artifact, root, comment: row! };
}

export async function updateComment(
  ctx: AppContext,
  maybe: Principal | null,
  id: string,
  body: Record<string, unknown>,
) {
  const principal = signedIn(maybe);
  const { row, artifact } = await loadComment(ctx, principal, id);
  const changes: Partial<CommentRow> = {};
  if (body.body !== undefined) {
    if (row.authorId !== principal.user.id) {
      throw new AppError(403, 'NOT_YOUR_COMMENT', {
        en: 'Only its author can edit a comment.',
        zh: '只有作者能编辑评论。',
      });
    }
    changes.body = normalizeImageLinks(ctx, bodyOf(body.body));
    changes.editedAt = ctx.now();
    await checkImages(ctx, artifact.id, changes.body);
  }
  if (body.resolved !== undefined) {
    if (row.parentId) {
      throw new AppError(400, 'NOT_A_THREAD', { en: 'Only a thread is resolved.', zh: '只有主题能标记为已解决。' });
    }
    if (row.authorId !== principal.user.id && !(await canManage(ctx, artifact, principal.user))) {
      throw new AppError(403, 'CANNOT_RESOLVE', {
        en: 'The thread’s author and the people who manage the artifact resolve threads.',
        zh: '只有主题作者和管理这个产物的人能标记为已解决。',
      });
    }
    changes.resolvedAt = body.resolved ? ctx.now() : null;
    changes.resolvedBy = body.resolved ? principal.user.id : null;
  }
  if (Object.keys(changes).length === 0) return { ok: true as const };
  await ctx.db.update(comments).set(changes).where(eq(comments.id, row.id));
  if (changes.body !== undefined) {
    await markImagesUsed(ctx, imageIdsIn(changes.body));
    const kept = new Set(imageIdsIn(changes.body));
    await releaseImages(
      ctx,
      artifact.id,
      imageIdsIn(row.body).filter((image) => !kept.has(image)),
    );
  }
  return { ok: true as const };
}

export async function deleteComment(ctx: AppContext, maybe: Principal | null, id: string) {
  const principal = signedIn(maybe);
  const { row, artifact } = await loadComment(ctx, principal, id);
  if (row.authorId !== principal.user.id && !(await canManage(ctx, artifact, principal.user))) {
    throw new AppError(403, 'CANNOT_DELETE', {
      en: 'Only its author and the people who manage the artifact delete a comment.',
      zh: '只有作者和管理这个产物的人能删除评论。',
    });
  }
  // Deleting a thread deletes its replies too, and the images no remaining comment shows.
  const gone = await ctx.db
    .update(comments)
    .set({ deletedAt: ctx.now() })
    .where(
      and(
        isNull(comments.deletedAt),
        row.parentId ? eq(comments.id, row.id) : or(eq(comments.id, row.id), eq(comments.parentId, row.id)),
      ),
    )
    .returning({ body: comments.body });
  await releaseImages(ctx, artifact.id, [...new Set(gone.flatMap((comment) => imageIdsIn(comment.body)))]);
  return { ok: true as const, deleted: row.id };
}

/** Open-thread counts for a page of artifacts (the list shows them). */
export async function openThreadCounts(ctx: AppContext, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.db
    .select({ artifactId: comments.artifactId, n: count() })
    .from(comments)
    .where(
      and(
        inArray(comments.artifactId, ids),
        isNull(comments.parentId),
        isNull(comments.deletedAt),
        isNull(comments.resolvedAt),
      ),
    )
    .groupBy(comments.artifactId);
  return new Map(rows.map((row) => [row.artifactId, row.n]));
}

/** Answers a thread and tells everyone who wrote in it, and the owner (the API and the MCP server). */
export async function replyAndNotify(
  ctx: AppContext,
  principal: Principal,
  threadId: string,
  body: Record<string, unknown>,
) {
  const result = await reply(ctx, principal, threadId, body);
  const { artifact, root, comment } = result;
  const authors = await ctx.db
    .selectDistinct({ id: comments.authorId })
    .from(comments)
    .where(or(eq(comments.id, root.id), eq(comments.parentId, root.id)));
  const { notify } = await import('./notifications');
  await notify(ctx, {
    kind: 'comment.replied',
    actor: principal.user,
    artifact,
    comment: { id: comment.id, body: comment.body, quote: root.anchor?.exact },
    userIds: [...authors.map((row) => row.id), artifact.ownerId],
  });
  return result;
}
