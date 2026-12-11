// Likes: anyone who can open an artifact and is signed in may like it, once, whatever the version or language. The
// count is computed from the rows, never stored beside them, so it cannot drift.
import { AppError } from '@artifact-center/core';
import { likes, user as userTable } from '@artifact-center/db';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, canManage, canRead, isInsider, loadArtifact, notFound } from './access';

const RECENT = 3;
const LIST_LIMIT = 200;

export interface LikeSummary {
  count: number;
  /** Whether the person asking likes it (false when signed out). */
  liked: boolean;
  /** The last people to like it (empty when signed out). */
  recent: { name: string; image: string | null }[];
}

/** An artifact the principal may read now (its latest version, as in the viewer). */
async function likeable(ctx: AppContext, principal: Principal, id: string): Promise<ArtifactRow> {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact) throw notFound();
  if (!(await canRead(ctx, artifact, { id: principal.user.id, email: principal.user.email }, null))) throw notFound();
  return artifact;
}

/** A person's name; their email address only for readers let in by name (see {@link isInsider}), like comments. */
function personName(row: { name: string; email: string }, insider: boolean): string {
  return row.name || (insider ? row.email : '');
}

async function insiderOf(ctx: AppContext, artifact: ArtifactRow, principal: Principal): Promise<boolean> {
  return (
    (await canManage(ctx, artifact, principal.user)) ||
    isInsider(ctx, artifact, { id: principal.user.id, email: principal.user.email })
  );
}

export async function likeSummary(
  ctx: AppContext,
  artifactId: string,
  userId: string | null,
  insider = false,
): Promise<LikeSummary> {
  const [total] = await ctx.db.select({ n: count() }).from(likes).where(eq(likes.artifactId, artifactId));
  if (!userId) return { count: total?.n ?? 0, liked: false, recent: [] };
  const [mine] = await ctx.db
    .select({ userId: likes.userId })
    .from(likes)
    .where(and(eq(likes.artifactId, artifactId), eq(likes.userId, userId)))
    .limit(1);
  const recent = await ctx.db
    .select({ name: userTable.name, email: userTable.email, image: userTable.image })
    .from(likes)
    .innerJoin(userTable, eq(userTable.id, likes.userId))
    .where(eq(likes.artifactId, artifactId))
    .orderBy(desc(likes.createdAt))
    .limit(RECENT);
  return {
    count: total?.n ?? 0,
    liked: Boolean(mine),
    recent: recent.map((row) => ({ name: personName(row, insider), image: row.image })),
  };
}

/** Sets whether the principal likes the artifact (a state, not a toggle: repeating a request changes nothing). */
export async function setLike(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  if (typeof body.liked !== 'boolean') {
    throw new AppError(400, 'INVALID_LIKE', { en: 'liked must be true or false.', zh: 'liked 必须是 true 或 false。' });
  }
  const artifact = await likeable(ctx, principal, id);
  if (body.liked) {
    await ctx.db
      .insert(likes)
      .values({ artifactId: artifact.id, userId: principal.user.id, createdAt: ctx.now() })
      .onConflictDoNothing();
  } else {
    await ctx.db.delete(likes).where(and(eq(likes.artifactId, artifact.id), eq(likes.userId, principal.user.id)));
  }
  return {
    ok: true as const,
    ...(await likeSummary(ctx, artifact.id, principal.user.id, await insiderOf(ctx, artifact, principal))),
  };
}

/** Who liked the artifact, most recent first. Email addresses only for people let in by name, like comments. */
export async function listLikes(ctx: AppContext, principal: Principal, id: string) {
  const artifact = await likeable(ctx, principal, id);
  const rows = await ctx.db
    .select({ name: userTable.name, email: userTable.email, image: userTable.image, createdAt: likes.createdAt })
    .from(likes)
    .innerJoin(userTable, eq(userTable.id, likes.userId))
    .where(eq(likes.artifactId, artifact.id))
    .orderBy(desc(likes.createdAt))
    .limit(LIST_LIMIT);
  const [total] = await ctx.db.select({ n: count() }).from(likes).where(eq(likes.artifactId, artifact.id));
  const insider = await insiderOf(ctx, artifact, principal);
  return {
    ok: true as const,
    count: total?.n ?? 0,
    people: rows.map((row) => ({ name: personName(row, insider), image: row.image, at: row.createdAt.toISOString() })),
  };
}

/** Like counts of many artifacts at once, for lists. */
export async function likeCounts(ctx: AppContext, artifactIds: string[]): Promise<Map<string, number>> {
  if (artifactIds.length === 0) return new Map();
  const rows = await ctx.db
    .select({ artifactId: likes.artifactId, n: count() })
    .from(likes)
    .where(inArray(likes.artifactId, artifactIds))
    .groupBy(likes.artifactId);
  return new Map(rows.map((row) => [row.artifactId, row.n]));
}
