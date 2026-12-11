import { createHash } from 'node:crypto';
import {
  AppError,
  ARTIFACT_LANGUAGES,
  type ArtifactKind,
  computeContentHash,
  contentTypeFor,
  detectSecret,
  isArtifactKind,
  isRoutingMode,
  isTextLike,
  type ManifestFile,
  MiB,
  newArtifactId,
  newUploadId,
  normalizeDescription,
  normalizeLang,
  normalizeManifest,
  normalizeTags,
  normalizeTitle,
  type RoutingMode,
  UPLOAD_ID_RE,
} from '@artifact-center/core';
import {
  artifactLanguages,
  artifactShares,
  artifacts,
  blobs,
  type UploadPending,
  type UploadRequest,
  uploads,
  type Visibility,
  versionFiles,
  versions,
} from '@artifact-center/db';
import { type BlobStore, blobKey, IntegrityError } from '@artifact-center/storage';
import { and, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import { requirePublisher } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, artifactLinks, describeAccess, listShares, loadArtifact, loadManaged } from './access';
import { bucketOfSpace, bucketStore } from './buckets';
import { publishHints } from './hints';
import { notify } from './notifications';
import { lockSpace, quotaError, type Space, spaceLimit, spaceOfArtifact, spaceUsage } from './quotas';
import { holdBlobs } from './reclaim';
import { canPublishTo, TEAM_SLUG_RE, teamBySlug, teamMismatch, teamNotFound } from './teams';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const PRESIGN_SECONDS = 15 * 60;
const SCAN_FILE_LIMIT = 1 * MiB;
const SCAN_TOTAL_LIMIT = 16 * MiB;
const MAX_SHARES = 50;
const MAX_OPEN_UPLOADS = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PublishWarning {
  code: string;
  message: string;
  /** Details some warnings carry, e.g. the `viewUrl` of the artifact with the same title. */
  [detail: string]: unknown;
}

export interface PublishResult {
  ok: true;
  artifactId: string;
  version: number;
  title: string;
  description: string;
  tags: string[];
  kind: ArtifactKind;
  viewUrl: string;
  url: string;
  versionUrl: string;
  visibility: Visibility;
  shares: string[];
  access: string;
  routing: RoutingMode;
  unchanged: boolean;
  uploaded: { files: number; bytes: number };
  warnings: PublishWarning[];
}

export interface UploadPlanItem {
  sha256: string;
  size: number;
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
  /** Send the caller's credentials with this request (uploads that go through the server). */
  authenticate: boolean;
}

export type CreateUploadResult =
  | PublishResult
  | {
      ok: true;
      uploadId: string;
      artifactId: string | null;
      isUpdate: boolean;
      plan: UploadPlanItem[];
      expiresAt: string;
    };

function bad(code: string, en: string, zh: string, details?: Record<string, unknown>): AppError {
  return new AppError(400, code, { en, zh }, details);
}

function parseShares(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value))
    throw bad('INVALID_SHARES', 'shares must be a list of email addresses.', 'shares 必须是邮箱列表。');
  const emails = [...new Set(value.map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : '')))];
  const invalid = emails.filter((email) => !EMAIL_RE.test(email));
  if (invalid.length > 0) {
    throw bad('INVALID_SHARES', `Not an email address: ${invalid.join(', ')}`, `不是邮箱地址：${invalid.join(', ')}`, {
      invalid,
    });
  }
  if (emails.length > MAX_SHARES) {
    throw bad('INVALID_SHARES', `Share with at most ${MAX_SHARES} people.`, `最多分享给 ${MAX_SHARES} 个人。`);
  }
  return emails;
}

function parseLang(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const lang = normalizeLang(value);
  if (!lang) {
    throw bad(
      'INVALID_LANG',
      `lang must be one of ${ARTIFACT_LANGUAGES.join(', ')}.`,
      `lang 必须是 ${ARTIFACT_LANGUAGES.join('、')} 之一。`,
    );
  }
  return lang;
}

/** A language line of an artifact, or null. */
export async function languageLine(ctx: AppContext | { db: Tx }, artifactId: string, lang: string) {
  const [row] = await ctx.db
    .select()
    .from(artifactLanguages)
    .where(and(eq(artifactLanguages.artifactId, artifactId), eq(artifactLanguages.lang, lang)))
    .limit(1);
  return row ?? null;
}

