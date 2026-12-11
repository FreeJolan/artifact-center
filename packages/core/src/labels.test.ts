import { describe, expect, it } from 'vitest';
import { normalizeDescription, normalizeTag, normalizeTags, similarTags, withinOneEdit } from './labels';

describe('descriptions', () => {
  it('keep paragraphs and drop control characters', () => {
    expect(normalizeDescription('  Weekly   report\r\n\r\n\r\n\u0007for Q3 \n')).toBe('Weekly report\n\nfor Q3');
    expect(normalizeDescription('')).toBe('');
  });
  it('are at most 500 characters', () => {
    expect(() => normalizeDescription('x'.repeat(501))).toThrow(/500/);
    expect(() => normalizeDescription(3)).toThrow(/text/);
  });
});

describe('tags', () => {
  it('accept lists and comma-separated text, in lower case and without duplicates', () => {
    expect(normalizeTags('Report, q3 #Finance，report')).toEqual(['report', 'q3', 'finance']);
    expect(normalizeTags(['设计', 'v1.2', 'a_b-c'])).toEqual(['设计', 'v1.2', 'a_b-c']);
    expect(normalizeTags('')).toEqual([]);
  });
  it('take one tag where one is expected', () => {
    expect(normalizeTag(' #Launch ')).toBe('launch');
    expect(() => normalizeTag('a, b')).toThrow(/A tag is/);
    expect(() => normalizeTag('', 'to')).toThrow(/to must be one tag/);
    expect(() => normalizeTag(['a'])).toThrow();
  });
  it('point out likely typos of tags in use', () => {
    expect(withinOneEdit('report', 'reprot')).toBe(true);
    expect(withinOneEdit('report', 'reports')).toBe(true);
    expect(withinOneEdit('report', 'repor')).toBe(true);
    expect(withinOneEdit('report', 'repast')).toBe(false);
    expect(withinOneEdit('abcdef', 'badcef')).toBe(false);
    const existing = ['report', 'roadmap', 'ui'];
    expect(similarTags(['reprot', 'roadmaps', 'report', 'uk', 'finance'], existing)).toEqual([
      { tag: 'reprot', existing: 'report' },
      { tag: 'roadmaps', existing: 'roadmap' },
    ]);
  });
  it('refuse odd characters, long tags and too many', () => {
    expect(() => normalizeTags(['a/b'])).toThrow(/a\/b/);
    expect(() => normalizeTags(['x'.repeat(33)])).toThrow();
    expect(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow(/10/);
    expect(() => normalizeTags([1])).toThrow();
  });
});
