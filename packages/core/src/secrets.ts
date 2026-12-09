import type { Messages } from './errors';

/** Extensions scanned for credentials. Binary files are skipped. */
const TEXT_EXTENSIONS = new Set([
  'html',
  'htm',
  'js',
  'mjs',
  'cjs',
  'css',
  'json',
  'txt',
  'md',
  'markdown',
  'xml',
  'svg',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'jsx',
  'vue',
  'log',
  'ini',
  'conf',
  'cfg',
  'toml',
  'sh',
  'py',
  'properties',
  'env',
]);

/** High-confidence patterns only: a match blocks the upload, so false positives must be rare. */
const PATTERNS: ReadonlyArray<{ name: Messages; re: RegExp }> = [
  {
    name: { en: 'private key', zh: '私钥' },
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/,
  },
  { name: { en: 'AWS access key', zh: 'AWS Access Key' }, re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: { en: 'GitHub token', zh: 'GitHub Token' }, re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: { en: 'GitHub token', zh: 'GitHub Token' }, re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { name: { en: 'Slack token', zh: 'Slack Token' }, re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: { en: 'API key starting with sk-', zh: 'sk- 开头的 API Key' }, re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{40,}/ },
  { name: { en: 'JWT', zh: 'JWT' }, re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: { en: 'Artifact Center access token', zh: 'Artifact Center 访问令牌' }, re: /\bartc_[A-Za-z0-9_-]{32,}/ },
];

export function isTextLike(filePath: string): boolean {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 && TEXT_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

/** Returns the kind of credential found (never the credential itself), or null. */
export function detectSecret(text: string): Messages | null {
  for (const pattern of PATTERNS) if (pattern.re.test(text)) return pattern.name;
  return null;
}