export function parseUploadRequest(
  ctx: AppContext,
  body: Record<string, unknown>,
): UploadRequest & { artifactId: string | null; force: boolean; team: string | null } {
  if (!isArtifactKind(body.kind))
    throw bad('INVALID_KIND', 'kind must be "site" or "file".', 'kind 必须是 site 或 file。');
  const allowSecrets = body.allowSecrets === true;
  const files = normalizeManifest(body.kind, body.files, { allowSecrets, limits: ctx.config.limits });
  if (
    body.visibility !== undefined &&
    body.visibility !== null &&
    body.visibility !== 'private' &&
    body.visibility !== 'link'
  ) {
    throw bad('INVALID_VISIBILITY', 'visibility must be "private" or "link".', 'visibility 必须是 private 或 link。');
  }
  if (body.routing !== undefined && !isRoutingMode(body.routing)) {
    throw bad('INVALID_ROUTING', 'routing must be "static" or "spa".', 'routing 必须是 static 或 spa。');
  }
  const artifactId = typeof body.artifactId === 'string' && body.artifactId ? body.artifactId : null;
  if (
    body.team !== undefined &&
    body.team !== null &&
    (typeof body.team !== 'string' || !TEAM_SLUG_RE.test(body.team))
  ) {
    throw bad('INVALID_TEAM', 'team must be a team slug.', 'team 必须是团队标识。');
  }
  return {
    kind: body.kind,
    files,
    title: typeof body.title === 'string' ? body.title : null,
    explicitTitle: body.explicitTitle === true,
    visibility: (body.visibility as Visibility | undefined) ?? null,
    shares: parseShares(body.shares),
    routing: (body.routing as RoutingMode | undefined) ?? null,
    allowSecrets,
    artifactId,
    force: body.force === true,
    team: (body.team as string | undefined) ?? null,
    lang: parseLang(body.lang),
    description:
      body.description === undefined || body.description === null ? null : normalizeDescription(body.description),
    tags: body.tags === undefined || body.tags === null ? null : normalizeTags(body.tags),
  };
}

/**
 * Content this user already has on the server: blobs referenced by their own artifacts, with the verified size.
 * Deduplication is per owner, so nobody can reference (or learn about) another user's content by its hash.
 */
async function ownedBlobs(
  ctx: AppContext,
  userId: string,
  shas: string[],
  bucketId: string,
): Promise<Map<string, number>> {
  if (shas.length === 0) return new Map();
  // Only content in the bucket the upload goes to: deduplication never crosses buckets.
  const rows = await ctx.db
    .selectDistinct({ sha256: blobs.sha256, size: blobs.size })
    .from(versionFiles)
    .innerJoin(artifacts, eq(artifacts.id, versionFiles.artifactId))
    .innerJoin(blobs, and(eq(blobs.sha256, versionFiles.sha256), eq(blobs.bucketId, versionFiles.bucketId)))
    .where(and(eq(artifacts.ownerId, userId), inArray(versionFiles.sha256, shas), eq(versionFiles.bucketId, bucketId)));
  return new Map(rows.map((row) => [row.sha256, row.size]));
}

async function contentHashOf(ctx: AppContext, artifactId: string, version: number | null): Promise<string | null> {
  if (version === null) return null;
  const [row] = await ctx.db
    .select({ contentHash: versions.contentHash })
    .from(versions)
    .where(and(eq(versions.artifactId, artifactId), eq(versions.number, version)))
    .limit(1);
  return row?.contentHash ?? null;
}

/** Applies the visibility and share changes the CLI may make to an existing artifact: it may only narrow access. */
async function narrowAccess(
  ctx: AppContext,
  artifact: ArtifactRow,
  request: Pick<UploadRequest, 'visibility' | 'shares'>,
): Promise<{ visibility: Visibility; narrowed: boolean; removed: string[] }> {
  let visibility = artifact.visibility;
  let narrowed = false;
  if (request.visibility && request.visibility !== artifact.visibility) {
    if (request.visibility === 'link') throw accessExpandForbidden();
    visibility = 'private';
    narrowed = true;
  }
  const removed: string[] = [];
  if (request.shares) {
    const current = await listShares(ctx, artifact.id);
    const added = request.shares.filter((email) => !current.includes(email));
    if (added.length > 0) throw accessExpandForbidden({ added });
    removed.push(...current.filter((email) => !request.shares!.includes(email)));
    if (removed.length > 0) narrowed = true;
  }
  return { visibility, narrowed, removed };
}

export function accessExpandForbidden(details?: Record<string, unknown>): AppError {
  return new AppError(
    403,
    'ACCESS_EXPAND_FORBIDDEN',
    {
      en: 'The CLI can only narrow who can open an existing artifact. Widen access in the web app.',
      zh: 'CLI 只能缩小已有产物的可见范围。扩大范围请到网页上操作。',
    },
    details,
  );
}

function resultOf(
  ctx: AppContext,
  artifact: ArtifactRow,
  version: number,
  shares: string[],
  extras: { unchanged: boolean; uploaded: { files: number; bytes: number }; warnings: PublishWarning[] },
  line: { lang: string; title: string | null } | null = null,
): PublishResult {
  return {
    ok: true,
    artifactId: artifact.id,
    version,
    ...(line ? { lang: line.lang } : {}),
    title: line?.title ?? artifact.title,
    description: artifact.description,
    tags: artifact.tags,
    kind: artifact.kind,
    ...artifactLinks(ctx, artifact.id, version, line?.lang ?? null),
    visibility: artifact.visibility,
    shares,
    access: describeAccess(artifact.visibility, shares),
    routing: artifact.routing,
    ...extras,
  };
}

