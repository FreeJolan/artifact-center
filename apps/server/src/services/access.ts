import { AppError, contentOrigin, isArtifactId } from '@artifact-center/core';
import { artifactShares, artifacts, type TeamRole, teamMembers, teams, type Visibility } from '@artifact-center/db';
import { and, eq, isNull } from 'drizzle-orm';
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

/** The viewer's role in a team, or null when they are not in it (or the team was deleted). */
export async function teamRoleOf(ctx: AppContext, teamId: string, userId: string): Promise<TeamRole | null> {
  const [row] = await ctx.db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), isNull(teams.deletedAt)))
    .limit(1);
  return row?.role ?? null;
}

/**
 * Whether a viewer may read a version. The owner of a personal artifact, members of a team artifact's team (its
 * publisher only while they are in the team) and people on the share list can read every version. With a `link` artifact anyone can read the latest-version host (`version === null`); version hosts,
 * including the one for the current latest version, stay private, so publishing a new version never leaves an old one
 * readable by strangers. Administrators get no extra read access.
 */
export async function canRead(
  ctx: AppContext,
  artifact: ArtifactRow,
  viewer: Viewer | null,
  version: number | null,
): Promise<boolean> {
  if (artifact.blockedAt || artifact.deletedAt) return false;
  if (viewer && !artifact.teamId && artifact.ownerId === viewer.id) return true;
  if (viewer && artifact.teamId && (await teamRoleOf(ctx, artifact.teamId, viewer.id))) return true;
  if (viewer && (await isSharedWith(ctx, artifact.id, viewer.email))) return true;
  return artifact.visibility === 'link' && version === null;
}

/**
 * Whether someone was let in by name: the owner of a personal artifact, a member of its team, or someone it is shared
 * with. Insiders see the history and other people's email addresses; people who reach a `link` artifact only through
 * its public link do not.
 */
export async function isInsider(ctx: AppContext, artifact: ArtifactRow, viewer: Viewer): Promise<boolean> {
  if (!artifact.teamId && artifact.ownerId === viewer.id) return true;
  if (artifact.teamId && (await teamRoleOf(ctx, artifact.teamId, viewer.id))) return true;
  return isSharedWith(ctx, artifact.id, viewer.email);
}

export function notFound(): AppError {
  return new AppError(404, 'ARTIFACT_NOT_FOUND', {
    en: 'This artifact does not exist, or you cannot see it.',
    zh: '这个产物不存在，或者你没有权限看到它。',
  });
}

/**
 * Whether someone may manage an artifact (update, share, change visibility, make links, delete and restore): the owner
 * of a personal artifact, or, for a team artifact, the team's members and admins who may publish on this instance.
 * Rights in a team come from the team role only, so the publisher of a team artifact loses them when they leave the
 * team or become a viewer. `purge` needs the owner of a personal artifact, a team admin, or the publisher while they
 * are a team member.
 */
export async function canManage(
  ctx: AppContext,
  artifact: ArtifactRow,
  user: { id: string; role?: string },
  action: 'manage' | 'purge' = 'manage',
): Promise<boolean> {
  if (!artifact.teamId) return artifact.ownerId === user.id;
  if (user.role !== 'member' && user.role !== 'admin') return false;
  const role = await teamRoleOf(ctx, artifact.teamId, user.id);
  if (role === 'admin') return true;
  return role === 'member' && (action === 'manage' || artifact.ownerId === user.id);
}

/** Loads an artifact the principal may manage, or throws as if it did not exist (see {@link canManage}). */
export async function loadManaged(
  ctx: AppContext,
  id: string,
  principal: { user: { id: string; role?: string } },
  options: { allowDeleted?: boolean; action?: 'manage' | 'purge' } = {},
) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact || !(await canManage(ctx, artifact, principal.user, options.action))) throw notFound();
  return checkUsable(artifact, options);
}

function checkUsable(artifact: ArtifactRow, options: { allowDeleted?: boolean }): ArtifactRow {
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

/** Loads an artifact the principal owns, or throws as if it did not exist. */
export async function loadOwned(ctx: AppContext, id: string, userId: string, options: { allowDeleted?: boolean } = {}) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact || artifact.ownerId !== userId) throw notFound();
  return checkUsable(artifact, options);
}

/** Links to an artifact; with `lang`, to that language line (its own host, and the viewer page showing it). */
export function artifactLinks(ctx: AppContext, artifactId: string, version: number, lang: string | null = null) {
  const { appUrl, scheme, filesDomain } = ctx.config;
  return {
    viewUrl: `${appUrl}/v/${artifactId}${lang ? `?lang=${lang}` : ''}`,
    url: `${contentOrigin(scheme, filesDomain, artifactId, null, lang)}/`,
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
