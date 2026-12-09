import type { ArtifactKind, RoutingMode } from './manifest';

/** How the gateway should answer a request path for one artifact version. */
export type Resolution =
  | { type: 'file'; path: string; status: 200 | 404 }
  | { type: 'redirect'; location: string }
  | { type: 'not-found' }
  | { type: 'bad-request' };

export interface ResolveInput {
  kind: ArtifactKind;
  routing: RoutingMode;
  /** URL pathname as received, still percent-encoded, starting with `/`. */
  pathname: string;
  /** Whether the version contains a file at this manifest path. */
  has: (path: string) => boolean;
  /** For single-file artifacts: the one file's path. */
  fileName?: string;
  /** A top-level or frame navigation (Sec-Fetch-Mode: navigate, or an HTML request without an extension). */
  isNavigation: boolean;
}

const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * Decodes a request path into a manifest path. A trailing slash is kept as a trailing `/`. Returns null for paths that
 * could escape the manifest or are malformed.
 */
export function decodeRequestPath(pathname: string): string | null {
  if (!pathname.startsWith('/')) return null;
  const raw = pathname.slice(1);
  if (raw === '') return '';
  const parts = raw.split('/');
  const decoded: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    let segment: string;
    try {
      segment = decodeURIComponent(parts[index]!);
    } catch {
      return null;
    }
    const last = index === parts.length - 1;
    if (segment === '' && !last) return null;
    if (
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\') ||
      CONTROL_RE.test(segment)
    ) {
      return null;
    }
    decoded.push(segment);
  }
  return decoded.join('/');
}

export function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** Paths without a file extension in their last segment look like routes rather than assets. */
export function looksLikeRoute(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1);
  return !last.includes('.');
}

export function resolvePath(input: ResolveInput): Resolution {
  const rest = decodeRequestPath(input.pathname);
  if (rest === null) return { type: 'bad-request' };

  if (input.kind === 'file') {
    const name = input.fileName ?? '';
    if (rest === '') return { type: 'redirect', location: `/${encodePath(name)}` };
    return rest === name && input.has(name) ? { type: 'file', path: name, status: 200 } : { type: 'not-found' };
  }

  const lookup = rest === '' ? 'index.html' : rest.endsWith('/') ? `${rest}index.html` : rest;
  if (input.has(lookup)) return { type: 'file', path: lookup, status: 200 };
  if (rest !== '' && !rest.endsWith('/') && input.has(`${rest}/index.html`)) {
    return { type: 'redirect', location: `/${encodePath(rest)}/` };
  }
  if (input.routing === 'spa' && input.isNavigation && input.has('index.html')) {
    return { type: 'file', path: 'index.html', status: 200 };
  }
  if (input.has('404.html')) return { type: 'file', path: '404.html', status: 404 };
  return { type: 'not-found' };
}

const SAFE_BASE = 'http://same-origin.invalid';

/**
 * Returns `value` as a path on the current origin (pathname and query), or `/` when it is not one. Browsers strip
 * tabs and newlines and treat backslashes as slashes, so `/\t/evil.example` would otherwise leave the origin.
 */
export function sameOriginPath(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.length > 2048) return '/';
  if (/[\u0000- \u007f\\]/.test(value)) return '/';
  try {
    const url = new URL(value, SAFE_BASE);
    if (url.origin !== SAFE_BASE) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}