async function buildResult(
  ctx: AppContext,
  artifact: ArtifactRow,
  version: number,
  extras: { unchanged: boolean; uploaded: { files: number; bytes: number }; warnings: PublishWarning[] },
  line: { lang: string; title: string | null } | null = null,
): Promise<PublishResult> {
  return resultOf(ctx, artifact, version, await listShares(ctx, artifact.id), extras, line);
}

class AlreadyCompleted extends Error {}

/**
 * Leaves the tags as they are in the database at the time of the write, not as read earlier: tags change in bulk
 * (renames, bulk edits) while an upload runs, and an update that does not name tags must not put the old ones back.
 */
const keepTags = sql`${artifacts.tags}` as unknown as string[];

function defaultTitle(kind: ArtifactKind, files: ManifestFile[], title: string | null): string {
  return normalizeTitle(title, kind === 'file' ? (files[0]?.path ?? 'Untitled') : 'Untitled');
}

export async function createUpload(
  ctx: AppContext,
  principal: Principal,
  body: Record<string, unknown>,
): Promise<CreateUploadResult> {
  requirePublisher(principal);
  const request = parseUploadRequest(ctx, body);
  const contentHash = computeContentHash(request.kind, request.files);
  let artifact: ArtifactRow | null = null;
  let lineRow: Awaited<ReturnType<typeof languageLine>> = null;

  if (request.artifactId) {
    artifact = await loadManaged(ctx, request.artifactId, principal);
    if (request.team !== null) {
      const team = await teamBySlug(ctx, request.team);
      if (team?.id !== artifact.teamId) throw teamMismatch();
    }
    if (artifact.kind !== request.kind) {
      throw bad(
        'KIND_MISMATCH',
        `This artifact is a ${artifact.kind}; publish a ${artifact.kind} to update it.`,
        `这个产物是${artifact.kind === 'site' ? '站点' : '单个文件'}，更新时也要发布同一种。`,
      );
    }
    // Validate access changes up front so nothing is uploaded for a request that will fail.
    const access = await narrowAccess(ctx, artifact, request);
    // A language other than the main one goes to its own line of versions.
    request.line = request.lang && request.lang !== artifact.lang ? request.lang : null;
    lineRow = request.line ? await languageLine(ctx, artifact.id, request.line) : null;
    const latestOfLine = request.line ? (lineRow?.latestVersion ?? null) : artifact.latestVersion;
    if ((await contentHashOf(ctx, artifact.id, latestOfLine)) === contentHash) {
      const warnings = await publishHints(ctx, artifact, { tags: request.tags });
      if (request.line) {
        // The title given is the language's own.
        artifact = await applyMetadata(ctx, artifact, { ...request, explicitTitle: false }, access);
        if (request.explicitTitle && request.title) {
          await ctx.db
            .update(artifactLanguages)
            .set({ title: normalizeTitle(request.title, artifact.title), updatedAt: ctx.now() })
            .where(and(eq(artifactLanguages.artifactId, artifact.id), eq(artifactLanguages.lang, request.line)));
          lineRow = await languageLine(ctx, artifact.id, request.line);
        }
        return buildResult(
          ctx,
          artifact,
          latestOfLine!,
          { unchanged: true, uploaded: { files: 0, bytes: 0 }, warnings },
          { lang: request.line, title: lineRow?.title ?? null },
        );
      }
      artifact = await applyMetadata(ctx, artifact, request, access);
      return buildResult(ctx, artifact, artifact.latestVersion, {
        unchanged: true,
        uploaded: { files: 0, bytes: 0 },
        warnings,
      });
    }
  }

  // A new artifact in a team space: the publisher must be able to publish there.
  if (!artifact && request.team !== null) {
    const team = await teamBySlug(ctx, request.team);
    if (!team || !(await canPublishTo(ctx, team.id, principal))) throw teamNotFound(request.team);
    request.teamId = team.id;
  }

  const distinct = new Map<string, number>();
  for (const file of request.files) {
    const known = distinct.get(file.sha256);
    if (known !== undefined && known !== file.size) throw sizeMismatch(file.path);
    distinct.set(file.sha256, file.size);
  }
  // Storage counts in the artifact's space: the team's for team artifacts, the publisher's own otherwise. The space
  // also decides the bucket the bytes go to.
  const space: Space = artifact
    ? spaceOfArtifact(artifact)
    : request.teamId
      ? { kind: 'team', id: request.teamId }
      : { kind: 'user', id: principal.user.id };
  const bucketId = await bucketOfSpace(ctx, space);
  const store = await bucketStore(ctx, bucketId);
  const have = await ownedBlobs(ctx, principal.user.id, [...distinct.keys()], bucketId);
  for (const file of request.files) {
    const size = have.get(file.sha256);
    if (size !== undefined && size !== file.size) throw sizeMismatch(file.path);
  }
  const missing = [...distinct].filter(([sha]) => !have.has(sha));

  const now = ctx.now();
  const [openCount] = await ctx.db
    .select({ count: count() })
    .from(uploads)
    .where(and(eq(uploads.userId, principal.user.id), eq(uploads.status, 'open'), gt(uploads.expiresAt, now)));
  if ((openCount?.count ?? 0) >= MAX_OPEN_UPLOADS) {
    throw new AppError(429, 'TOO_MANY_UPLOADS', {
      en: 'Too many unfinished uploads. Finish or wait for them to expire (24 hours), then publish again.',
      zh: '未完成的上传太多。请完成它们或等它们过期（24 小时）后再发布。',
    });
  }
  const usage = await spaceUsage(ctx.db, space, now);
  const incoming = missing.reduce((total, [, size]) => total + size, 0);
  const limit = await spaceLimit(ctx, space);
  if (usage + incoming > limit) throw quotaError(limit, space);

  const uploadId = newUploadId();
  const expiresAt = new Date(now.getTime() + UPLOAD_TTL_MS);
  const pending: UploadPending = {};
  const plan: UploadPlanItem[] = [];
  for (const [sha256, size] of missing) {
    const key = blobKey(sha256, uploadId);
    pending[sha256] = { key, size };
    const direct = await store.presignPut(key, size, sha256, PRESIGN_SECONDS);
    plan.push(
      direct
        ? { sha256, size, method: 'PUT', url: direct.url, headers: direct.headers, authenticate: false }
        : {
            sha256,
            size,
            method: 'PUT',
            url: `${ctx.config.appUrl}/api/v1/uploads/${uploadId}/blobs/${sha256}`,
            headers: { 'content-type': 'application/octet-stream' },
            authenticate: true,
          },
    );
  }

  // Blobs the client skips stay on the server at least until this upload expires.
  await holdBlobs(ctx, bucketId, [...have.keys()], expiresAt);
  const { artifactId: _artifactId, force: _force, team: _team, ...stored } = request;
  await ctx.db.insert(uploads).values({
    id: uploadId,
    userId: principal.user.id,
    artifactId: artifact?.id ?? null,
    teamId: space.kind === 'team' ? space.id : null,
    bucketId,
    // The version the update builds on: the main line's latest, or the language line's (0 when it starts one).
    baseVersion: request.force
      ? null
      : request.line
        ? (lineRow?.latestVersion ?? 0)
        : (artifact?.latestVersion ?? null),
    request: stored,
    pending,
    expiresAt,
  });
  return {
    ok: true,
    uploadId,
    artifactId: artifact?.id ?? null,
    isUpdate: artifact !== null,
    plan,
    expiresAt: expiresAt.toISOString(),
  };
}

