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
