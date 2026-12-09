import { describe, expect, it } from 'vitest';
import { type ContentClaims, signContentToken, verifyContentToken } from './content-token';
import { extractTitle, findHistoryRouter, injectIntoHtml, injectionPoint } from './html';
import { contentTypeFor, isStorageSafe, maybeText, previewKind } from './mime';
import { parseRange } from './range';
import { detectSecret, isTextLike } from './secrets';

const SECRET = 'test-secret';
const claims: ContentClaims = { a: 'k3x9abcd1234', v: null, u: 'user_1', e: 2, x: 2_000 };

describe('content tokens', () => {
  it('round-trips valid tokens', () => {
    expect(verifyContentToken(signContentToken(claims, SECRET), SECRET, 1_000)).toEqual(claims);
    const versioned = { ...claims, v: 4 };
    expect(verifyContentToken(signContentToken(versioned, SECRET), SECRET, 1_000)).toEqual(versioned);
  });

  it('rejects expired tokens, other secrets and tampering', () => {
    const token = signContentToken(claims, SECRET);
    expect(verifyContentToken(token, SECRET, 2_000)).toBeNull();
    expect(verifyContentToken(token, 'other', 1_000)).toBeNull();
    const [, sig] = token.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...claims, a: 'zzzzzzzzzzzz' })).toString('base64url')}.${sig}`;
    expect(verifyContentToken(forged, SECRET, 1_000)).toBeNull();
    for (const bad of ['', 'abc', 'a.b.c', `${token}x`, '.x', 'x'.repeat(2000), undefined, null]) {
      expect(verifyContentToken(bad, SECRET, 1_000)).toBeNull();
    }
  });

  it('rejects well-signed payloads with the wrong shape', () => {
    const bad = signContentToken({ ...claims, v: 0 } as ContentClaims, SECRET);
    expect(verifyContentToken(bad, SECRET, 1_000)).toBeNull();
  });
});

describe('html', () => {
  const enc = (s: string) => Buffer.from(s, 'utf8');

  it('inserts after <head>, <html> or the doctype, or at the start after a BOM', () => {
    const snippet = '<script src="/_artc/e1.js"></script>';
    expect(Buffer.from(injectIntoHtml(enc('<html><HEAD lang="x"><title>t</title>'), snippet)).toString()).toBe(
      `<html><HEAD lang="x">${snippet}<title>t</title>`,
    );
    expect(Buffer.from(injectIntoHtml(enc('<!doctype html><html><body>'), snippet)).toString()).toBe(
      `<!doctype html><html>${snippet}<body>`,
    );
    expect(Buffer.from(injectIntoHtml(enc('<!DOCTYPE html><p>x'), snippet)).toString()).toBe(
      `<!DOCTYPE html>${snippet}<p>x`,
    );
    expect(Buffer.from(injectIntoHtml(enc('﻿<p>x'), snippet)).toString()).toBe(`﻿${snippet}<p>x`);
  });

  it('does not touch UTF-16 pages and does not re-encode other bytes', () => {
    expect(injectionPoint(Uint8Array.from([0xff, 0xfe, 0x3c, 0x00]))).toBe(-1);
    const gbk = Buffer.concat([Buffer.from('<head>'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3])]);
    const out = Buffer.from(injectIntoHtml(gbk, 'X'));
    expect(out.subarray(-4)).toEqual(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]));
  });

  it('extracts and decodes titles', () => {
    expect(extractTitle('<title>  A &amp; B &#x4e2d;\n</title>')).toBe('A & B 中');
    expect(extractTitle('<p>no title</p>')).toBeNull();
    expect(extractTitle('<title> </title>')).toBeNull();
  });

  it('detects history routers but not hash routers', () => {
    expect(findHistoryRouter('const r=createRouter({history:createWebHistory(),routes})')).toBe('createWebHistory(');
    expect(findHistoryRouter('ReactDOM.render(<BrowserRouter>')).toBe('<BrowserRouter');
    expect(findHistoryRouter('new VueRouter({mode:"history"})')).toBe('mode:"history"');
    expect(findHistoryRouter('createWebHashHistory();createWebHistory()')).toBeNull();
    expect(findHistoryRouter('console.log(1)')).toBeNull();
  });
});

describe('mime', () => {
  it('maps extensions to content types and preview kinds', () => {
    expect(contentTypeFor('a/index.HTML')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('constructor')).toBe('application/octet-stream');
    expect(contentTypeFor('x.constructor')).toBe('application/octet-stream');
    expect(previewKind('r.pdf')).toBe('pdf');
    expect(previewKind('main.ts')).toBe('code');
    expect(previewKind('Dockerfile')).toBe('code');
    expect(previewKind('data.csv')).toBe('table');
    expect(previewKind('page.html')).toBe('code');
    expect(previewKind('setup.exe')).toBeNull();
    expect(maybeText('LICENSE')).toBe(true);
    expect(maybeText('a.docx')).toBe(false);
  });

  it('only lets script-free types go to the shared storage origin', () => {
    for (const type of ['application/pdf', 'image/png', 'video/mp4', 'audio/mpeg', 'application/zip', 'font/woff2']) {
      expect(isStorageSafe(type)).toBe(true);
    }
    for (const type of [
      'text/html; charset=utf-8',
      'image/svg+xml',
      'application/xml',
      'text/javascript',
      'application/json',
      'text/plain',
      'application/xhtml+xml',
    ]) {
      expect(isStorageSafe(type)).toBe(false);
    }
  });
});

describe('parseRange', () => {
  it('handles the single-range forms', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
  });

  it('ignores unsupported headers and reports unsatisfiable ranges', () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
    expect(parseRange('bytes=9-1', 100)).toBeNull();
    expect(parseRange('items=0-1', 100)).toBeNull();
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1', 0)).toBe('unsatisfiable');
  });
});

describe('secrets', () => {
  it('finds common credentials and names them without echoing them', () => {
    const samples = [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'key=AKIAABCDEFGHIJKLMNOP',
      `token: ghp_${'a'.repeat(36)}`,
      `xoxb-${'1'.repeat(12)}`,
      `OPENAI=sk-proj-${'x'.repeat(48)}`,
      `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`,
      `ARTIFACT_CENTER_TOKEN=artc_${'Z'.repeat(40)}`,
    ];
    for (const text of samples) {
      const found = detectSecret(text);
      expect(found).not.toBeNull();
      expect(found!.en).not.toContain(text);
    }
    expect(detectSecret('const sky = "sk-short"; // AKIA')).toBeNull();
  });

  it('scans text-like files only', () => {
    expect(isTextLike('a/b.JS')).toBe(true);
    expect(isTextLike('photo.png')).toBe(false);
    expect(isTextLike('Makefile')).toBe(false);
  });
});
