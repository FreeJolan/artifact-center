import { describe, expect, it } from 'vitest';
import { CODE_LANGUAGES } from '../../packages/core/src/mime';

// The kit only touches the DOM when DOMPurify is called, so it can be imported in Node.
const { hljs } = await import('../../apps/server/web/preview-kit.js');

describe('preview kit', () => {
  it('highlights every language that file extensions map to', () => {
    // An unregistered language would fall back to plain text in the viewer.
    const missing = [...new Set(Object.values(CODE_LANGUAGES))].filter((language) => !hljs.getLanguage(language));
    expect(missing).toEqual([]);
  });
});