async function applyMetadata(
  ctx: AppContext,
  artifact: ArtifactRow,
  request: Pick<UploadRequest, 'title' | 'explicitTitle' | 'routing' | 'description' | 'tags'>,
  access: { visibility: Visibility; narrowed: boolean; removed: string[] },
): Promise<ArtifactRow> {
  const title = request.explicitTitle && request.title ? normalizeTitle(request.title, artifact.title) : artifact.title;
  if (access.removed.length > 0) {
    await ctx.db
      .delete(artifactShares)
      .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, access.removed)));
  }
  const routing = request.routing ?? artifact.routing;
  const description = request.description ?? artifact.description;
  const tags = request.tags ?? artifact.tags;
  if (
    title === artifact.title &&
    routing === artifact.routing &&
    description === artifact.description &&
    tags.join(',') === artifact.tags.join(',') &&
    !access.narrowed
  )
    return artifact;
  // A new description or new tags alone is not an update (see updateArtifact): the update time stays.
  const update = title !== artifact.title || routing !== artifact.routing || access.narrowed;
  const [updated] = await ctx.db
    .update(artifacts)
    .set({
      title,
      description,
      tags: request.tags ?? keepTags,
      routing,
      visibility: access.visibility,
      accessEpoch: access.narrowed ? sql`${artifacts.accessEpoch} + 1` : artifact.accessEpoch,
      ...(update ? { updatedAt: ctx.now() } : {}),
    })
    .where(eq(artifacts.id, artifact.id))
    .returning();
  return updated ?? artifact;
}

function sizeMismatch(path: string): AppError {
  return new AppError(
    400,
    'SIZE_MISMATCH',
    { en: `The size given for ${path} does not match its content.`, zh: `${path} 的大小和它的内容不符。` },
    { path },
  );
}

function uploadNotFound(): AppError {
  return new AppError(404, 'UPLOAD_NOT_FOUND', {
    en: 'This upload session does not exist or has expired. Publish again.',
    zh: '这个上传会话不存在或已过期，请重新发布。',
  });
}

