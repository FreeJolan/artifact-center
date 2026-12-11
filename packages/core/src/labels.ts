// Descriptions and tags of artifacts (design phase 3, section 1).
import { AppError } from './errors';

export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_TAGS = 10;
/** 1 to 32 letters (any script), digits, `-`, `_` and `.`. Tags are stored in lower case. */
export const TAG_RE = /^[\p{L}\p{N}_.-]{1,32}$/u;

/** Plain text: control characters become spaces, runs of spaces and tabs collapse; line breaks are kept (at most two). */
export function normalizeDescription(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_DESCRIPTION', {
      en: 'description must be text.',
      zh: 'description 必须是文本。',
    });
  }
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/ +/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > MAX_DESCRIPTION_LENGTH) {
    throw new AppError(400, 'INVALID_DESCRIPTION', {
      en: `The description is longer than ${MAX_DESCRIPTION_LENGTH} characters.`,
      zh: `描述不能超过 ${MAX_DESCRIPTION_LENGTH} 个字符。`,
    });
  }
  return text;
}

/** Accepts a list of tags or a comma-separated string; returns them in lower case, without duplicates, in order. */
export function normalizeTags(value: unknown): string[] {
  const raw =
    typeof value === 'string'
      ? value.split(/[,，\s]+/)
      : Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? (value as string[])
        : null;
  if (raw === null) {
    throw new AppError(400, 'INVALID_TAGS', {
      en: 'tags must be a list of tags.',
      zh: 'tags 必须是标签列表。',
    });
  }
  const tags = [...new Set(raw.map((tag) => tag.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))];
  const invalid = tags.filter((tag) => !TAG_RE.test(tag));
  if (invalid.length > 0) {
    throw new AppError(
      400,
      'INVALID_TAGS',
      {
        en: `A tag is 1 to 32 letters, digits, "-", "_" or ".": ${invalid.join(', ')}`,
        zh: `标签由 1 到 32 个字母、数字、“-”、“_” 或 “.” 组成：${invalid.join('、')}`,
      },
      { invalid },
    );
  }
  if (tags.length > MAX_TAGS) {
    throw new AppError(400, 'INVALID_TAGS', {
      en: `An artifact has at most ${MAX_TAGS} tags.`,
      zh: `一个产物最多 ${MAX_TAGS} 个标签。`,
    });
  }
  return tags;
}

/** One tag, normalized like {@link normalizeTags}. `field` names the input in the error. */
export function normalizeTag(value: unknown, field = 'tag'): string {
  const tags = typeof value === 'string' ? normalizeTags([value]) : [];
  if (tags.length !== 1) {
    throw new AppError(400, 'INVALID_TAGS', { en: `${field} must be one tag.`, zh: `${field} 必须是一个标签。` });
  }
  return tags[0]!;
}

/** Tags shorter than this are not compared for typos: short names (`ui`, `api`, `app`) differ by design. */
const SIMILAR_TAG_MIN_LENGTH = 5;

/** Whether `a` becomes `b` with at most one inserted, removed or replaced character, or two adjacent ones swapped. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const left = [...a];
  const right = [...b];
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length === right.length && left[i] === right[j + 1] && left[i + 1] === right[j]) {
      i += 2;
      j += 2;
    } else if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

/**
 * New tags that look like a typo of a tag already in use: one character added, missing, wrong, or two swapped. Tags
 * already in use, and short ones, are left alone.
 */
export function similarTags(tags: string[], existing: Iterable<string>): Array<{ tag: string; existing: string }> {
  const known = [...new Set(existing)];
  const found: Array<{ tag: string; existing: string }> = [];
  for (const tag of tags) {
    if (known.includes(tag) || [...tag].length < SIMILAR_TAG_MIN_LENGTH) continue;
    const match = known.find((other) => [...other].length >= SIMILAR_TAG_MIN_LENGTH && withinOneEdit(tag, other));
    if (match) found.push({ tag, existing: match });
  }
  return found;
}
