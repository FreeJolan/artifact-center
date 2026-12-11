import { describe, expect, it } from 'vitest';

// The editor's Markdown side (parsing and writing) needs no DOM, so it runs in Node.
const { looksLikeMarkdown, parseMarkdown, toMarkdown } = await import('../../apps/server/web/comment-kit.js');

const roundTrip = (text: string) => toMarkdown(parseMarkdown(text)!);

describe('comment kit', () => {
  it('keeps Markdown as written through the editor', () => {
    for (const text of [
      'Plain **bold**, *italic*, `code` and ~~gone~~.',
      '- one\n- two',
      '1. first\n2. second',
      '> quoted',
      '```\ncode block\n```',
      '[a link](https://example.com)',
      '![shot](/api/v1/comment-images/0123456789abcdefghjk)',
      '# Heading\n\nText',
    ]) {
      expect(roundTrip(text)).toBe(text);
    }
  });

  it('keeps single line breaks, as comments show them', () => {
    const doc = parseMarkdown('first line\nsecond line')!;
    expect(doc.firstChild!.childCount).toBe(3);
    expect(doc.firstChild!.child(1).type.name).toBe('hard_break');
    expect(roundTrip('first line\nsecond line')).toBe('first line\\\nsecond line');
  });

  it('escapes text that would otherwise turn into formatting', () => {
    expect(roundTrip('1\\. not a list')).toBe('1\\. not a list');
    expect(roundTrip('\\# not a heading')).toBe('\\# not a heading');
  });

  it('tells pasted Markdown from prose', () => {
    expect(looksLikeMarkdown('## Steps\n- one\n- two')).toBe(true);
    expect(looksLikeMarkdown('Use **this** one')).toBe(true);
    expect(looksLikeMarkdown('Just a sentence, nothing more.')).toBe(false);
  });
});
