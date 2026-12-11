// What the viewer page needs besides the artifact itself: a person's reading preferences, whether heading navigation is
// on, the latest version numbers (to tell a reader a newer version is out), and other artifacts with the same tags.
import { AppError, normalizeLang } from '@artifact-center/core';
import { artifactLanguages, artifacts, teams, userPreferences } from '@artifact-center/db';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, artifactLinks, canManage, canRead, loadArtifact, notFound } from './access';

export interface Preferences {
  /** Heading navigation in the viewer for the person's own (personal-space) artifacts. */
  toc: boolean;
  /** The language version to read when an artifact has several; null follows the interface language. */
  contentLang: string | null;
}

export async function getPreferences(ctx: AppContext, userId: string): Promise<Preferences> {
  const [row] = await ctx.db
    .select({ toc: userPreferences.toc, contentLang: userPreferences.contentLang })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  return { toc: row?.toc ?? true, contentLang: row?.contentLang ?? null };
}

export async function setPreferences(ctx: AppContext, userId: string, body: Record<string, unknown>) {
  const patch: { toc?: boolean; contentLang?: string | null } = {};
  if (body.toc !== undefined) {
    if (typeof body.toc !== 'boolean') {
      throw new AppError(400, 'INVALID_SETTINGS', {
        en: 'toc must be true or false.',
        zh: 'toc 必须是 true 或 false。',
      });
    }
    patch.toc = body.toc;
  }
  if (body.contentLang !== undefined) {
    if (body.contentLang === null || body.contentLang === 'auto') patch.contentLang = null;
    else {
      const lang = normalizeLang(body.contentLang);
      if (!lang) {
        throw new AppError(400, 'INVALID_SETTINGS', {
          en: 'contentLang must be "auto" or a supported language such as "en" or "zh".',
          zh: 'contentLang 必须是 auto 或支持的语言，比如 en、zh。',
        });
      }
      patch.contentLang = lang;
    }
  }
  if (Object.keys(patch).length > 0) {
    await ctx.db
      .insert(userPreferences)
      .values({ userId, ...patch, updatedAt: ctx.now() })
      .onConflictDoUpdate({ target: userPreferences.userId, set: { ...patch, updatedAt: ctx.now() } });
  }
  return { ok: true as const, preferences: await getPreferences(ctx, userId) };
}

/** Whether the artifact's space has heading navigation on: the team's setting, or the owner's. */
export async function spaceToc(ctx: AppContext, artifact: ArtifactRow): Promise<boolean> {
  if (artifact.teamId) {
    const [team] = await ctx.db.select({ toc: teams.toc }).from(teams).where(eq(teams.id, artifact.teamId)).limit(1);
    return team?.toc ?? true;
  }
  return (await getPreferences(ctx, artifact.ownerId)).toc;
}

/** Loads an artifact the principal may read (any version), or throws not found. */
async function readable(ctx: AppContext, principal: Principal | null, id: string): Promise<ArtifactRow> {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact) throw notFound();
  const viewer = principal ? { id: principal.user.id, email: principal.user.email } : null;
  if (await canRead(ctx, artifact, viewer, null)) return artifact;
  if (principal && !artifact.deletedAt && (await canManage(ctx, artifact, principal.user))) return artifact;
  throw notFound();
}

/**
 * The latest version of the main line and of each language: the viewer asks for it every so often while it shows a
 * latest version. It only reads the artifact's row, records no view and hands out no access.
 */
export async function latestVersions(ctx: AppContext, principal: Principal | null, id: string) {
  const artifact = await readable(ctx, principal, id);
  const lines = await ctx.db
    .select({ lang: artifactLanguages.lang, latestVersion: artifactLanguages.latestVersion })
    .from(artifactLanguages)
    .where(eq(artifactLanguages.artifactId, artifact.id));
  return {
    ok: true as const,
    latestVersion: artifact.latestVersion,
    languages: Object.fromEntries(lines.map((line) => [line.lang, line.latestVersion])),
  };
}

const RELATED_PER_TAG = 3;

/**
 * Other artifacts in the same space that share a tag, for people who manage this one (they see those in their own
 * list anyway). One group per tag, in the artifact's order, with the most recently updated first; an artifact listed
 * under an earlier tag is not repeated, and a tag with nothing left to list is left out. `count` is how many artifacts
 * in the space have the tag, this one included.
 */
export async function relatedByTag(ctx: AppContext, principal: Principal, id: string) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact || artifact.deletedAt || !(await canManage(ctx, artifact, principal.user))) throw notFound();
  const space = artifact.teamId
    ? eq(artifacts.teamId, artifact.teamId)
    : and(eq(artifacts.ownerId, artifact.ownerId), isNull(artifacts.teamId));
  const seen = new Set([artifact.id]);
  const groups = [];
  for (const tag of artifact.tags) {
    const hasTag = sql`${artifacts.tags} @> ARRAY[${tag}]::text[]`;
    const [total] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(artifacts)
      .where(and(space, hasTag, isNull(artifacts.deletedAt)));
    const rows = await ctx.db
      .select({
        id: artifacts.id,
        title: artifacts.title,
        kind: artifacts.kind,
        latestVersion: artifacts.latestVersion,
        updatedAt: artifacts.updatedAt,
      })
      .from(artifacts)
      .where(and(space, hasTag, isNull(artifacts.deletedAt), ne(artifacts.id, artifact.id)))
      .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
      .limit(RELATED_PER_TAG + seen.size);
    const fresh = rows.filter((row) => !seen.has(row.id)).slice(0, RELATED_PER_TAG);
    if (fresh.length === 0) continue;
    for (const row of fresh) seen.add(row.id);
    groups.push({
      tag,
      count: total?.n ?? 0,
      artifacts: fresh.map((row) => ({
        id: row.id,
        title: row.title,
        kind: row.kind,
        updatedAt: row.updatedAt.toISOString(),
        viewUrl: artifactLinks(ctx, row.id, row.latestVersion).viewUrl,
      })),
    });
  }
  return { ok: true as const, groups };
}
