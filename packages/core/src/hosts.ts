import { ARTIFACT_ID_PATTERN } from './ids';

/** What a content hostname points at. `version` is null for the latest version. */
export interface ContentHost {
  artifactId: string;
  version: number | null;
}

const LABEL_RE = new RegExp(`^(${ARTIFACT_ID_PATTERN})(?:-v([1-9][0-9]{0,8}))?$`);

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

/**
 * Parses a request Host header against the content domain (which may include a port in local development).
 * Returns `'apex'` for the bare content domain, the artifact and version for `<id>.<domain>` or `<id>-v<n>.<domain>`,
 * and null for anything else, including deeper subdomains.
 */
export function parseContentHost(host: string | null | undefined, filesDomain: string): ContentHost | 'apex' | null {
  if (!host) return null;
  const normalized = normalizeHost(host);
  const domain = normalizeHost(filesDomain);
  if (normalized === domain) return 'apex';
  const suffix = `.${domain}`;
  if (!normalized.endsWith(suffix)) return null;
  const label = normalized.slice(0, -suffix.length);
  const match = LABEL_RE.exec(label);
  if (!match) return null;
  return { artifactId: match[1]!, version: match[2] ? Number(match[2]) : null };
}

/** True when the Host header is exactly the platform host (scheme and path ignored). */
export function isHost(host: string | null | undefined, expected: string): boolean {
  return Boolean(host) && normalizeHost(host!) === normalizeHost(expected);
}

export function contentLabel(artifactId: string, version: number | null): string {
  return version === null ? artifactId : `${artifactId}-v${version}`;
}

/** The origin of an artifact on the content domain, e.g. `https://k3x9abcd1234.example-content.com`. */
export function contentOrigin(
  scheme: 'http' | 'https',
  filesDomain: string,
  artifactId: string,
  version: number | null,
): string {
  return `${scheme}://${contentLabel(artifactId, version)}.${filesDomain}`;
}
