// Warnings that help an agent keep a space tidy: a new artifact with the same title as a recent one (probably meant as
// an update), and a new tag that looks like a typo of one in use. Messages are English: they are read from CLI and MCP
// output.
import { similarTags } from '@artifact-center/core';
import { artifacts } from '@artifact-center/db';
import { and, desc, eq, gte, isNull, ne, type SQL, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { artifactLinks } from './access';

/** A new artifact with the title of one updated this many days ago or later is probably meant as an update. */
export const SIMILAR_TITLE_DAYS = 7;

export interface Hint {
  code: 'SIMILAR_TITLE' | 'TAG_SIMILAR';
  message: string;
  [detail: string]: unknown;
}

type Tx = Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];
type Reader = Pick<Tx, 'select' | 'selectDistinct'>;

/** The space of an artifact, as a condition: its team's, or its owner's personal space. */
export function spaceOf(artifact: { teamId: string | null; ownerId: string }): SQL {
  return artifact.teamId
    ? eq(artifacts.teamId, artifact.teamId)
    : and(eq(artifacts.ownerId, artifact.ownerId), isNull(artifacts.teamId))!;
}

/** The tags in use on artifacts matching `where`, leaving out deleted ones. */
export async function tagsIn(db: Reader, where: SQL): Promise<string[]> {
  const rows = await db
    .selectDistinct({ tag: sql<string>`unnest(${artifacts.tags})` })
    .from(artifacts)
    .where(and(where, isNull(artifacts.deletedAt)));
  return rows.map((row) => row.tag);
}

/** A warning for each new tag that looks like a typo of one already in use. */
export function similarTagHints(tags: string[], existing: string[]): Hint[] {
  return similarTags(tags, existing).map(({ tag, existing: other }) => ({
    code: 'TAG_SIMILAR',
    message: `The tag "${tag}" looks like "${other}", which is already in use in this space. If they mean the same, use "${other}".`,
    tag,
    existing: other,
  }));
}

/**
 * Hints for a publish into a space: `title` (new artifacts only) is compared with the titles of artifacts updated in
 * the last {@link SIMILAR_TITLE_DAYS} days, `tags` with the tags in use there.
 */
export async function publishHints(
  ctx: AppContext,
  space: { teamId: string | null; ownerId: string },
  options: { title?: string | null; tags?: string[] | null; exclude?: string },
): Promise<Hint[]> {
  const hints: Hint[] = [];
  const where = and(spaceOf(space), options.exclude ? ne(artifacts.id, options.exclude) : undefined)!;
  if (options.title) {
    const since = new Date(ctx.now().getTime() - SIMILAR_TITLE_DAYS * 86_400_000);
    const key = (value: unknown) => sql`regexp_replace(lower(${value}), '\\s+', '', 'g')`;
    const [same] = await ctx.db
      .select({ id: artifacts.id, title: artifacts.title, updatedAt: artifacts.updatedAt })
      .from(artifacts)
      .where(
        and(
          where,
          // An artifact in the trash or taken down cannot be updated: no reason to suggest it.
          isNull(artifacts.deletedAt),
          isNull(artifacts.blockedAt),
          gte(artifacts.updatedAt, since),
          sql`${key(artifacts.title)} = ${key(options.title)}`,
        ),
      )
      .orderBy(desc(artifacts.updatedAt))
      .limit(1);
    if (same) {
      const { viewUrl } = artifactLinks(ctx, same.id, 1);
      hints.push({
        code: 'SIMILAR_TITLE',
        message: `"${same.title}" was also published in this space in the last ${SIMILAR_TITLE_DAYS} days (${viewUrl}). This created a new artifact; if it was meant as a new version of that one, publish again with --update ${viewUrl} and remove the new one.`,
        artifactId: same.id,
        viewUrl,
        title: same.title,
        updatedAt: same.updatedAt.toISOString(),
      });
    }
  }
  if (options.tags && options.tags.length > 0) {
    hints.push(...similarTagHints(options.tags, await tagsIn(ctx.db, spaceOf(space))));
  }
  return hints;
}
