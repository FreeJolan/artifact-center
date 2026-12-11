// Images pasted into comments. They belong to one artifact: whoever can read the artifact can add and see them, and a
// comment may only show images uploaded for its own artifact. An image lives while a comment of the person who uploaded
// it shows it: it is deleted when they edit it out or the comment goes, a day after upload when no comment took it, and
// when the artifact is purged. Images live in the instance's storage and are not counted against storage limits (like
// comments); uploads are limited per person, per minute and per day.
import { createHash } from 'node:crypto';
import { AppError, randomId } from '@artifact-center/core';
import { artifacts, commentImages, comments, storageDeletions } from '@artifact-center/db';
import { and, count, eq, gt, inArray, isNull, lt, or, sql, sum } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { canRead, loadArtifact, notFound } from './access';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES_PER_COMMENT = 20;
const UPLOADS_PER_MINUTE = 30;
/** Bytes one person may upload to comments in a day. */
export const BYTES_PER_DAY = 200 * 1024 * 1024;
const UNUSED_TTL_MS = 24 * 60 * 60 * 1000;
const IMAGE_ID_LENGTH = 20;
const IMAGE_ID_RE = /^[0-9a-hjkmnp-tv-z]{20}$/;

/** The path comment bodies use for an image (the platform's own origin, never another site). */
export const IMAGE_PATH_PREFIX = '/api/v1/comment-images/';

function storageKey(artifactId: string, imageId: string): string {
  return `c/${artifactId}/${imageId}`;
}

function imageNotFound(): AppError {
  return new AppError(404, 'IMAGE_NOT_FOUND', {
    en: 'This image does not exist, or you cannot see it.',
    zh: '这张图片不存在，或者你没有权限看到它。',
  });
}

