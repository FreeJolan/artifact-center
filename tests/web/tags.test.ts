// The list's tag colors, tag filter, second tag row and time groups, and the type badges (no DOM in these modules).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../apps/server/public/_artc');
const tags = await import(join(root, 'tags.js'));
const types = await import(join(root, 'file-types.js'));
const css = readFileSync(join(root, 'app.css'), 'utf8');

describe('tag colors', () => {
  it('are stable, in range, spread out, and styled', () => {
    expect(tags.tagTone('report')).toBe(tags.tagTone('report'));
    const names = Array.from({ length: 400 }, (_, i) => `project-${i}`);
    const counts = new Array(tags.TAG_TONES).fill(0);
    for (const name of names) counts[tags.tagTone(name)] += 1;
    // Every color is used, none by more than twice its share.
    expect(Math.min(...counts)).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThan((names.length / tags.TAG_TONES) * 2);
    for (let tone = 0; tone < tags.TAG_TONES; tone += 1) expect(css).toContain(`.tone-${tone} {`);
    expect(tags.tagTone('设计')).toBeGreaterThanOrEqual(0);
  });
});

describe('the tag filter', () => {
  it('reads tags from the address and the search box', () => {
    expect(tags.normalizeTagList(['Plan', '#q3', 'plan', ' ', 'Q3'])).toEqual(['plan', 'q3']);
    expect(tags.normalizeTagList(undefined)).toEqual([]);
  });

  it('does not repeat the tags filtered by in each row', () => {
    expect(tags.shownTags(['plan', 'q3', 'web'], ['plan', 'q3'])).toEqual(['web']);
    expect(tags.shownTags(undefined, ['plan'])).toEqual([]);
  });

  it('offers, within the tag picked, the tags that narrow the list, keeping the picked ones', () => {
    const inUse = {
      total: 4,
      tags: [
        { tag: 'design', count: 1 },
        { tag: 'plan', count: 4 },
        { tag: 'q3', count: 4 },
        { tag: 'web', count: 2 },
      ],
    };
    // Filtered by "plan": "q3" is on all four, so picking it would change nothing.
    expect(tags.refineOptions(inUse, ['plan']).map((entry: any) => entry.tag)).toEqual(['design', 'web']);
    // Picked in the second row: listed to be unpicked.
    expect(tags.refineOptions(inUse, ['plan', 'q3']).map((entry: any) => entry.tag)).toEqual(['design', 'q3', 'web']);
    expect(tags.refineOptions(null, ['plan'])).toEqual([]);
  });

  it('keeps picked tags in view past the first few', () => {
    const entries = ['a', 'b', 'c', 'd'].map((tag) => ({ tag }));
    const { shown, rest } = tags.firstWithPicked(entries, 2, ['d']);
    expect(shown.map((entry: any) => entry.tag)).toEqual(['a', 'b', 'd']);
    expect(rest.map((entry: any) => entry.tag)).toEqual(['c']);
  });

  it('counts the tags of the selected artifacts, the most common first', () => {
    expect(tags.tagsOfItems([{ tags: ['b', 'a'] }, { tags: ['a'] }, { tags: [] }])).toEqual([
      { tag: 'a', count: 2 },
      { tag: 'b', count: 1 },
    ]);
  });
});

describe('time groups', () => {
  it('are today, yesterday, the last 7 and 30 days, and earlier', () => {
    const now = new Date(2026, 11, 11, 15, 0);
    const at = (days: number, hours = 0) => new Date(2026, 11, 11 - days, 12 + hours).toISOString();
    expect(tags.timeGroup(at(0), now)).toBe('today');
    expect(tags.timeGroup(new Date(2026, 11, 11, 0, 5).toISOString(), now)).toBe('today');
    expect(tags.timeGroup(at(1), now)).toBe('yesterday');
    expect(tags.timeGroup(at(6), now)).toBe('week');
    expect(tags.timeGroup(at(7), now)).toBe('month');
    expect(tags.timeGroup(at(29), now)).toBe('month');
    expect(tags.timeGroup(at(30), now)).toBe('older');
  });
});

describe('type badges', () => {
  it('say HTML for sites and the file type for files, colored by kind', () => {
    expect(types.fileType({ kind: 'site', title: 'Report.pdf' })).toEqual({ label: 'HTML', group: 'html', name: '' });
    expect(types.fileType({ kind: 'file', fileName: 'Q3 numbers.CSV' })).toEqual({
      label: 'CSV',
      group: 'sheet',
      name: 'Q3 numbers.CSV',
    });
    expect(types.fileType({ kind: 'file', file: { path: 'docs/notes.markdown' } })).toMatchObject({
      label: 'MD',
      group: 'doc',
      name: 'notes.markdown',
    });
    expect(types.fileType({ kind: 'file', fileName: 'archive.tar.gz' })).toMatchObject({
      label: 'GZ',
      group: 'archive',
    });
    expect(types.fileType({ kind: 'file', fileName: 'Dockerfile' })).toMatchObject({ label: 'DOCK', group: 'code' });
    expect(types.fileType({ kind: 'file', fileName: 'data.parquet' })).toMatchObject({ label: 'PARQ', group: 'other' });
    expect(types.fileType({ kind: 'file', fileName: 'README' })).toMatchObject({ label: 'FILE', group: 'other' });
    // Without a file name (an older list), the title is the last resort.
    expect(types.fileType({ kind: 'file', title: 'photo.JPEG' })).toMatchObject({ label: 'JPG', group: 'image' });
    for (const group of ['html', 'pdf', 'doc', 'sheet', 'image', 'media', 'archive', 'code']) {
      expect(css).toContain(`.ftype.t-${group} {`);
    }
  });
});