async function loadUpload(ctx: AppContext, principal: Principal, uploadId: string) {
  if (!UPLOAD_ID_RE.test(uploadId)) throw uploadNotFound();
  const [upload] = await ctx.db.select().from(uploads).where(eq(uploads.id, uploadId)).limit(1);
  if (!upload || upload.userId !== principal.user.id) throw uploadNotFound();
  return upload;
}

/**
 * Gives up an upload that cannot complete (a refused file, a full quota, a conflict): its reserved bytes and its place
 * among the open uploads are freed at once, and the objects it wrote that no blob uses are deleted. A completed upload
 * is left alone.
 */
export async function abandonUpload(ctx: AppContext, principal: Principal, uploadId: string) {
  const upload = await loadUpload(ctx, principal, uploadId);
  const [removed] = await ctx.db
    .delete(uploads)
    .where(and(eq(uploads.id, upload.id), eq(uploads.status, 'open')))
    .returning();
  if (!removed) return { ok: true as const, abandoned: false };
  const store = await bucketStore(ctx, removed.bucketId);
  for (const target of Object.values(removed.pending)) {
    const [registered] = await ctx.db
      .select({ key: blobs.storageKey })
      .from(blobs)
      .where(and(eq(blobs.bucketId, removed.bucketId), eq(blobs.storageKey, target.key)))
      .limit(1);
    if (!registered) await store.delete(target.key).catch(() => {});
  }
  return { ok: true as const, abandoned: true };
}

/** Receives one blob for stores that cannot take direct uploads (the local disk). */
export async function putBlob(
  ctx: AppContext,
  principal: Principal,
  uploadId: string,
  sha256: string,
  body: ReadableStream<Uint8Array> | null,
): Promise<void> {
  const upload = await loadUpload(ctx, principal, uploadId);
  if (upload.status !== 'open' || upload.expiresAt < ctx.now()) throw uploadNotFound();
  const target = upload.pending[sha256];
  if (!target || !body) {
    throw bad('UNEXPECTED_BLOB', 'This upload session does not expect that file.', '这个上传会话不需要这个文件。');
  }
  const store = await bucketStore(ctx, upload.bucketId);
  if (await store.head(target.key)) return;
  try {
    await store.writeVerified(target.key, body, target.size, sha256);
  } catch (error) {
    if (error instanceof IntegrityError) {
      throw new AppError(400, 'BLOB_MISMATCH', {
        en: `The uploaded file does not match its size or SHA-256 (${sha256.slice(0, 12)}…).`,
        zh: `上传的文件和它的大小或 SHA-256 不符（${sha256.slice(0, 12)}…）。`,
      });
    }
    throw error;
  }
}

async function readText(store: BlobStore, key: string): Promise<string> {
  const object = await store.get(key);
  if (!object) return '';
  return Buffer.from(await new Response(object.body).arrayBuffer()).toString('utf8');
}

/**
 * Scans text files that were never scanned: new uploads, and existing blobs first published with --allow-secrets.
 * Returns the hashes that were actually scanned (only those may be marked as scanned).
 */
async function scanForSecrets(
  ctx: AppContext,
  store: BlobStore,
  bucketId: string,
  files: ManifestFile[],
  pending: UploadPending,
): Promise<Set<string>> {
  const existing = files.filter((file) => !pending[file.sha256]).map((file) => file.sha256);
  const unscanned = new Map<string, string>();
  if (existing.length > 0) {
    const rows = await ctx.db
      .select({ sha256: blobs.sha256, storageKey: blobs.storageKey })
      .from(blobs)
      .where(and(eq(blobs.bucketId, bucketId), inArray(blobs.sha256, existing), eq(blobs.scanned, false)));
    for (const row of rows) unscanned.set(row.sha256, row.storageKey);
  }
  let budget = SCAN_TOTAL_LIMIT;
  const scanned = new Set<string>();
  for (const file of files) {
    const key = pending[file.sha256]?.key ?? unscanned.get(file.sha256);
    if (!key || scanned.has(file.sha256) || !isTextLike(file.path) || file.size > SCAN_FILE_LIMIT) continue;
    if (file.size > budget) break;
    budget -= file.size;
    scanned.add(file.sha256);
    const found = detectSecret(await readText(store, key));
    if (found) {
      throw new AppError(
        400,
        'SECRET_DETECTED',
        {
          en: `${file.path} looks like it contains a ${found.en}. Remove it and publish again.`,
          zh: `${file.path} 里疑似有${found.zh}。去掉后重新发布。`,
        },
        { path: file.path, kind: found.en },
      );
    }
  }
  return scanned;
}

function base64Sha(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64');
}