/** The type of an image from its first bytes: PNG, JPEG, GIF or WebP (SVG can carry scripts and is refused). */
export function sniffImage(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) => values.every((value, i) => bytes[offset + i] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61)
    return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new AppError(413, 'IMAGE_TOO_LARGE', {
        en: 'An image may be at most 10 MiB.',
        zh: '图片最大 10 MiB。',
      });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function uploadImage(
  ctx: AppContext,
  principal: Principal,
  artifactId: string,
  declaredType: string | undefined,
  body: ReadableStream<Uint8Array> | null,
) {
  const artifact = await loadArtifact(ctx, artifactId);
  const viewer = { id: principal.user.id, email: principal.user.email };
  if (!artifact || !(await canRead(ctx, artifact, viewer, null))) throw notFound();
  // A form cannot send image/*: a cross-site page would need a preflight, which the API never grants.
  if (!/^image\//i.test(declaredType ?? '')) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', {
      en: 'Send the image itself as the request body, with its image/* type.',
      zh: '请求体要直接是图片，类型是 image/*。',
    });
  }
  const bytes = await readLimited(body, MAX_IMAGE_BYTES);
  const contentType = sniffImage(bytes);
  if (!contentType) {
    throw new AppError(415, 'UNSUPPORTED_IMAGE', {
      en: 'Only PNG, JPEG, GIF and WebP images can go into comments.',
      zh: '评论里只能放 PNG、JPEG、GIF 和 WebP 图片。',
    });
  }
  const id = randomId(IMAGE_ID_LENGTH);
  // The limits are checked and the row recorded under a lock per person, so parallel uploads cannot slip past them.
  // The row comes first: if writing the bytes fails, or the server stops in between, the hourly sweep finds it.
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`comment-images:${principal.user.id}`}))`);
    const now = ctx.now();
    const [recent] = await tx
      .select({ n: count() })
      .from(commentImages)
      .where(
        and(
          eq(commentImages.uploaderId, principal.user.id),
          gt(commentImages.createdAt, new Date(now.getTime() - 60_000)),
        ),
      );
    if ((recent?.n ?? 0) >= UPLOADS_PER_MINUTE) {
      throw new AppError(429, 'RATE_LIMITED', {
        en: 'Too many images in a minute. Wait a moment and try again.',
        zh: '一分钟内传的图片太多了，请稍后再试。',
      });
    }
    const [today] = await tx
      .select({ bytes: sum(commentImages.size) })
      .from(commentImages)
      .where(
        and(
          eq(commentImages.uploaderId, principal.user.id),
          gt(commentImages.createdAt, new Date(now.getTime() - UNUSED_TTL_MS)),
        ),
      );
    if (Number(today?.bytes ?? 0) + bytes.byteLength > BYTES_PER_DAY) {
      throw new AppError(429, 'RATE_LIMITED', {
        en: 'You have uploaded a lot of images to comments today. Try again tomorrow.',
        zh: '你今天往评论里传的图片太多了，请明天再试。',
      });
    }
    await tx.insert(commentImages).values({
      id,
      artifactId: artifact.id,
      uploaderId: principal.user.id,
      contentType,
      size: bytes.byteLength,
      createdAt: now,
    });
  });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try {
    await ctx.store.writeVerified(storageKey(artifact.id, id), new Blob([bytes]).stream(), bytes.byteLength, sha256);
  } catch (error) {
    await ctx.db.delete(commentImages).where(eq(commentImages.id, id));
    throw error;
  }
  return { ok: true as const, id, url: `${IMAGE_PATH_PREFIX}${id}`, contentType, size: bytes.byteLength };
}

/** Serves an image to someone who can read its artifact. */
export async function serveImage(ctx: AppContext, principal: Principal | null, id: string, ifNoneMatch?: string) {
  if (!IMAGE_ID_RE.test(id)) throw imageNotFound();
  const [row] = await ctx.db.select().from(commentImages).where(eq(commentImages.id, id)).limit(1);
  const artifact = row ? await loadArtifact(ctx, row.artifactId) : null;
  const viewer = principal ? { id: principal.user.id, email: principal.user.email } : null;
  if (!row || !artifact || !(await canRead(ctx, artifact, viewer, null))) throw imageNotFound();
  const headers: Record<string, string> = {
    'Content-Type': row.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=86400',
    ETag: `"${row.id}"`,
    Vary: 'Cookie, Authorization',
  };
  if (ifNoneMatch === headers.ETag) return new Response(null, { status: 304, headers });
  const object = await ctx.store.get(storageKey(row.artifactId, row.id));
  if (!object) throw imageNotFound();
  return new Response(object.body, { status: 200, headers: { ...headers, 'Content-Length': String(object.size) } });
}

/**
 * Comment bodies refer to images by path. Full addresses of this instance (as an agent might copy them from the CLI's
 * output) are stored as paths.
 */
export function normalizeImageLinks(ctx: AppContext, body: string): string {
  const origin = ctx.config.appUrl.replace(/\/+$/, '');
  return body.split(`${origin}${IMAGE_PATH_PREFIX}`).join(IMAGE_PATH_PREFIX);
}

const NAMED: Record<string, string> = { sol: '/', hyphen: '-', dash: '-', minus: '-', lowbar: '_', period: '.' };

/**
 * Undoes what Markdown and HTML would undo before a path reaches the browser: character references (with or without
 * the `;`), backslash escapes and percent-encoding, repeatedly, so an escaped reference cannot hide from the checks.
 * Readers' browsers only show the images the server found this way (see `images` in comment views).
 */
function undoEscapes(text: string): string {
  let out = text;
  for (let round = 0; round < 4; round += 1) {
    const next = out
      .replace(/&#x([0-9a-f]{1,6});?/gi, (whole, hex) => {
        const code = Number.parseInt(hex, 16);
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
      })
      .replace(/&#([0-9]{1,7});?/g, (whole, dec) => {
        const code = Number.parseInt(dec, 10);
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
      })
      .replace(/&([a-z]+);?/gi, (whole, name) => NAMED[name.toLowerCase()] ?? whole)
      .replace(/\\([!-/:-@[-`{-~])/g, '$1')
      .replace(/%([0-9a-f]{2})/gi, (whole, hex) => {
        const code = Number.parseInt(hex, 16);
        return code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : whole;
      });
    if (next === out) break;
    out = next;
  }
  return out;
}

/** The images a comment body shows. */
export function imageIdsIn(body: string): string[] {
  const ids = new Set<string>();
  for (const match of undoEscapes(body).matchAll(/\/api\/v1\/comment-images\/([0-9a-z]{20})/gi)) {
    ids.add(match[1]!.toLowerCase());
  }
  return [...ids];
}

/**
 * Checks that every image a comment shows was uploaded for this artifact (an image of another artifact could be one
 * its readers cannot see), and that there are not too many. Called before the comment is written.
 */
