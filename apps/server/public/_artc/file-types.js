// The type an artifact shows in the lists, like a file manager: HTML for sites, otherwise the file's extension, colored
// by kind (`.ftype.t-<group>` in app.css). No DOM here, so the tests import it in Node.

const GROUPS = {
  html: ['html', 'htm', 'xhtml'],
  pdf: ['pdf'],
  doc: [
    'md',
    'markdown',
    'mdx',
    'txt',
    'log',
    'rst',
    'adoc',
    'doc',
    'docx',
    'odt',
    'rtf',
    'pages',
    'ppt',
    'pptx',
    'key',
    'odp',
    'epub',
  ],
  sheet: [
    'csv',
    'tsv',
    'xls',
    'xlsx',
    'numbers',
    'ods',
    'json',
    'jsonl',
    'ndjson',
    'yaml',
    'yml',
    'xml',
    'toml',
    'ini',
    'sql',
  ],
  image: [
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'svg',
    'bmp',
    'ico',
    'avif',
    'heic',
    'heif',
    'tif',
    'tiff',
    'psd',
    'fig',
    'sketch',
  ],
  media: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'],
  archive: [
    'zip',
    'tar',
    'gz',
    'tgz',
    'bz2',
    'xz',
    'zst',
    '7z',
    'rar',
    'jar',
    'war',
    'apk',
    'ipa',
    'dmg',
    'pkg',
    'deb',
    'rpm',
    'msi',
    'iso',
  ],
  code: [
    'js',
    'mjs',
    'cjs',
    'ts',
    'tsx',
    'jsx',
    'vue',
    'svelte',
    'css',
    'scss',
    'less',
    'py',
    'go',
    'rs',
    'java',
    'kt',
    'swift',
    'c',
    'h',
    'cc',
    'cpp',
    'hpp',
    'cs',
    'rb',
    'php',
    'sh',
    'bash',
    'zsh',
    'ps1',
    'lua',
    'dart',
    'scala',
    'r',
    'pl',
    'diff',
    'patch',
    'dockerfile',
    'makefile',
    'proto',
    'graphql',
  ],
};
const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([group, exts]) => exts.map((ext) => [ext, group])));
/** Common names for some extensions; the rest show the extension in capitals (at most 4 letters). */
const LABELS = {
  jpeg: 'JPG',
  markdown: 'MD',
  htm: 'HTML',
  xhtml: 'HTML',
  yml: 'YAML',
  tiff: 'TIF',
  numbers: 'NUM',
  makefile: 'MAKE',
  dockerfile: 'DOCK',
  graphql: 'GQL',
  ndjson: 'JSON',
  jsonl: 'JSON',
};

export function extensionOf(name) {
  const base = String(name ?? '').toLowerCase();
  if (base === 'dockerfile' || base === 'makefile') return base;
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1) : '';
}

/**
 * `{ label, group, name }`: the type written on the badge, its color group, and the file name (empty for sites). The
 * file name comes from the list (`fileName`) or the details (`file.path`); the title is the last resort.
 */
export function fileType(item) {
  if (item.kind !== 'file') return { label: 'HTML', group: 'html', name: '' };
  const path = item.fileName ?? item.file?.path ?? item.title ?? '';
  const name = path.slice(path.lastIndexOf('/') + 1);
  const ext = extensionOf(name);
  if (!ext) return { label: 'FILE', group: 'other', name };
  return { label: LABELS[ext] ?? ext.slice(0, 4).toUpperCase(), group: GROUP_OF.get(ext) ?? 'other', name };
}
