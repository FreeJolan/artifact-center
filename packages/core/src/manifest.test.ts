import { describe, expect, it } from 'vitest';
import { AppError, localeFromAcceptLanguage } from './errors';
import {
  computeContentHash,
  DEFAULT_LIMITS,
  forbiddenReason,
  type ManifestFile,
  MiB,
  normalizeManifest,
  normalizeTitle,
  validatePath,
} from './manifest';

const sha = (char: string) => char.repeat(64);
const file = (path: string, size = 10, hash = sha('a')): ManifestFile => ({ path, size, sha256: hash });

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? error.code : 'not-app-error';
  }
  return undefined;
}

describe('validatePath', () => {
  it('accepts normal relative paths', () => {
    for (const path of ['index.html', 'assets/app.js', 'a b/文件.txt', '.well-known/x'])
      expect(validatePath(path)).toBe(path);
  });

  it('rejects paths that could escape or are malformed', () => {
    for (const path of ['', '/abs', 'dir/', 'a//b', './a', 'a/../b', '..', 'a\\b', 'a\u0000b', 'x'.repeat(513), 3]) {
      expect(codeOf(() => validatePath(path))).toBe('INVALID_PATH');
    }
  });
});

describe('forbiddenReason', () => {
  it('blocks the reserved platform prefix at the root only', () => {
    expect(forbiddenReason('_artc/e1.js')).not.toBeNull();
    expect(forbiddenReason('_artc/x', { allowSecrets: true })).not.toBeNull();
    expect(forbiddenReason('docs/_artc/x')).toBeNull();
  });

  it('blocks build leftovers even with allowSecrets', () => {
    for (const path of ['.git/config', 'a/node_modules/x.js', '.DS_Store', 'app.js.map']) {
      expect(forbiddenReason(path, { allowSecrets: true })).not.toBeNull();
    }
  });

  it('blocks credential files unless allowSecrets is set', () => {
    for (const path of ['.env', '.env.local', 'certs/server.key', 'id_ed25519', 'id_rsa.pub', 'a.p12']) {
      expect(forbiddenReason(path)).not.toBeNull();
      expect(forbiddenReason(path, { allowSecrets: true })).toBeNull();
    }
  });

  it('returns messages in both languages', () => {
    const reason = forbiddenReason('.env');
    expect(reason?.en).toMatch(/\.env/);
    expect(reason?.zh).toMatch(/\.env/);
  });
});

describe('normalizeManifest', () => {
  it('sorts files and lowercases hashes', () => {
    const files = normalizeManifest('site', [file('b.js', 1, 'B'.repeat(64)), file('index.html')]);
    expect(files.map((f) => f.path)).toEqual(['b.js', 'index.html']);
    expect(files[0]!.sha256).toBe('b'.repeat(64));
  });

  it('requires index.html for sites and exactly one top-level file for file artifacts', () => {
    expect(codeOf(() => normalizeManifest('site', [file('a.html')]))).toBe('INDEX_NOT_FOUND');
    expect(codeOf(() => normalizeManifest('file', [file('a.pdf'), file('b.pdf')]))).toBe('INVALID_MANIFEST');
    expect(codeOf(() => normalizeManifest('file', [file('dir/a.pdf')]))).toBe('INVALID_MANIFEST');
    expect(normalizeManifest('file', [file('report.pdf')])).toHaveLength(1);
  });

  it('rejects duplicates, bad sizes, bad hashes and empty input', () => {
    expect(codeOf(() => normalizeManifest('site', []))).toBe('INVALID_MANIFEST');
    expect(codeOf(() => normalizeManifest('site', 'x'))).toBe('INVALID_MANIFEST');
    expect(codeOf(() => normalizeManifest('site', [file('index.html'), file('index.html')]))).toBe('DUPLICATE_PATH');
    expect(codeOf(() => normalizeManifest('site', [file('index.html', -1)]))).toBe('INVALID_SIZE');
    expect(codeOf(() => normalizeManifest('site', [file('index.html', 1.5)]))).toBe('INVALID_SIZE');
    expect(codeOf(() => normalizeManifest('site', [file('index.html', 1, 'zz')]))).toBe('INVALID_HASH');
    expect(codeOf(() => normalizeManifest('site', [file('index.html'), file('.env')]))).toBe('FORBIDDEN_FILE');
  });

  it('enforces the limits', () => {
    const limits = { maxFiles: 2, maxFileBytes: 5 * MiB, maxTotalBytes: 8 * MiB };
    expect(codeOf(() => normalizeManifest('site', [file('index.html'), file('a'), file('b')], { limits }))).toBe(
      'TOO_MANY_FILES',
    );
    expect(codeOf(() => normalizeManifest('site', [file('index.html', 6 * MiB)], { limits }))).toBe('FILE_TOO_LARGE');
    expect(codeOf(() => normalizeManifest('site', [file('index.html', 5 * MiB), file('a', 4 * MiB)], { limits }))).toBe(
      'ARTIFACT_TOO_LARGE',
    );
    expect(DEFAULT_LIMITS.maxFiles).toBe(2000);
  });
});

describe('computeContentHash', () => {
  it('does not depend on input order and changes with kind, path or content', () => {
    const a = [file('index.html'), file('x.js', 1, sha('b'))];
    const b = [file('x.js', 1, sha('b')), file('index.html')];
    expect(computeContentHash('site', a)).toBe(computeContentHash('site', b));
    expect(computeContentHash('site', a)).not.toBe(computeContentHash('file', a));
    expect(computeContentHash('site', a)).not.toBe(
      computeContentHash('site', [file('index.html'), file('y.js', 1, sha('b'))]),
    );
    expect(computeContentHash('site', a)).not.toBe(
      computeContentHash('site', [file('index.html'), file('x.js', 1, sha('c'))]),
    );
  });
});

describe('normalizeTitle', () => {
  it('cleans whitespace and control characters, falls back and truncates', () => {
    expect(normalizeTitle('  Weekly\n\treport\u0000 ', 'x')).toBe('Weekly report');
    expect(normalizeTitle('   ', 'Untitled')).toBe('Untitled');
    expect(normalizeTitle(undefined, 'Untitled')).toBe('Untitled');
    const long = normalizeTitle('x'.repeat(300), '');
    expect(long).toHaveLength(120);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('localeFromAcceptLanguage', () => {
  it('defaults to English and maps any Chinese variant to zh', () => {
    expect(localeFromAcceptLanguage(undefined)).toBe('en');
    expect(localeFromAcceptLanguage('fr-FR,fr;q=0.9')).toBe('en');
    expect(localeFromAcceptLanguage('zh-CN,zh;q=0.9,en;q=0.8')).toBe('zh');
    expect(localeFromAcceptLanguage('en-US,zh-TW;q=0.5')).toBe('en');
    expect(localeFromAcceptLanguage('de;q=0.9,zh-Hans;q=0.95')).toBe('zh');
    expect(localeFromAcceptLanguage('zh;q=0')).toBe('en');
  });
});
