import { AppError, contentOrigin, isArtifactId } from '@artifact-center/core';
import { artifactShares, artifacts, type Visibility } from '@artifact-center/db';
import { and, eq } from 'drizzle-orm';
import type { AppContext } from '../context';

export type ArtifactRow = typeof artifacts.$inferSelect;

export interface Viewer {
  id: string;
  email: string;
}

export async function loadArtifact(ctx: AppContext, id: string): Promise<ArtifactRow | null> {
  if (!isArtifactId(id)) return null;
  const [row] = await ctx.db.select().from(artifacts).where(eq(artifacts.id, id)).limit(1);
  return row ?? null;
}

export async function isSharedWith(ctx: AppContext, artifactId: string, email: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ email: artifactShares.email })
    .from(artifactShares)
    .where(and(eq(artifactShares.artifactId, artifactId), eq(artifactShares.email, email)))
    .limit(1);
  return Boolean(row);
}

export async function listShares(ctx: AppContext, artifactId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ email: artifactShares.email })
    .from(artifactShares)
    .where(eq(artifactShares.artifactId, artifactId))
    .orderBy(artifactShares.email);
  return rows.map((row) => row.email);
}

/**
 * Whether a viewer may read a version. Owners and people on the share list can read every version. With a `link`
 * artifact anyone can read the latest-version host (`version === null`); version hosts, including the one for the
 * current latest version, stay private, so publishing a new version never leaves an old one readable by strangers.
 * Administrators get no extra read access.
 */
export async function canRead(
  ctx: AppContext,
  artifact: ArtifactRow,
  viewer: Viewer | null,
  version: number | null,
): Promise<boolean> {
  if (artifact.blockedAt || artifact.deletedAt) return false;
  if (viewer && artifact.ownerId === viewer.id) return true;
  if (viewer && (await isSharedWith(ctx, artifact.id, viewer.email))) return true;
  return artifact.visibility === 'link' && version === null;
}

export function notFound(): AppError {
  return new AppError(404, 'ARTIFACT_NOT_FOUND', {
    en: 'This artifact does not exist, or you cannot see it.',
    zh: '这个产物不存在，或者你没有权限看到它。',
  });
}

/**
 * Loads an artifact the principal may manage (update, share, link, delete), or throws as if it did not exist. Today
 * that is the owner; teams add their members.
 */
export async function loadManaged(
  ctx: AppContext,
  id: string,
  principal: { user: { id: string } },
  options: { allowDeleted?: boolean } = {},
) {
  return loadOwned(ctx, id, principal.user.id, options);
}

/** Loads an artifact the principal owns, or throws as if it did not exist. */
export async function loadOwned(ctx: AppContext, id: string, userId: string, options: { allowDeleted?: boolean } = {}) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact || artifact.ownerId !== userId) throw notFound();
  if (artifact.deletedAt && !options.allowDeleted) {
    throw new AppError(410, 'ARTIFACT_DELETED', {
      en: 'This artifact was deleted. Restore it first.',
      zh: '这个产物已经删除，请先恢复。',
    });
  }
  if (artifact.blockedAt) {
    throw new AppError(451, 'ARTIFACT_BLOCKED', {
      en: 'An administrator has taken this artifact down.',
      zh: '这个产物已被管理员下架。',
    });
  }
  return artifact;
}

export function artifactLinks(ctx: AppContext, artifactId: string, version: number) {
  const { appUrl, scheme, filesDomain } = ctx.config;
  return {
    viewUrl: `${appUrl}/v/${artifactId}`,
    url: `${contentOrigin(scheme, filesDomain, artifactId, null)}/`,
    versionUrl: `${contentOrigin(scheme, filesDomain, artifactId, version)}/`,
  };
}

/** A sentence for the agent to relay: who can open the artifact. Always English (CLI output). */
export function describeAccess(visibility: Visibility, shares: string[]): string {
  const others = shares.length > 0 ? ` and ${shares.join(', ')}` : '';
  if (visibility === 'link') {
    return `Anyone with the link can open the latest version without signing in. Older versions are visible only to you${others}.`;
  }
  return `Private: only you${others} can open it, after signing in.`;
}
