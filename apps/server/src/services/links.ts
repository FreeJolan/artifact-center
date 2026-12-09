// Temporary links (design phase 2, section 1): open one private artifact without an account until they expire or
// are revoked.
import { randomBytes } from 'node:crypto';
import { AppError, contentOrigin, randomId } from '@artifact-center/core';
import { tempLinks, user as userTable, versions } from '@artifact-center/db';
import { and, count, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, loadArtifact, loadManaged } from './access';
import { hashToken } from './publish';

export const LINK_LIFETIMES = { '1h': 3600, '1d': 86_400, '7d': 7 * 86_400, '30d': 30 * 86_400 } as const;
export type LinkLifetime = keyof typeof LINK_LIFETIMES;
export const MAX_ACTIVE_LINKS = 20;
/** Principals of content cookies issued through a link are `link:<link id>`. */
export const LINK_PRINCIPAL = 'link:';
const VALIDITY_CACHE_MS = 30_000;

export interface LinkView {
  id: string;
  label: string | null;
  version: number | null;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  uses: number;
  status: 'active' | 'expired' | 'revoked';
}

function view(row: typeof tempLinks.$inferSelect & { creator: string | null }, now: Date): LinkView {
  return {
    id: row.id,
    label: row.label,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.creator ?? '',
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    uses: row.uses,
    status: row.revokedAt ? 'revoked' : row.expiresAt <= now ? 'expired' : 'active',
  };
}

/**
 * A link lives on the artifact's own origin. Opening it sets the content cookie there, first party: if the chain
 * started on the platform, WebKit would partition the cookie under the platform's site and drop it on the next page.
 */
export function linkUrl(ctx: AppContext, artifactId: string, version: number | null, token: string): string {
  return `${contentOrigin(ctx.config.scheme, ctx.config.filesDomain, artifactId, version)}/_artc/t/${token}`;
}

export async function listLinks(ctx: AppContext, principal: Principal, artifactId: string): Promise<LinkView[]> {
  const artifact = await loadManaged(ctx, artifactId, principal, { allowDeleted: true });
  const now = ctx.now();
  // Active links first, then the last 30 days of expired and revoked ones.
  const recent = new Date(now.getTime() - 30 * 86_400_000);
  const rows = await ctx.db
    .select({ link: tempLinks, creator: userTable.email })
    .from(tempLinks)
    .leftJoin(userTable, eq(userTable.id, tempLinks.createdBy))
    .where(and(eq(tempLinks.artifactId, artifact.id), gt(tempLinks.expiresAt, recent)))
    .orderBy(desc(tempLinks.createdAt));
  return rows
    .map((row) => view({ ...row.link, creator: row.creator }, now))
    .filter((link) => link.status === 'active' || new Date(link.revokedAt ?? link.expiresAt) > recent)
    .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));
}

export async function createLink(
  ctx: AppContext,
  principal: Principal,
  artifactId: string,
  body: Record<string, unknown>,
): Promise<{ link: LinkView; url: string }> {
  const artifact = await loadManaged(ctx, artifactId, principal);
  const lifetime = (body.expiresIn ?? '7d') as LinkLifetime;
  if (typeof lifetime !== 'string' || !Object.hasOwn(LINK_LIFETIMES, lifetime)) {
    throw new AppError(400, 'INVALID_EXPIRY', {
      en: 'expiresIn must be one of 1h, 1d, 7d or 30d.',
      zh: 'expiresIn 只能是 1h、1d、7d 或 30d。',
    });
  }
  let version: number | null = null;
  if (body.version !== undefined && body.version !== null) {
    version = Number(body.version);
    const [row] = Number.isSafeInteger(version)
      ? await ctx.db
          .select({ number: versions.number })
          .from(versions)
          .where(and(eq(versions.artifactId, artifact.id), eq(versions.number, version)))
          .limit(1)
      : [];
    if (!row) {
      throw new AppError(400, 'INVALID_VERSION', { en: 'This version does not exist.', zh: '这个版本不存在。' });
    }
  }
  const label =
    typeof body.label === 'string'
      ? body.label
          .replace(/[\u0000-\u001f\u007f]/g, '')
          .trim()
          .slice(0, 80) || null
      : null;
  const now = ctx.now();
  const [active] = await ctx.db
    .select({ n: count() })
    .from(tempLinks)
    .where(and(eq(tempLinks.artifactId, artifact.id), isNull(tempLinks.revokedAt), gt(tempLinks.expiresAt, now)));
  if ((active?.n ?? 0) >= MAX_ACTIVE_LINKS) {
    throw new AppError(409, 'TOO_MANY_LINKS', {
      en: `An artifact can have at most ${MAX_ACTIVE_LINKS} active temporary links. Revoke one first.`,
      zh: `一个产物最多有 ${MAX_ACTIVE_LINKS} 个有效的临时链接，请先撤销一个。`,
    });
  }
  const token = randomBytes(32).toString('base64url');
  const [row] = await ctx.db
    .insert(tempLinks)
    .values({
      id: randomId(16),
      artifactId: artifact.id,
      version,
      tokenHash: hashToken(token),
      label,
      createdBy: principal.user.id,
      expiresAt: new Date(now.getTime() + LINK_LIFETIMES[lifetime] * 1000),
    })
    .returning();
  return {
    link: view({ ...row!, creator: principal.user.email }, now),
    url: linkUrl(ctx, artifact.id, version, token),
  };
}

