import { describe, expect, it } from 'vitest';
import { normalizeDescription, normalizeTags } from './labels';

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
  it('refuse odd characters, long tags and too many', () => {
    expect(() => normalizeTags(['a/b'])).toThrow(/a\/b/);
    expect(() => normalizeTags(['x'.repeat(33)])).toThrow();
    expect(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow(/10/);
    expect(() => normalizeTags([1])).toThrow();
  });
});
