const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  tar: 'application/x-tar',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
};

export type PreviewKind = 'pdf' | 'image' | 'audio' | 'video' | 'text' | 'code' | 'json' | 'markdown' | 'table' | 'zip';

/** File extensions mapped to highlight.js language names. */
export const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  sql: 'sql',
  css: 'css',
  scss: 'scss',
  less: 'less',
  vue: 'xml',
  svelte: 'xml',
  xml: 'xml',
  html: 'xml',
  htm: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  diff: 'diff',
  patch: 'diff',
  proto: 'protobuf',
  graphql: 'graphql',
  gql: 'graphql',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  scala: 'scala',
  pl: 'perl',
};

const CODE_FILE_NAMES: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
};

const PREVIEW: Readonly<Record<string, PreviewKind>> = {
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  svg: 'image',
  bmp: 'image',
  ico: 'image',
  mp3: 'audio',
  m4a: 'audio',
  aac: 'audio',
  wav: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  flac: 'audio',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  mov: 'video',
  ogv: 'video',
  txt: 'text',
  log: 'text',
  text: 'text',
  out: 'text',
  properties: 'text',
  cfg: 'text',
  md: 'markdown',
  markdown: 'markdown',
  csv: 'table',
  tsv: 'table',
  json: 'json',
  zip: 'zip',
};

/** Extensions that are known not to be text, so previews do not try to read them. */
const BINARY_EXTENSIONS = new Set([
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'dat',
  'o',
  'a',
  'lib',
  'class',
  'jar',
  'war',
  'apk',
  'aab',
  'ipa',
  'dmg',
  'pkg',
  'msi',
  'deb',
  'rpm',
  'iso',
  'img',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'zst',
  'tar',
  '7z',
  'rar',
  'br',
  'lz4',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'key',
  'numbers',
  'pages',
  'odt',
  'ods',
  'odp',
  'rtf',
  'epub',
  'psd',
  'ai',
  'sketch',
  'fig',
  'xd',
  'heic',
  'heif',
  'tif',
  'tiff',
  'raw',
  'cr2',
  'nef',
  'icns',
  'mkv',
  'avi',
  'wmv',
  'flv',
  '3gp',
  'wma',
  'mid',
  'midi',
  'aiff',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'wasm',
  'pyc',
  'node',
  'sqlite',
  'db',
  'parquet',
  'avro',
  'orc',
  'npy',
  'npz',
  'pt',
  'pth',
  'onnx',
  'pb',
  'h5',
  'pem',
  'p12',
  'pfx',
  'der',
  'crt',
  'cer',
  'keystore',
  'jks',
]);

/**
 * Content types a browser never runs as a document with script, so they can be served from the storage origin that
 * all artifacts share (presigned URL) instead of the artifact's own origin.
 */
const STORAGE_SAFE_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'application/zip',
  'application/gzip',
  'application/x-tar',
  'application/octet-stream',
  'application/wasm',
]);

function own<V>(table: Readonly<Record<string, V>>, key: string): V | null {
  return Object.hasOwn(table, key) ? (table[key] as V) : null;
}

function baseName(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1);
}

export function extensionOf(filePath: string): string | null {
  const base = baseName(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : null;
}

export function contentTypeFor(filePath: string): string {
  const ext = extensionOf(filePath);
  return (ext !== null && own(TYPES, ext)) || 'application/octet-stream';
}

export function isHtmlPath(filePath: string): boolean {
  return contentTypeFor(filePath).startsWith('text/html');
}

export function codeLanguage(filePath: string): string | null {
  const ext = extensionOf(filePath);
  if (ext !== null) {
    const language = own(CODE_LANGUAGES, ext);
    if (language) return language;
    if (own(PREVIEW, ext)) return null;
  }
  return own(CODE_FILE_NAMES, baseName(filePath).toLowerCase().split('.')[0] ?? '');
}

/** How the viewer page previews a single-file artifact, or null when it only offers a download. */
export function previewKind(filePath: string): PreviewKind | null {
  const ext = extensionOf(filePath);
  if (ext === 'html' || ext === 'htm') return 'code';
  return (ext !== null && own(PREVIEW, ext)) || (codeLanguage(filePath) ? 'code' : null);
}

export function isTextPreview(kind: PreviewKind | null): boolean {
  return kind === 'text' || kind === 'code' || kind === 'json' || kind === 'markdown' || kind === 'table';
}

/** Unknown files (no extension, or one we do not recognize) may still be text; the viewer sniffs them. */
export function maybeText(filePath: string): boolean {
  if (previewKind(filePath) !== null) return false;
  const ext = extensionOf(filePath);
  return ext === null || (!BINARY_EXTENSIONS.has(ext) && !own(TYPES, ext));
}

/** Whether a file may be served by redirecting to the shared storage origin. Media types without script only. */
export function isStorageSafe(contentType: string): boolean {
  const base = contentType.split(';')[0]!.trim().toLowerCase();
  return (
    STORAGE_SAFE_TYPES.has(base) || base.startsWith('audio/') || base.startsWith('video/') || base.startsWith('font/')
  );
}
