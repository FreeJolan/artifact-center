import { createHash } from 'node:crypto';
import {
  AppError,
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
  normalizeManifest,
  normalizeTitle,
  type RoutingMode,
  UPLOAD_ID_RE,
} from '@artifact-center/core';
import {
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
import { blobKey, IntegrityError } from '@artifact-center/storage';
import { and, eq, inArray, sql, sum } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import { requirePublisher } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, artifactLinks, describeAccess, listShares, loadOwned } from './access';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const PRESIGN_SECONDS = 15 * 60;
const SCAN_FILE_LIMIT = 1 * MiB;
const SCAN_TOTAL_LIMIT = 16 * MiB;
const MAX_SHARES = 50;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PublishWarning {
  code: string;
  message: string;
}

export interface PublishResult {
  ok: true;
  artifactId: string;
  version: number;
  title: string;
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

export function parseUploadRequest(
  ctx: AppContext,
  body: Record<string, unknown>,
): UploadRequest & { artifactId: string | null; force: boolean } {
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
  return {
    kind: body.kind,
    files,
    title: typeof body.title === 'string' ? body.title : null,
    explicitTitle: body.explicitTitle === true,
    visibility: (body.visibility as Visibility | undefined) ?? null,
    shares: parseShares(body.shares),
    routing: (body.routing as RoutingMode | undefined) ?? 'static',
    allowSecrets,
    artifactId,
    force: body.force === true,
  };
}

async function userUsage(ctx: AppContext, userId: string): Promise<number> {
  const [row] = await ctx.db
    .select({ total: sum(artifacts.storageBytes) })
    .from(artifacts)
    .where(eq(artifacts.ownerId, userId));
  return Number(row?.total ?? 0);
}

function quotaError(limit: number): AppError {
  const mib = Math.floor(limit / MiB);
  return new AppError(
    413,
    'QUOTA_EXCEEDED',
    {
      en: `Your storage is full (${mib} MiB). Permanently delete artifacts you no longer need, then publish again.`,
      zh: `你的存储空间已满（${mib} MiB）。请彻底删除不再需要的产物后再发布。`,
    },
    { limit },
  );
}

async function existingShas(ctx: AppContext, shas: string[]): Promise<Set<string>> {
  if (shas.length === 0) return new Set();
  const rows = await ctx.db.select({ sha256: blobs.sha256 }).from(blobs).where(inArray(blobs.sha256, shas));
  return new Set(rows.map((row) => row.sha256));
}

async function latestContentHash(ctx: AppContext, artifact: ArtifactRow): Promise<string | null> {
  const [row] = await ctx.db
    .select({ contentHash: versions.contentHash })
    .from(versions)
    .where(and(eq(versions.artifactId, artifact.id), eq(versions.number, artifact.latestVersion)))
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
): PublishResult {
  return {
    ok: true,
    artifactId: artifact.id,
    version,
    title: artifact.title,
    kind: artifact.kind,
    ...artifactLinks(ctx, artifact.id, version),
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
): Promise<PublishResult> {
  return resultOf(ctx, artifact, version, await listShares(ctx, artifact.id), extras);
}

class AlreadyCompleted extends Error {}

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

  if (request.artifactId) {
    artifact = await loadOwned(ctx, request.artifactId, principal.user.id);
    if (artifact.kind !== request.kind) {
      throw bad(
        'KIND_MISMATCH',
        `This artifact is a ${artifact.kind}; publish a ${artifact.kind} to update it.`,
        `这个产物是${artifact.kind === 'site' ? '站点' : '单个文件'}，更新时也要发布同一种。`,
      );
    }
    // Validate access changes up front so nothing is uploaded for a request that will fail.
    const access = await narrowAccess(ctx, artifact, request);
    if ((await latestContentHash(ctx, artifact)) === contentHash) {
      artifact = await applyMetadata(ctx, artifact, request, access);
      return buildResult(ctx, artifact, artifact.latestVersion, {
        unchanged: true,
        uploaded: { files: 0, bytes: 0 },
        warnings: [],
      });
    }
  }

  const distinct = new Map<string, number>();
  for (const file of request.files) distinct.set(file.sha256, file.size);
  const have = await existingShas(ctx, [...distinct.keys()]);
  const missing = [...distinct].filter(([sha]) => !have.has(sha));

  const usage = await userUsage(ctx, principal.user.id);
  const incoming = missing.reduce((total, [, size]) => total + size, 0);
  if (usage + incoming > ctx.config.userStorageLimitBytes) throw quotaError(ctx.config.userStorageLimitBytes);

  const uploadId = newUploadId();
  const pending: UploadPending = {};
  const plan: UploadPlanItem[] = [];
  for (const [sha256, size] of missing) {
    const key = blobKey(sha256, uploadId);
    pending[sha256] = { key, size };
    const direct = await ctx.store.presignPut(key, size, sha256, PRESIGN_SECONDS);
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

  const expiresAt = new Date(ctx.now().getTime() + UPLOAD_TTL_MS);
  const { artifactId: _artifactId, force: _force, ...stored } = request;
  await ctx.db.insert(uploads).values({
    id: uploadId,
    userId: principal.user.id,
    artifactId: artifact?.id ?? null,
    baseVersion: request.force ? null : (artifact?.latestVersion ?? null),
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
  request: Pick<UploadRequest, 'title' | 'explicitTitle' | 'routing'>,
  access: { visibility: Visibility; narrowed: boolean; removed: string[] },
): Promise<ArtifactRow> {
  const title = request.explicitTitle && request.title ? normalizeTitle(request.title, artifact.title) : artifact.title;
  if (access.removed.length > 0) {
    await ctx.db
      .delete(artifactShares)
      .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, access.removed)));
  }
  if (title === artifact.title && !access.narrowed) return artifact;
  const [updated] = await ctx.db
    .update(artifacts)
    .set({
      title,
      visibility: access.visibility,
      accessEpoch: access.narrowed ? sql`${artifacts.accessEpoch} + 1` : artifact.accessEpoch,
      updatedAt: ctx.now(),
    })
    .where(eq(artifacts.id, artifact.id))
    .returning();
  return updated ?? artifact;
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
  if (await ctx.store.head(target.key)) return;
  try {
    await ctx.store.writeVerified(target.key, body, target.size, sha256);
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

async function readText(ctx: AppContext, key: string): Promise<string> {
  const object = await ctx.store.get(key);
  if (!object) return '';
  return Buffer.from(await new Response(object.body).arrayBuffer()).toString('utf8');
}

async function scanForSecrets(ctx: AppContext, files: ManifestFile[], pending: UploadPending): Promise<void> {
  let budget = SCAN_TOTAL_LIMIT;
  const scanned = new Set<string>();
  for (const file of files) {
    const target = pending[file.sha256];
    if (!target || scanned.has(file.sha256) || !isTextLike(file.path) || file.size > SCAN_FILE_LIMIT) continue;
    if (file.size > budget) break;
    budget -= file.size;
    scanned.add(file.sha256);
    const found = detectSecret(await readText(ctx, target.key));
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
}

function base64Sha(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64');
}

export async function completeUpload(ctx: AppContext, principal: Principal, uploadId: string): Promise<PublishResult> {
  const upload = await loadUpload(ctx, principal, uploadId);
  if (upload.status === 'done' && upload.result) return upload.result as unknown as PublishResult;
  if (upload.expiresAt < ctx.now()) throw uploadNotFound();
  requirePublisher(principal);
  const request = upload.request;

  // Every blob must be in storage and match its hash.
  const missing: string[] = [];
  for (const [sha256, target] of Object.entries(upload.pending)) {
    const head = await ctx.store.head(target.key);
    if (!head || head.size !== target.size || (head.checksumSha256 && head.checksumSha256 !== base64Sha(sha256))) {
      missing.push(sha256);
    }
  }
  if (missing.length > 0) {
    throw new AppError(
      409,
      'UPLOAD_INCOMPLETE',
      { en: `${missing.length} file(s) have not been uploaded yet.`, zh: `还有 ${missing.length} 个文件没有上传完。` },
      { missing },
    );
  }
  if (!request.allowSecrets) await scanForSecrets(ctx, request.files, upload.pending);

  let artifact = upload.artifactId ? await loadOwned(ctx, upload.artifactId, principal.user.id) : null;

  // Bytes this version adds to the artifact: content not in any earlier version of it.
  const distinct = new Map(request.files.map((file) => [file.sha256, file.size]));
  let known = new Set<string>();
  if (artifact) {
    const rows = await ctx.db
      .selectDistinct({ sha256: versionFiles.sha256 })
      .from(versionFiles)
      .where(and(eq(versionFiles.artifactId, artifact.id), inArray(versionFiles.sha256, [...distinct.keys()])));
    known = new Set(rows.map((row) => row.sha256));
  }
  const addedBytes = [...distinct].filter(([sha]) => !known.has(sha)).reduce((total, [, size]) => total + size, 0);
  const usage = await userUsage(ctx, principal.user.id);
  const limit = ctx.config.userStorageLimitBytes;
  if (usage + addedBytes > limit) throw quotaError(limit);
  const warnings: PublishWarning[] = [];
  if (usage + addedBytes >= limit * 0.8) {
    warnings.push({
      code: 'STORAGE_ALMOST_FULL',
      message: `Storage is ${Math.round(((usage + addedBytes) / limit) * 100)}% full. Permanently delete artifacts you no longer need.`,
    });
  }

  const now = ctx.now();
  const uploadedBytes = Object.values(upload.pending).reduce((total, target) => total + target.size, 0);
  const run = ctx.db.transaction(async (tx) => {
    // Claim the session first: exactly one request completes it, and the result is stored in the same transaction.
    const claimed = await tx
      .update(uploads)
      .set({ status: 'done' })
      .where(and(eq(uploads.id, upload.id), eq(uploads.status, 'open')))
      .returning({ id: uploads.id });
    if (claimed.length === 0) throw new AlreadyCompleted();
    const pendingRows = Object.entries(upload.pending).map(([sha256, target]) => ({
      sha256,
      size: target.size,
      storageKey: target.key,
      scanned: !request.allowSecrets,
    }));
    if (pendingRows.length > 0) await tx.insert(blobs).values(pendingRows).onConflictDoNothing();

    let version: number;
    if (!artifact) {
      const visibility = request.visibility ?? 'private';
      let created: ArtifactRow | undefined;
      for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
        [created] = await tx
          .insert(artifacts)
          .values({
            id: newArtifactId(),
            ownerId: principal.user.id,
            kind: request.kind,
            title: defaultTitle(request.kind, request.files, request.title),
            visibility,
            routing: request.routing,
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
    } else {
      const access = await narrowAccess(ctx, artifact, request);
      if (access.removed.length > 0) {
        await tx
          .delete(artifactShares)
          .where(and(eq(artifactShares.artifactId, artifact.id), inArray(artifactShares.email, access.removed)));
      }
      const title =
        request.explicitTitle && request.title ? normalizeTitle(request.title, artifact.title) : artifact.title;
      const conditions = [eq(artifacts.id, artifact.id)];
      if (upload.baseVersion !== null) conditions.push(eq(artifacts.latestVersion, upload.baseVersion));
      const [updated] = await tx
        .update(artifacts)
        .set({
          latestVersion: sql`${artifacts.versionSeq} + 1`,
          versionSeq: sql`${artifacts.versionSeq} + 1`,
          storageBytes: sql`${artifacts.storageBytes} + ${addedBytes}`,
          title,
          routing: request.routing,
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
      routing: request.routing,
      createdBy: principal.user.id,
      createdAt: now,
      secretsAllowed: request.allowSecrets,
    });
    await insertVersionFiles(tx, artifact.id, version, request.files);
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
    );
    await tx
      .update(uploads)
      .set({ result: published as unknown as Record<string, unknown> })
      .where(eq(uploads.id, upload.id));
    return published;
  });

  try {
    return await run;
  } catch (error) {
    if (!(error instanceof AlreadyCompleted)) throw error;
    const [done] = await ctx.db.select().from(uploads).where(eq(uploads.id, upload.id)).limit(1);
    if (done?.result) return done.result as unknown as PublishResult;
    throw new AppError(409, 'UPLOAD_IN_PROGRESS', {
      en: 'This upload is being completed by another request. Try again in a moment.',
      zh: '这个上传正在被另一个请求完成，请稍后重试。',
    });
  }
}

type Tx = Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];

export async function insertVersionFiles(
  tx: Tx | AppContext['db'],
  artifactId: string,
  version: number,
  files: ManifestFile[],
) {
  const rows = files.map((file) => ({
    artifactId,
    version,
    path: file.path,
    size: file.size,
    sha256: file.sha256,
    contentType: contentTypeFor(file.path),
  }));
  for (let i = 0; i < rows.length; i += 500) await tx.insert(versionFiles).values(rows.slice(i, i + 500));
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
