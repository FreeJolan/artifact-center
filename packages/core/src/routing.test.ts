import { describe, expect, it } from 'vitest';
import { contentOrigin, isHost, parseContentHost } from './hosts';
import { decodeRequestPath, type ResolveInput, resolvePath } from './resolve';

const D = 'example-content.com';
const ID = 'k3x9abcd1234';

describe('parseContentHost', () => {
  it('parses latest-version and versioned hosts', () => {
    expect(parseContentHost(`${ID}.${D}`, D)).toEqual({ artifactId: ID, version: null, lang: null });
    expect(parseContentHost(`${ID}-v12.${D}`, D)).toEqual({ artifactId: ID, version: 12, lang: null });
    expect(parseContentHost(`${ID.toUpperCase()}.${D.toUpperCase()}.`, D)).toEqual({
      artifactId: ID,
      version: null,
      lang: null,
    });
    expect(parseContentHost(D, D)).toBe('apex');
  });

  it('parses language hosts for the supported languages only', () => {
    expect(parseContentHost(`${ID}-zh.${D}`, D)).toEqual({ artifactId: ID, version: null, lang: 'zh' });
    expect(parseContentHost(`${ID}-ZH-Hant.${D}`, D)).toEqual({ artifactId: ID, version: null, lang: 'zh-hant' });
    expect(parseContentHost(`${ID}-xx.${D}`, D)).toBeNull();
    expect(parseContentHost(`${ID}-en-us.${D}`, D)).toBeNull();
    const origin = contentOrigin('https', D, ID, null, 'ja');
    expect(origin).toBe(`https://${ID}-ja.${D}`);
  });

  it('supports a port in local development', () => {
    expect(parseContentHost(`${ID}.localhost:8787`, 'localhost:8787')).toEqual({
      artifactId: ID,
      version: null,
      lang: null,
    });
    expect(parseContentHost(`${ID}.localhost:9999`, 'localhost:8787')).toBeNull();
  });

  it('rejects other hosts, deeper subdomains, bad IDs and bad versions', () => {
    for (const host of [
      'app.example.com',
      `${ID}.evil.com`,
      `x.${ID}.${D}`,
      `${ID}x.${D}`,
      `abcdefghijkl.${D}`,
      `${ID}-v0.${D}`,
      `${ID}-v01.${D}`,
      `${ID}-v.${D}`,
      `${ID}.${D}.evil.com`,
      `evil${D}`,
      '',
    ]) {
      expect(parseContentHost(host, D)).toBeNull();
    }
    expect(parseContentHost(undefined, D)).toBeNull();
  });

  it('builds origins that parse back', () => {
    const origin = contentOrigin('https', D, ID, 3);
    expect(origin).toBe(`https://${ID}-v3.${D}`);
    expect(parseContentHost(new URL(origin).host, D)).toEqual({ artifactId: ID, version: 3, lang: null });
    expect(isHost('APP.example.com', 'app.example.com')).toBe(true);
    expect(isHost(undefined, 'app.example.com')).toBe(false);
  });
});

describe('decodeRequestPath', () => {
  it('decodes and keeps trailing slashes', () => {
    expect(decodeRequestPath('/')).toBe('');
    expect(decodeRequestPath('/docs/')).toBe('docs/');
    expect(decodeRequestPath('/a%20b/%E6%96%87.txt')).toBe('a b/文.txt');
  });

  it('rejects traversal and malformed encodings', () => {
    for (const path of ['/..', '/a/../b', '/%2e%2e/x', '/a%2fb', '/a%5cb', '/a//b', '/%00', '/%E0%A4%A', 'no-slash']) {
      expect(decodeRequestPath(path)).toBeNull();
    }
  });
});

describe('resolvePath', () => {
  const site =
    (paths: string[], extra: Partial<ResolveInput> = {}) =>
    (pathname: string) =>
      resolvePath({
        kind: 'site',
        routing: 'static',
        pathname,
        has: (p) => paths.includes(p),
        isNavigation: true,
        ...extra,
      });

  it('serves index files and redirects directories to a trailing slash', () => {
    const r = site(['index.html', 'docs/index.html', 'docs/a.html', 'a b.css']);
    expect(r('/')).toEqual({ type: 'file', path: 'index.html', status: 200 });
    expect(r('/docs/')).toEqual({ type: 'file', path: 'docs/index.html', status: 200 });
    expect(r('/docs')).toEqual({ type: 'redirect', location: '/docs/' });
    expect(r('/docs/a.html')).toEqual({ type: 'file', path: 'docs/a.html', status: 200 });
    expect(r('/a%20b.css')).toEqual({ type: 'file', path: 'a b.css', status: 200 });
    expect(r('/../etc/passwd')).toEqual({ type: 'bad-request' });
  });

  it('uses 404.html when present', () => {
    expect(site(['index.html', '404.html'])('/missing')).toEqual({ type: 'file', path: '404.html', status: 404 });
    expect(site(['index.html'])('/missing')).toEqual({ type: 'not-found' });
  });

  it('falls back to index.html for SPA navigations only', () => {
    const spa = site(['index.html', 'assets/app.js', '404.html'], { routing: 'spa' });
    expect(spa('/settings/profile')).toEqual({ type: 'file', path: 'index.html', status: 200 });
    const assets = site(['index.html'], { routing: 'spa', isNavigation: false });
    expect(assets('/assets/missing.js')).toEqual({ type: 'not-found' });
  });

  it('serves single files at their name and redirects the root to it', () => {
    const r = (pathname: string) =>
      resolvePath({
        kind: 'file',
        routing: 'static',
        pathname,
        has: (p) => p === '报告 1.pdf',
        fileName: '报告 1.pdf',
        isNavigation: true,
      });
    expect(r('/')).toEqual({ type: 'redirect', location: '/%E6%8A%A5%E5%91%8A%201.pdf' });
    expect(r('/%E6%8A%A5%E5%91%8A%201.pdf')).toEqual({ type: 'file', path: '报告 1.pdf', status: 200 });
    expect(r('/other.pdf')).toEqual({ type: 'not-found' });
  });
});

describe('sameOriginPath', () => {
  it('keeps paths on the same origin', async () => {
    const { sameOriginPath } = await import('./resolve');
    expect(sameOriginPath('/docs/a.html?x=1')).toBe('/docs/a.html?x=1');
    expect(sameOriginPath('/a%20b/')).toBe('/a%20b/');
  });

  it('keeps the fragment, which hash-routed sites use for their routes', async () => {
    const { sameOriginPath } = await import('./resolve');
    expect(sameOriginPath('/#/settings?tab=2')).toBe('/#/settings?tab=2');
    expect(sameOriginPath('/app/?q=1#top')).toBe('/app/?q=1#top');
    expect(sameOriginPath('/#//evil.example')).toBe('/#//evil.example');
  });

  it('refuses anything a browser could resolve to another origin', async () => {
    const { sameOriginPath } = await import('./resolve');
    for (const value of [
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      ' /x',
      'https://evil.example',
      'x',
      '',
      undefined,
      null,
    ]) {
      expect(sameOriginPath(value)).toBe('/');
    }
  });
});
