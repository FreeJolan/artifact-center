import { AppError, codeLanguage, isTextPreview, MiB, maybeText, previewKind } from '@artifact-center/core';
import { blobs, versionFiles } from '@artifact-center/db';
import type { BlobStore } from '@artifact-center/storage';
import { and, eq } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { decodeText } from '../lib/text';
import { listZip } from '../lib/zip';
import { canRead, loadArtifact, notFound } from './access';
import { bucketStore } from './buckets';
import { languageLine } from './publish';

/** The text preview shows at most this much of a file. */
export const TEXT_PREVIEW_BYTES = 2 * MiB;

async function readRange(store: BlobStore, key: string, start: number, end: number): Promise<Buffer> {
  const object = await store.get(key, { start, end });
  if (!object)
    throw new AppError(502, 'CONTENT_MISSING', {
      en: 'The content is missing from storage.',
      zh: '存储里缺少这份内容。',
    });
  const buffer = Buffer.from(await new Response(object.body).arrayBuffer());
  // A store that ignores the range returns the whole object.
  return object.range ? buffer : buffer.subarray(start, end + 1);
}

/** Data for the viewer's preview of a single-file artifact: decoded text, or a ZIP file listing. */
export async function preview(
  ctx: AppContext,
  principal: Principal | null,
  id: string,
  options: { version: number | null; mode: string; lang?: string | null },
) {
  const artifact = await loadArtifact(ctx, id);
  if (!artifact) throw notFound();
  const viewer = principal ? { id: principal.user.id, email: principal.user.email } : null;
  if (!(await canRead(ctx, artifact, viewer, options.version))) throw notFound();
  if (artifact.kind !== 'file') {
    throw new AppError(400, 'NOT_A_FILE', {
      en: 'Only single-file artifacts have previews.',
      zh: '只有单文件产物有预览。',
    });
  }
  // A language line's latest is read like the main line's latest (public for `link` artifacts).
  let version = options.version ?? artifact.latestVersion;
  if (options.version === null && options.lang && options.lang !== artifact.lang) {
    const line = await languageLine(ctx, artifact.id, options.lang);
    if (!line) throw notFound();
    version = line.latestVersion;
  }
  const [file] = await ctx.db
    .select({ path: versionFiles.path, size: blobs.size, storageKey: blobs.storageKey, bucketId: blobs.bucketId })
    .from(versionFiles)
    .innerJoin(blobs, and(eq(blobs.sha256, versionFiles.sha256), eq(blobs.bucketId, versionFiles.bucketId)))
    .where(and(eq(versionFiles.artifactId, artifact.id), eq(versionFiles.version, version)))
    .limit(1);
  if (!file) throw notFound();
  const store = await bucketStore(ctx, file.bucketId);
  const kind = previewKind(file.path);

  if (options.mode === 'zip') {
    if (kind !== 'zip')
      throw new AppError(400, 'NOT_A_ZIP', { en: 'This file is not a ZIP archive.', zh: '这个文件不是 ZIP 压缩包。' });
    const listing = await listZip((start, end) => readRange(store, file.storageKey, start, end), file.size);
    return { ok: true as const, path: file.path, size: file.size, ...listing };
  }

  if (!isTextPreview(kind) && !maybeText(file.path)) {
    throw new AppError(400, 'NOT_TEXT', { en: 'This file is not shown as text.', zh: '这个文件不按文字显示。' });
  }
  const length = Math.min(file.size, TEXT_PREVIEW_BYTES);
  const bytes = length === 0 ? Buffer.alloc(0) : await readRange(store, file.storageKey, 0, length - 1);
  const truncated = file.size > length;
  const decoded = decodeText(bytes, truncated);
  return {
    ok: true as const,
    path: file.path,
    kind: kind ?? 'text',
    language: codeLanguage(file.path),
    size: file.size,
    bytes: length,
    truncated,
    ...decoded,
  };
}