async function verifyStored(store: BlobStore, key: string, size: number, sha256: string): Promise<boolean> {
  const head = await store.head(key);
  if (!head || head.size !== size) return false;
  if (head.checksumSha256) return head.checksumSha256 === base64Sha(sha256);
  // The local store verifies while writing; for any other store without checksums, read the bytes back.
  if (store.kind === 'local') return true;
  const object = await store.get(key);
  if (!object) return false;
  const hash = createHash('sha256');
  for await (const chunk of object.body as unknown as AsyncIterable<Uint8Array>) hash.update(chunk);
  return hash.digest('hex') === sha256;
}

/** Copies uploaded by this session that lost to an existing blob with the same content are not referenced; delete them. */
async function removeRedundantCopies(
  ctx: AppContext,
  store: BlobStore,
  bucketId: string,
  pending: UploadPending,
): Promise<void> {
  const shas = Object.keys(pending);
  if (shas.length === 0) return;
  const rows = await ctx.db
    .select({ sha256: blobs.sha256, storageKey: blobs.storageKey })
    .from(blobs)
    .where(and(eq(blobs.bucketId, bucketId), inArray(blobs.sha256, shas)));
  for (const row of rows) {
    const ours = pending[row.sha256]?.key;
    if (ours && ours !== row.storageKey) await store.delete(ours).catch(() => {});
  }
}

