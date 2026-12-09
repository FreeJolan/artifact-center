import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeText } from './lib/text';
import { crc32, listZip } from './lib/zip';
import { APP, cliToken, createHarness, type Harness, publish, signIn } from './testing';

/** Builds a ZIP archive (deflated entries) for tests. */
function makeZip(entries: { name: string; data?: Buffer; extra?: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = entry.data ?? Buffer.alloc(0);
    const compressed = deflateRawSync(data);
    const extra = entry.extra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0x6b21, 12);
    central.writeUInt16LE(0x5b89, 14);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name, extra);
    offset += 30 + name.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const reader = (zip: Buffer) => async (start: number, end: number) => zip.subarray(start, end + 1);

describe('listZip', () => {
  it('lists entries with sizes, directories and times', async () => {
    const zip = makeZip([
      { name: 'docs/' },
      { name: 'docs/a.txt', data: Buffer.from('hello') },
      { name: '报告.md', data: Buffer.from('# x') },
    ]);
    const listing = await listZip(reader(zip), zip.length);
    expect(listing.truncated).toBe(false);
    expect(listing.entries.map((e) => [e.path, e.size, e.dir])).toEqual([
      ['docs', 0, true],
      ['docs/a.txt', 5, false],
      ['报告.md', 3, false],
    ]);
    expect(listing.entries[1]!.modified).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('stops at the entry limit and rejects files that are not archives', async () => {
    const zip = makeZip(Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.from('x') })));
    const listing = await listZip(reader(zip), zip.length, { maxCentralDirectory: 1 << 20, maxEntries: 4 });
    expect(listing.entries).toHaveLength(4);
    expect(listing.truncated).toBe(true);
    await expect(listZip(reader(Buffer.from('not a zip at all, definitely not')), 32)).rejects.toMatchObject({
      code: 'ZIP_INVALID',
    });
  });

  it('handles repeated extra fields quickly', async () => {
    const field = Buffer.alloc(4);
    field.writeUInt16LE(0x5455, 0);
    const extra = Buffer.concat(Array.from({ length: 16000 }, () => field));
    const zip = makeZip(Array.from({ length: 200 }, (_, i) => ({ name: `f${i}`, extra })));
    const started = Date.now();
    await listZip(reader(zip), zip.length);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('decodeText', () => {
  it('detects encodings and binary content', () => {
    expect(decodeText(Buffer.from('héllo'), false)).toMatchObject({ text: 'héllo', encoding: 'utf-8', binary: false });
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
    expect(decodeText(gbk, false)).toMatchObject({ text: '你好', encoding: 'gb18030' });
    expect(decodeText(Buffer.from([0xff, 0xfe, 0x41, 0x00]), false)).toMatchObject({ text: 'A', encoding: 'utf-16le' });
    expect(decodeText(Buffer.from([0x41, 0x00, 0x42]), false).binary).toBe(true);
    const cut = Buffer.from('ab€').subarray(0, 4);
    expect(decodeText(cut, true)).toMatchObject({ text: 'ab', encoding: 'utf-8' });
  });
});

describe('preview endpoint', () => {
  let h: Harness;
  let token: string;
  beforeAll(async () => {
    h = await createHarness();
    token = await cliToken(h, await signIn(h, 'owner@team.example'));
  });
  afterAll(async () => {
    await h?.close();
  });

  it('returns decoded text for text files and a listing for archives, to people who can read them', async () => {
    const md = await publish(h, token, { 'notes.md': '# Title\n' }, { kind: 'file' });
    const res = (await (
      await h.fetch(`${APP}/api/v1/artifacts/${md.body.artifactId}/preview`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).json()) as any;
    expect(res).toMatchObject({ ok: true, kind: 'markdown', text: '# Title\n', truncated: false });

    const zip = makeZip([{ name: 'a.txt', data: Buffer.from('a') }]);
    const z = await publish(h, token, { 'bundle.zip': zip }, { kind: 'file' });
    const listing = (await (
      await h.fetch(`${APP}/api/v1/artifacts/${z.body.artifactId}/preview?mode=zip`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).json()) as any;
    expect(listing.entries.map((e: any) => e.path)).toEqual(['a.txt']);

    const anonymous = await h.fetch(`${APP}/api/v1/artifacts/${md.body.artifactId}/preview`);
    expect(anonymous.status).toBe(404);
    const site = await publish(h, token, { 'index.html': 'x' });
    const notFile = (await (
      await h.fetch(`${APP}/api/v1/artifacts/${site.body.artifactId}/preview`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).json()) as any;
    expect(notFile.error.code).toBe('NOT_A_FILE');
  });

  it('describes the file of every version, since versions of a file artifact may differ in kind', async () => {
    const v1 = await publish(h, token, { 'data.csv': 'name,score\nalice,1\n' }, { kind: 'file' });
    await publish(h, token, { 'notes.md': '# Notes\n' }, { kind: 'file', artifactId: v1.body.artifactId });
    const { artifact } = (await (
      await h.fetch(`${APP}/api/v1/artifacts/${v1.body.artifactId}`, { headers: { authorization: `Bearer ${token}` } })
    ).json()) as any;
    expect(artifact.file).toMatchObject({ path: 'notes.md', previewKind: 'markdown' });
    expect(artifact.versions.map((v: any) => [v.number, v.file.path, v.file.previewKind])).toEqual([
      [2, 'notes.md', 'markdown'],
      [1, 'data.csv', 'table'],
    ]);
    const old = (await (
      await h.fetch(`${APP}/api/v1/artifacts/${v1.body.artifactId}/preview?v=1`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).json()) as any;
    expect(old).toMatchObject({ kind: 'table', path: 'data.csv' });
  });
});
