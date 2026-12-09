import { createHash } from 'node:crypto';
import { AppError, type Messages } from './errors';
import { SHA256_HEX_RE } from './ids';

export type ArtifactKind = 'site' | 'file';
export type RoutingMode = 'static' | 'spa';

export interface ManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export const MiB = 1024 * 1024;

export interface ManifestLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_LIMITS: ManifestLimits = {
  maxFiles: 2000,
  maxFileBytes: 200 * MiB,
  maxTotalBytes: 200 * MiB,
};

export const MAX_PATH_LENGTH = 512;
export const MAX_SEGMENT_LENGTH = 255;
export const MAX_TITLE_LENGTH = 120;

/**
 * Paths under this prefix are reserved for the platform on every content host (the gateway's auth endpoints and the
 * entry script). Uploads cannot use them.
 */
export const RESERVED_PREFIX = '_artc';

const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return value === 'site' || value === 'file';
}

export function isRoutingMode(value: unknown): value is RoutingMode {
  return value === 'static' || value === 'spa';
}

/**
 * Why a path may not be uploaded, or null when it may. `allowSecrets` (the CLI's `--allow-secrets`, used only when the
 * user explicitly asks) lifts the credential-related rules; build-tool leftovers stay blocked.
 */
export function forbiddenReason(filePath: string, options: { allowSecrets?: boolean } = {}): Messages | null {
  const segments = filePath.split('/');
  if (segments[0] === RESERVED_PREFIX) {
    return {
      en: `Paths under ${RESERVED_PREFIX}/ are reserved: ${filePath}`,
      zh: `${RESERVED_PREFIX}/ 下的路径是保留路径：${filePath}`,
    };
  }
  for (const segment of segments.slice(0, -1)) {
    if (segment === '.git' || segment === 'node_modules') {
      return { en: `${segment} directories are not uploaded`, zh: `不上传 ${segment} 目录` };
    }
  }
  const base = segments[segments.length - 1] ?? '';
  if (base === '.DS_Store') return { en: '.DS_Store files are not uploaded', zh: '不上传 .DS_Store 文件' };
  if (/\.map$/i.test(base)) return { en: `Source maps are not uploaded: ${base}`, zh: `不上传 Source Map：${base}` };
  if (options.allowSecrets) return null;
  if (/^\.env(?:\.|$)/i.test(base)) {
    return { en: `Environment files are not uploaded: ${base}`, zh: `不上传环境变量文件：${base}` };
  }
  if (/\.(?:pem|key|p12|pfx)$/i.test(base)) {
    return { en: `Looks like a private key or certificate: ${base}`, zh: `疑似私钥或证书文件：${base}` };
  }
  if (/^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i.test(base)) {
    return { en: `Looks like an SSH key: ${base}`, zh: `疑似 SSH 密钥文件：${base}` };
  }
  return null;
}

function invalidPath(value: unknown): AppError {
  const shown = String(value).slice(0, 80);
  return new AppError(400, 'INVALID_PATH', { en: `Invalid file path: ${shown}`, zh: `文件路径不合法：${shown}` });
}

/** Validates a manifest path: relative, `/`-separated, no empty, `.` or `..` segments, no backslashes or controls. */
export function validatePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) throw invalidPath(value);
  if (CONTROL_RE.test(value) || value.includes('\\') || value.startsWith('/') || value.endsWith('/')) {
    throw invalidPath(value);
  }
  for (const segment of value.split('/')) {
    if (!segment || segment === '.' || segment === '..' || segment.length > MAX_SEGMENT_LENGTH)
      throw invalidPath(value);
  }
  return value;
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates and normalizes a manifest. Returns the files sorted by path with lowercase hashes.
 * Throws an AppError describing the first problem.
 */