export async function completeUpload(ctx: AppContext, principal: Principal, uploadId: string): Promise<PublishResult> {
  const upload = await loadUpload(ctx, principal, uploadId);
  if (upload.status === 'done' && upload.result) return upload.result as unknown as PublishResult;
  if (upload.expiresAt < ctx.now()) throw uploadNotFound();
  requirePublisher(principal);
  const request = upload.request;
  const store = await bucketStore(ctx, upload.bucketId);

  // Every blob must be in storage and match its hash. When the store does not report a checksum, hash the bytes.
  const missing: string[] = [];
  for (const [sha256, target] of Object.entries(upload.pending)) {
    if (!(await verifyStored(store, target.key, target.size, sha256))) missing.push(sha256);
  }
  if (missing.length > 0) {
    throw new AppError(
      409,
      'UPLOAD_INCOMPLETE',
      { en: `${missing.length} file(s) have not been uploaded yet.`, zh: `还有 ${missing.length} 个文件没有上传完。` },
      { missing },
    );
  }
  const scanned = request.allowSecrets
    ? new Set<string>()
    : await scanForSecrets(ctx, store, upload.bucketId, request.files, upload.pending);

  let artifact = upload.artifactId ? await loadManaged(ctx, upload.artifactId, principal) : null;
  // Membership may have changed since the upload started.
  if (!artifact && request.teamId && !(await canPublishTo(ctx, request.teamId, principal))) {
    throw teamNotFound('');
  }

  const distinct = new Map(request.files.map((file) => [file.sha256, file.size]));
  const space: Space = artifact
    ? spaceOfArtifact(artifact)
    : request.teamId
      ? { kind: 'team', id: request.teamId }
      : { kind: 'user', id: principal.user.id };
  const limit = await spaceLimit(ctx, space);
  // A new artifact named like a recent one in its space, and tags that look like typos of tags in use there.
  const warnings: PublishWarning[] = await publishHints(
    ctx,
    artifact ?? { teamId: request.teamId ?? null, ownerId: principal.user.id },
    {
      title: artifact ? null : defaultTitle(request.kind, request.files, request.title),
      tags: request.tags,
    },
  );
  const now = ctx.now();
  const uploadedBytes = Object.values(upload.pending).reduce((total, target) => total + target.size, 0);
  const run = ctx.db.transaction(async (tx) => {
    // Claim the session first: exactly one request completes it, and the result is stored in the same transaction. An
    // expired session cannot be claimed: the hourly job may already be deleting its objects.
    const claimed = await tx
      .update(uploads)
      .set({ status: 'done' })
      .where(and(eq(uploads.id, upload.id), eq(uploads.status, 'open'), gt(uploads.expiresAt, ctx.now())))
      .returning({ id: uploads.id });
    if (claimed.length === 0) throw new AlreadyCompleted();
    // One completion per space at a time, so parallel completions cannot both pass the quota check.
    await lockSpace(tx, space);
    // Bytes this version adds to the artifact: content not in any earlier version of it. Counted with the artifact's
    // row locked, so a cleanup removing versions at the same time cannot make the count drift.
    let known = new Set<string>();
    if (artifact) {
      await tx.select({ id: artifacts.id }).from(artifacts).where(eq(artifacts.id, artifact.id)).for('update');
      const rows = await tx
        .selectDistinct({ sha256: versionFiles.sha256 })
        .from(versionFiles)
        .where(
          and(
            eq(versionFiles.artifactId, artifact.id),
            // Content counts once per bucket: a copy in another bucket is stored (and charged) again.
            eq(versionFiles.bucketId, upload.bucketId),
            inArray(versionFiles.sha256, [...distinct.keys()]),
          ),
        );
      known = new Set(rows.map((row) => row.sha256));
    }
    const addedBytes = [...distinct].filter(([sha]) => !known.has(sha)).reduce((total, [, size]) => total + size, 0);
    const usage = await spaceUsage(tx, space, now, upload.id);
    if (usage + addedBytes > limit) throw quotaError(limit, space);
    if (usage + addedBytes >= limit * 0.8) {
      warnings.push({
        code: 'STORAGE_ALMOST_FULL',
        message: `${space.kind === 'team' ? "The team's storage" : 'Storage'} is ${Math.round(((usage + addedBytes) / limit) * 100)}% full. Permanently delete artifacts you no longer need.`,
      });
    }
    if (scanned.size > 0) {
      await tx
        .update(blobs)
        .set({ scanned: true })
        .where(and(eq(blobs.bucketId, upload.bucketId), inArray(blobs.sha256, [...scanned])));
    }
    const pendingRows = Object.entries(upload.pending).map(([sha256, target]) => ({
      bucketId: upload.bucketId,
      sha256,
      size: target.size,
      storageKey: target.key,
      scanned: scanned.has(sha256),
    }));
    if (pendingRows.length > 0) await tx.insert(blobs).values(pendingRows).onConflictDoNothing();
    // Every blob of the version must still exist; the shared lock keeps reclaiming away from them until commit.
    const needed = [...distinct.keys()];
    const present = await tx
      .select({ sha256: blobs.sha256 })
      .from(blobs)
      .where(and(eq(blobs.bucketId, upload.bucketId), inArray(blobs.sha256, needed)))
      .for('share');
    if (present.length !== needed.length) {
      throw new AppError(409, 'CONTENT_GONE', {
        en: 'Some content was removed from the server while this upload ran. Publish again.',
        zh: '上传期间服务器上的部分内容已被清理，请重新发布。',
      });
    }

    let version: number;
    let lineInfo: { lang: string; title: string | null } | null = null;
    if (!artifact) {
      const visibility = request.visibility ?? 'private';
      let created: ArtifactRow | undefined;
      for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
        [created] = await tx
          .insert(artifacts)
          .values({
            id: newArtifactId(),
            ownerId: principal.user.id,
            teamId: request.teamId ?? null,
            kind: request.kind,
            title: defaultTitle(request.kind, request.files, request.title),
            description: request.description ?? '',
            tags: request.tags ?? [],
            lang: request.lang ?? null,
            visibility,
            routing: request.routing ?? 'static',
            latestVersion: 1,
            versionSeq: 1,
            storageBytes: addedBytes,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning();
      }
      if (!created) throw new Error('Could not allocate an artifact ID.');
      artifact = created;
      version = 1;
      if (request.shares && request.shares.length > 0) {
        await tx
          .insert(artifactShares)
          .values(request.shares.map((email) => ({ artifactId: created!.id, email, createdBy: principal.user.id })));
      }
    } else if (request.line) {
      // A version in a language line: the main line and its title stay as they are.
      const access = await narrowAccess(ctx, artifact, request);
      if (access.removed.length > 0) {
        await tx
          .delete(artifactShares)
          .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, access.removed)));
      }
      const [current] = await tx
        .select()
        .from(artifactLanguages)
        .where(and(eq(artifactLanguages.artifactId, artifact.id), eq(artifactLanguages.lang, request.line)))
        .for('update');
      if (upload.baseVersion !== null && (current?.latestVersion ?? 0) !== upload.baseVersion) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          {
            en: 'Someone published a newer version in this language while this upload was running. Publish again, or add --force to replace it.',
            zh: '上传期间有人发布了这个语言更新的版本。请重新发布，或者加 --force 覆盖。',
          },
          { latestVersion: current?.latestVersion ?? null, lang: request.line },
        );
      }
      const [updated] = await tx
        .update(artifacts)
        .set({
          versionSeq: sql`${artifacts.versionSeq} + 1`,
          storageBytes: sql`${artifacts.storageBytes} + ${addedBytes}`,
          description: request.description ?? artifact.description,
          tags: request.tags ?? keepTags,
          routing: request.routing ?? artifact.routing,
          visibility: access.visibility,
          accessEpoch: access.narrowed ? sql`${artifacts.accessEpoch} + 1` : sql`${artifacts.accessEpoch}`,
          updatedAt: now,
        })
        .where(and(eq(artifacts.id, artifact.id), isNull(artifacts.deletedAt), isNull(artifacts.blockedAt)))
        .returning();
      if (!updated)
        throw new AppError(409, 'ARTIFACT_DELETED', { en: 'This artifact was deleted.', zh: '这个产物已经删除。' });
      artifact = updated;
      version = updated.versionSeq;
      const lineTitle =
        request.explicitTitle && request.title
          ? normalizeTitle(request.title, artifact.title)
          : (current?.title ?? null);
      await tx
        .insert(artifactLanguages)
        .values({
          artifactId: artifact.id,
          lang: request.line,
          latestVersion: version,
          title: lineTitle,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [artifactLanguages.artifactId, artifactLanguages.lang],
          set: { latestVersion: version, title: lineTitle, updatedAt: now },
        });
      lineInfo = { lang: request.line, title: lineTitle };
    } else {
      const access = await narrowAccess(ctx, artifact, request);
      if (access.removed.length > 0) {
        await tx
          .delete(artifactShares)
          .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, access.removed)));
      }
      const title =
        request.explicitTitle && request.title ? normalizeTitle(request.title, artifact.title) : artifact.title;
      const conditions = [eq(artifacts.id, artifact.id), isNull(artifacts.deletedAt), isNull(artifacts.blockedAt)];
      if (upload.baseVersion !== null) conditions.push(eq(artifacts.latestVersion, upload.baseVersion));
      const [updated] = await tx
        .update(artifacts)
        .set({
          latestVersion: sql`${artifacts.versionSeq} + 1`,
          versionSeq: sql`${artifacts.versionSeq} + 1`,
          storageBytes: sql`${artifacts.storageBytes} + ${addedBytes}`,
          title,
          description: request.description ?? artifact.description,
          tags: request.tags ?? keepTags,
          routing: request.routing ?? artifact.routing,
          visibility: access.visibility,
          accessEpoch: access.narrowed ? sql`${artifacts.accessEpoch} + 1` : sql`${artifacts.accessEpoch}`,
          updatedAt: now,
        })
        .where(and(...conditions))
        .returning();
      if (!updated) {
        const [current] = await tx
          .select({ latestVersion: artifacts.latestVersion })
          .from(artifacts)
          .where(eq(artifacts.id, artifact.id));
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          {
            en: 'Someone published a newer version while this upload was running. Publish again, or add --force to replace it.',
            zh: '上传期间有人发布了更新的版本。请重新发布，或者加 --force 覆盖。',
          },
          { latestVersion: current?.latestVersion },
        );
      }
      artifact = updated;
      version = updated.latestVersion;
    }

    await tx.insert(versions).values({
      artifactId: artifact.id,
      number: version,
      contentHash: computeContentHash(request.kind, request.files),
      fileCount: request.files.length,
      totalBytes: request.files.reduce((total, file) => total + file.size, 0),
      routing: artifact.routing,
      createdBy: principal.user.id,
      createdAt: now,
      secretsAllowed: request.allowSecrets,
      lang: request.line ?? null,
    });
    await insertVersionFiles(tx, artifact.id, version, request.files, upload.bucketId);
    const shares = await tx
      .select({ email: artifactShares.email })
      .from(artifactShares)
      .where(eq(artifactShares.artifactId, artifact.id))
      .orderBy(artifactShares.email);
    const published = resultOf(
      ctx,
      artifact,
      version,
      shares.map((row) => row.email),
      { unchanged: false, uploaded: { files: Object.keys(upload.pending).length, bytes: uploadedBytes }, warnings },
      lineInfo,
    );
    await tx
      .update(uploads)
      .set({ result: published as unknown as Record<string, unknown> })
      .where(eq(uploads.id, upload.id));
    return published;
  });

  try {
    const published = await run;
    await removeRedundantCopies(ctx, store, upload.bucketId, upload.pending);
    // A new artifact published with shares: tell those people.
    if (!upload.artifactId && request.shares?.length) {
      const created = await loadArtifact(ctx, published.artifactId);
      if (created)
        await notify(ctx, { kind: 'share.added', actor: principal.user, artifact: created, emails: request.shares });
    }
    return published;
  } catch (error) {
    if (!(error instanceof AlreadyCompleted)) throw error;
    const [done] = await ctx.db.select().from(uploads).where(eq(uploads.id, upload.id)).limit(1);
    if (done?.result) return done.result as unknown as PublishResult;
    if (!done || (done.status === 'open' && done.expiresAt < ctx.now())) throw uploadNotFound();
    throw new AppError(409, 'UPLOAD_IN_PROGRESS', {
      en: 'This upload is being completed by another request. Try again in a moment.',
      zh: '这个上传正在被另一个请求完成，请稍后重试。',
    });
  }
}

type Tx = Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];

/** `bucketId`: where the bytes are (a file may name its own, when a rollback copies files from another bucket). */
export async function insertVersionFiles(
  tx: Tx | AppContext['db'],
  artifactId: string,
  version: number,
  files: (ManifestFile & { bucketId?: string })[],
  bucketId = '',
) {
  const rows = files.map((file) => ({
    artifactId,
    version,
    path: file.path,
    size: file.size,
    sha256: file.sha256,
    contentType: contentTypeFor(file.path),
    bucketId: file.bucketId ?? bucketId,
  }));
  for (let i = 0; i < rows.length; i += 500) await tx.insert(versionFiles).values(rows.slice(i, i + 500));
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
