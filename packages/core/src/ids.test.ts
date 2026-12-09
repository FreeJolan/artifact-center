import { describe, expect, it } from 'vitest';
import { ARTIFACT_ID_RE, ID_ALPHABET, isArtifactId, newArtifactId, newUploadId, UPLOAD_ID_RE } from './ids';

describe('ids', () => {
  it('uses a 32-character alphabet without i, l, o or u', () => {
    expect(ID_ALPHABET).toHaveLength(32);
    expect(new Set(ID_ALPHABET).size).toBe(32);
    for (const letter of 'ilou') expect(ID_ALPHABET).not.toContain(letter);
  });

  it('generates artifact IDs that match the pattern and are valid DNS labels', () => {
    for (let i = 0; i < 200; i += 1) {
      const id = newArtifactId();
      expect(id).toMatch(ARTIFACT_ID_RE);
      expect(id).toMatch(/^[a-z0-9]+$/);
      expect(isArtifactId(id)).toBe(true);
    }
  });

  it('generates upload IDs that match the pattern', () => {
    expect(newUploadId()).toMatch(UPLOAD_ID_RE);
  });

  it('rejects malformed artifact IDs', () => {
    for (const value of ['', 'abc', 'ABCDEFGHJKMN', 'abcdefghijkl', 'abcdefghjkmn1', 42, null]) {
      expect(isArtifactId(value)).toBe(false);
    }
  });
});
