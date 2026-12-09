/** A user-facing message in every supported language. English is the default. */
export interface Messages {
  en: string;
  zh: string;
}

export const LOCALES = ['en', 'zh'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh';
}

/**
 * Picks the best supported locale from an Accept-Language header. Unknown or missing headers fall back to English.
 * Only the primary language subtag matters: zh-CN, zh-TW and zh-Hans all map to `zh`.
 */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const quality = q ? Number(q.slice(2)) : 1;
      return {
        lang: tag.trim().toLowerCase().split('-')[0] ?? '',
        quality: Number.isFinite(quality) ? quality : 0,
        index,
      };
    })
    .filter((entry) => entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const entry of ranked) if (isLocale(entry.lang)) return entry.lang;
  return DEFAULT_LOCALE;
}

/**
 * An error that is safe to show to the caller. `code` is stable and machine-readable; `messages` explains what went
 * wrong and what to do, in every supported language. Anything that is not an AppError is reported as an internal error.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly messages: Messages;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, code: string, messages: Messages, details?: Record<string, unknown>) {
    super(messages.en);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.messages = messages;
    this.details = details;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
