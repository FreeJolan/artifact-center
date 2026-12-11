import { describe, expect, it } from 'vitest';
import { CliError, parseArgs, splitEmails, splitTags } from './args';
import { normalizeServer } from './config';
import { responseError } from './http';

// commands.ts runs nothing at import time, so its pure helpers can be tested directly.
const { parseArtifactRef } = await import('./commands');

const ID = 'k3x9abcd1234';

describe('parseArgs', () => {
  it('reads positionals, flags and values in both forms', () => {
    expect(parseArgs(['deploy', 'dist', '--update', 'x', '--title=Hi there', '--private'])).toEqual({
      positional: ['deploy', 'dist'],
      options: { update: 'x', title: 'Hi there', private: true },
      lists: { update: ['x'], title: ['Hi there'] },
    });
  });

  it('keeps every value of a repeated option', () => {
    const parsed = parseArgs(['list', '--tag', 'a', '--tag=B,c', '--untagged']);
    expect(parsed.options).toEqual({ tag: 'B,c', untagged: true });
    expect(splitTags(parsed.lists.tag)).toEqual(['a', 'b', 'c']);
    expect(splitTags(['#x, y', 'x'])).toEqual(['x', 'y']);
    expect(splitTags(undefined)).toEqual([]);
  });

  it('rejects unknown flags, missing values and values on boolean flags', () => {
    expect(() => parseArgs(['--nope'])).toThrow(CliError);
    expect(() => parseArgs(['deploy', '--title'])).toThrow(/needs a value/);
    expect(() => parseArgs(['deploy', '--title', '--private'])).toThrow(/needs a value/);
    expect(() => parseArgs(['deploy', '--private=false'])).toThrow(/does not take a value/);
  });
});

describe('splitEmails', () => {
  it('splits, lowercases and deduplicates', () => {
    expect(splitEmails('A@x.com, b@y.org;a@x.com  c@z.io')).toEqual(['a@x.com', 'b@y.org', 'c@z.io']);
  });

  it('rejects anything that is not an email', () => {
    expect(() => splitEmails('alice')).toThrow(/not an email: alice/);
  });
});

describe('parseArtifactRef', () => {
  it('accepts every kind of link a user might paste', () => {
    for (const ref of [
      ID,
      `https://app.example.com/v/${ID}`,
      `https://app.example.com/v/${ID}?v=3#comments`,
      `https://app.example.com/open/${ID}?path=%2F`,
      `https://app.example.com/#${ID}`,
      `https://${ID}.example-content.com/`,
      `https://${ID}-v4.example-content.com/docs/a.html`,
    ]) {
      expect(parseArtifactRef(ref)).toBe(ID);
    }
  });

  it('rejects other links', () => {
    for (const ref of ['', 'abc', 'https://app.example.com/', 'https://example.com/v/abc', 'not a url']) {
      expect(() => parseArtifactRef(ref)).toThrow(CliError);
    }
  });
});

describe('normalizeServer', () => {
  it('requires https except on localhost', () => {
    expect(normalizeServer('app.example.com')).toBe('https://app.example.com');
    expect(normalizeServer('https://app.example.com/web/')).toBe('https://app.example.com');
    expect(normalizeServer('http://localhost:8787')).toBe('http://localhost:8787');
    expect(() => normalizeServer('http://app.example.com')).toThrow(/https/);
  });
});

describe('responseError', () => {
  it('keeps the server error code and details, and summarizes HTML error pages', () => {
    const fromJson = responseError(400, { ok: false, error: { code: 'X', message: 'Nope', details: { a: 1 } } }, '');
    expect(fromJson).toMatchObject({ code: 'X', message: 'Nope', details: { a: 1 } });
    const fromHtml = responseError(502, null, '<html><style>x{}</style><h1>Bad gateway</h1></html>');
    expect(fromHtml).toMatchObject({ code: 'HTTP_502', message: 'The server returned HTTP 502: Bad gateway' });
  });
});