export async function checkImages(ctx: AppContext, artifactId: string, body: string): Promise<string[]> {
  const ids = imageIdsIn(body);
  if (ids.length === 0) return ids;
  if (ids.length > MAX_IMAGES_PER_COMMENT) {
    throw new AppError(400, 'TOO_MANY_IMAGES', {
      en: `A comment can show at most ${MAX_IMAGES_PER_COMMENT} images.`,
      zh: `一条评论最多放 ${MAX_IMAGES_PER_COMMENT} 张图片。`,
    });
  }
  const rows = await ctx.db
    .select({ id: commentImages.id })
    .from(commentImages)
    .where(and(inArray(commentImages.id, ids), eq(commentImages.artifactId, artifactId)));
  if (rows.length !== ids.length) {
    throw new AppError(400, 'IMAGE_NOT_FOUND', {
      en: 'The comment shows an image that was not uploaded to this artifact’s comments.',
      zh: '评论里有一张图片不是在这个产物的评论里上传的。',
    });
  }
  return ids;
}

/** After the comment was written: its images are in use, so the sweep of unused uploads leaves them. */
export async function markImagesUsed(ctx: AppContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await ctx.db
    .update(commentImages)
    .set({ usedAt: ctx.now() })
    .where(and(inArray(commentImages.id, ids), isNull(commentImages.usedAt)));
}

/**
 * Deletes image rows and their bytes. The storage keys go to the deletion queue first (in the same transaction), so
 * bytes that cannot be deleted right now are retried by the hourly job instead of being left behind.
 */
async function deleteRows(ctx: AppContext, rows: { id: string; artifactId: string; size: number }[]): Promise<number> {
  if (rows.length === 0) return 0;
  const keys = rows.map((row) => ({ row, key: storageKey(row.artifactId, row.id) }));
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(storageDeletions)
      .values(keys.map(({ row, key }) => ({ storageKey: key, bucketId: '', size: row.size, createdAt: ctx.now() })))
      .onConflictDoNothing();
    await tx.delete(commentImages).where(
      inArray(
        commentImages.id,
        rows.map((row) => row.id),
      ),
    );
  });
  for (const { key } of keys) {
    try {
      await ctx.store.delete(key);
      await ctx.db.update(storageDeletions).set({ deletedAt: ctx.now() }).where(eq(storageDeletions.storageKey, key));
    } catch {
      // Left in the queue for the hourly job.
    }
  }
  return rows.length;
}

const ROW = { id: commentImages.id, artifactId: commentImages.artifactId, size: commentImages.size };

/**
 * After comments were edited or deleted: deletes the images among `ids` that no remaining comment of their uploader
 * shows, so that deleting a comment with a wrong screenshot deletes the screenshot, even if someone else quoted it.
 */
export async function releaseImages(ctx: AppContext, artifactId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const candidates = await ctx.db
    .select({ ...ROW, uploaderId: commentImages.uploaderId })
    .from(commentImages)
    .where(and(eq(commentImages.artifactId, artifactId), inArray(commentImages.id, ids)));
  const unused = [];
  for (const image of candidates) {
    const [still] = await ctx.db
      .select({ id: comments.id })
      .from(comments)
      .where(
        and(
          eq(comments.artifactId, artifactId),
          eq(comments.authorId, image.uploaderId),
          isNull(comments.deletedAt),
          sql`${comments.body} ILIKE ${`%${image.id}%`}`,
        ),
      )
      .limit(1);
    if (!still) unused.push(image);
  }
  await deleteRows(ctx, unused);
}

/** Deletes the comment images of purged artifacts. */
export async function deleteArtifactImages(ctx: AppContext, artifactIds: string[]): Promise<number> {
  if (artifactIds.length === 0) return 0;
  const rows = await ctx.db.select(ROW).from(commentImages).where(inArray(commentImages.artifactId, artifactIds));
  return deleteRows(ctx, rows);
}

/** Hourly: images no comment took within a day, and images of artifacts that no longer exist. */
export async function sweepImages(ctx: AppContext, deadline: number): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - UNUSED_TTL_MS);
  let removed = 0;
  while (Date.now() < deadline) {
    const rows = await ctx.db
      .select(ROW)
      .from(commentImages)
      .where(
        or(
          and(isNull(commentImages.usedAt), lt(commentImages.createdAt, cutoff)),
          sql`NOT EXISTS (SELECT 1 FROM ${artifacts} WHERE ${artifacts.id} = ${commentImages.artifactId})`,
        ),
      )
      .limit(200);
    if (rows.length === 0) break;
    removed += await deleteRows(ctx, rows);
    if (rows.length < 200) break;
  }
  return removed;
}