export async function revokeLink(ctx: AppContext, principal: Principal, artifactId: string, linkId: string) {
  const artifact = await loadManaged(ctx, artifactId, principal, { allowDeleted: true });
  const [row] = await ctx.db
    .update(tempLinks)
    .set({ revokedAt: ctx.now(), revokedBy: principal.user.id })
    .where(and(eq(tempLinks.id, linkId), eq(tempLinks.artifactId, artifact.id), isNull(tempLinks.revokedAt)))
    .returning({ id: tempLinks.id });
  const [exists] = row
    ? [row]
    : await ctx.db
        .select({ id: tempLinks.id })
        .from(tempLinks)
        .where(and(eq(tempLinks.id, linkId), eq(tempLinks.artifactId, artifact.id)));
  if (!exists) throw new AppError(404, 'LINK_NOT_FOUND', { en: 'There is no such link.', zh: '没有这个链接。' });
  validity.delete(linkId);
  return { ok: true as const, revoked: linkId };
}

/** The link a token opens, with its artifact, when both may still be used. */
export async function openLink(
  ctx: AppContext,
  token: string,
): Promise<{ link: typeof tempLinks.$inferSelect; artifact: ArtifactRow } | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const now = ctx.now();
  const [link] = await ctx.db
    .select()
    .from(tempLinks)
    .where(and(eq(tempLinks.tokenHash, hashToken(token)), isNull(tempLinks.revokedAt), gt(tempLinks.expiresAt, now)))
    .limit(1);
  if (!link) return null;
  const artifact = await loadArtifact(ctx, link.artifactId);
  if (!artifact || artifact.deletedAt || artifact.blockedAt) return null;
  await ctx.db
    .update(tempLinks)
    .set({ lastUsedAt: now, uses: sql`${tempLinks.uses} + 1` })
    .where(eq(tempLinks.id, link.id));
  return { link, artifact };
}

/** Recent answers to "may link X still open artifact A at version V", so revoking takes effect within 30 seconds. */
const validity = new Map<string, { until: number; artifactId: string; version: number | null; expiresAt: number }>();

/** When the link may still open this artifact and version: the moment it expires (ms); otherwise null. */
export async function linkValidUntil(
  ctx: AppContext,
  linkId: string,
  artifactId: string,
  version: number | null,
): Promise<number | null> {
  const nowMs = ctx.now().getTime();
  let entry = validity.get(linkId);
  if (!entry || entry.until < nowMs) {
    const [row] = await ctx.db
      .select({ artifactId: tempLinks.artifactId, version: tempLinks.version, expiresAt: tempLinks.expiresAt })
      .from(tempLinks)
      .where(and(eq(tempLinks.id, linkId), isNull(tempLinks.revokedAt)))
      .limit(1);
    entry = row
      ? {
          until: nowMs + VALIDITY_CACHE_MS,
          artifactId: row.artifactId,
          version: row.version,
          expiresAt: row.expiresAt.getTime(),
        }
      : { until: nowMs + VALIDITY_CACHE_MS, artifactId: '', version: null, expiresAt: 0 };
    validity.set(linkId, entry);
    if (validity.size > 10_000) validity.delete(validity.keys().next().value!);
  }
  if (entry.artifactId !== artifactId || entry.version !== version || entry.expiresAt <= nowMs) return null;
  return entry.expiresAt;
}

/** Removes links that expired or were revoked more than 30 days ago (hourly cleanup). */
export async function deleteOldLinks(ctx: AppContext): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - 30 * 86_400_000);
  const rows = await ctx.db
    .delete(tempLinks)
    .where(or(lt(tempLinks.expiresAt, cutoff), lt(tempLinks.revokedAt, cutoff)))
    .returning({ id: tempLinks.id });
  return rows.length;
}