export function normalizeManifest(
  kind: ArtifactKind,
  input: unknown,
  options: { allowSecrets?: boolean; limits?: ManifestLimits } = {},
): ManifestFile[] {
  const limits = options.limits ?? DEFAULT_LIMITS;
  if (!Array.isArray(input) || input.length === 0) {
    throw new AppError(400, 'INVALID_MANIFEST', {
      en: 'files must be a non-empty array.',
      zh: 'files 必须是非空数组。',
    });
  }
  if (input.length > limits.maxFiles) {
    throw new AppError(400, 'TOO_MANY_FILES', {
      en: `Too many files: the limit is ${limits.maxFiles}.`,
      zh: `文件太多：上限是 ${limits.maxFiles} 个。`,
    });
  }
  const seen = new Set<string>();
  const files: ManifestFile[] = [];
  let total = 0;
  for (const item of input) {
    const entry = (item ?? {}) as Record<string, unknown>;
    const path = validatePath(entry.path);
    const reason = forbiddenReason(path, options);
    if (reason) throw new AppError(400, 'FORBIDDEN_FILE', reason, { path });
    if (seen.has(path)) {
      throw new AppError(400, 'DUPLICATE_PATH', { en: `Duplicate file path: ${path}`, zh: `文件路径重复：${path}` });
    }
    seen.add(path);
    const size = entry.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw new AppError(400, 'INVALID_SIZE', { en: `${path} has an invalid size.`, zh: `${path} 的大小不合法。` });
    }
    if (size > limits.maxFileBytes) {
      const mib = Math.floor(limits.maxFileBytes / MiB);
      throw new AppError(
        400,
        'FILE_TOO_LARGE',
        { en: `${path} is larger than ${mib} MiB.`, zh: `${path} 超过 ${mib} MiB。` },
        { path, size, limit: limits.maxFileBytes },
      );
    }
    const sha256 = typeof entry.sha256 === 'string' ? entry.sha256.toLowerCase() : '';
    if (!SHA256_HEX_RE.test(sha256)) {
      throw new AppError(400, 'INVALID_HASH', {
        en: `${path} has an invalid sha256.`,
        zh: `${path} 的 sha256 不合法。`,
      });
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      const mib = Math.floor(limits.maxTotalBytes / MiB);
      throw new AppError(
        400,
        'ARTIFACT_TOO_LARGE',
        { en: `The artifact is larger than ${mib} MiB in total.`, zh: `产物总大小超过 ${mib} MiB。` },
        { limit: limits.maxTotalBytes },
      );
    }
    files.push({ path, size, sha256 });
  }
  if (kind === 'site' && !seen.has('index.html')) {
    throw new AppError(400, 'INDEX_NOT_FOUND', {
      en: 'A site needs an index.html in its root directory.',
      zh: '站点的根目录缺少 index.html。',
    });
  }
  if (kind === 'file' && (files.length !== 1 || files[0]!.path.includes('/'))) {
    throw new AppError(400, 'INVALID_MANIFEST', {
      en: 'A file artifact contains exactly one file, not in a directory.',
      zh: '单文件产物只能包含一个文件，而且不能在子目录里。',
    });
  }
  return files.sort((a, b) => comparePaths(a.path, b.path));
}

/**
 * Identifies the content of a version: the kind plus every (path, sha256) pair in path order. Paths cannot contain
 * control characters, so the separators cannot be forged.
 */
export function computeContentHash(kind: ArtifactKind, files: readonly ManifestFile[]): string {
  const hash = createHash('sha256');
  hash.update(kind);
  const sorted = [...files].sort((a, b) => comparePaths(a.path, b.path));
  for (const file of sorted) hash.update(`\n${file.path}\u0000${file.sha256}`);
  return hash.digest('hex');
}

/** Collapses whitespace, removes control characters and truncates to {@link MAX_TITLE_LENGTH}. */
export function normalizeTitle(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const title = cleaned || fallback;
  return title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH - 1)}…` : title;
}

export function totalSize(files: readonly ManifestFile[]): number {
  return files.reduce((sum, file) => sum + file.size, 0);
}
