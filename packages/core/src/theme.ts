// Color themes for the web app (design "later", section 1): an accent color and the neutrals tinted toward it, in a
// light and a dark variant. Artifacts are never restyled.
import { AppError } from './errors';

export const THEME_PRESETS = {
  teal: '#0e6a5a',
  indigo: '#4338ca',
  rose: '#be123c',
  amber: '#b45309',
  graphite: '#374151',
} as const;
export type ThemePreset = keyof typeof THEME_PRESETS;

/** A preset, or a custom accent color (`#rrggbb`). */
export type Theme = { preset: ThemePreset } | { accent: string };

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b]
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function luminance(hex: string): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two colors. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes `a` into `b`: `amount` 0 is `b`, 1 is `a`. */
function mix(a: string, b: string, amount: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return toHex([0, 1, 2].map((i) => cb[i]! + (ca[i]! - cb[i]!) * amount) as Rgb);
}

/** Moves a color toward black or white in small steps until `ok` holds (or it cannot move further). */
function adjust(hex: string, toward: '#000000' | '#ffffff', ok: (color: string) => boolean): string {
  let color = hex;
  for (let step = 0; step < 40 && !ok(color); step += 1) color = mix(toward, color, 0.06);
  return color;
}

const LIGHT = { bg: '#f6f7f5', surface: '#ffffff', sunken: '#eef1ee', line: '#dde2de', lineStrong: '#b9c2bd' };
const DARK = { bg: '#111513', surface: '#181d1a', sunken: '#202622', line: '#2b322e', lineStrong: '#46504a' };
const DARK_TEXT = '#0b1512';

export interface ThemeTokens {
  light: Record<string, string>;
  dark: Record<string, string>;
}

/**
 * The tokens of a theme. The light accent is darkened until white text on it reads (4.5:1); the dark accent is
 * lightened until it reads on the dark page and dark text reads on it (4.5:1). Neutrals take a little of the accent.
 */
export function themeTokens(accent: string): ThemeTokens {
  const light = adjust(accent, '#000000', (c) => contrast(c, '#ffffff') >= 4.5);
  const dark = adjust(accent, '#ffffff', (c) => contrast(c, DARK.surface) >= 4.5 && contrast(c, DARK_TEXT) >= 4.5);
  const tint = (base: string, amount: number) => mix(accent, base, amount);
  return {
    light: {
      '--accent': light,
      '--accent-hover': mix('#000000', light, 0.15),
      '--accent-fg': '#ffffff',
      '--accent-soft': mix(light, '#ffffff', 0.12),
      '--chart-1': mix('#ffffff', light, 0.12),
      '--bg': tint(LIGHT.bg, 0.035),
      '--sunken': tint(LIGHT.sunken, 0.05),
      '--line': tint(LIGHT.line, 0.05),
      '--line-strong': tint(LIGHT.lineStrong, 0.05),
    },
    dark: {
      '--accent': dark,
      '--accent-hover': mix('#ffffff', dark, 0.2),
      '--accent-fg': DARK_TEXT,
      '--accent-soft': mix(dark, DARK.surface, 0.22),
      '--chart-1': mix('#000000', dark, 0.12),
      '--bg': tint(DARK.bg, 0.04),
      '--surface': tint(DARK.surface, 0.04),
      '--sunken': tint(DARK.sunken, 0.05),
      '--line': tint(DARK.line, 0.06),
      '--line-strong': tint(DARK.lineStrong, 0.06),
    },
  };
}

export function accentOf(theme: Theme | null): string | null {
  if (!theme) return null;
  return 'preset' in theme ? THEME_PRESETS[theme.preset] : theme.accent;
}

/** The style sheet for a theme: tokens for light, for the system's dark mode, and for an explicit dark choice. */
export function themeCss(theme: Theme | null): string {
  const accent = accentOf(theme);
  // Teal is the built-in palette.
  if (!accent || accent === THEME_PRESETS.teal) return '/* default theme */\n';
  const tokens = themeTokens(accent);
  const block = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([name, value]) => `  ${name}: ${value};`)
      .join('\n');
  return `:root {\n${block(tokens.light)}\n}\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n${block(tokens.dark)}\n  }\n}\n:root[data-theme="dark"] {\n${block(tokens.dark)}\n}\n`;
}

/** Validates a theme from a request; null means "the default". */
export function parseTheme(value: unknown): Theme | null {
  if (value === null) return null;
  const object = value as Record<string, unknown> | undefined;
  if (object && typeof object.preset === 'string' && object.preset in THEME_PRESETS) {
    return { preset: object.preset as ThemePreset };
  }
  if (object && typeof object.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(object.accent)) {
    return { accent: object.accent.toLowerCase() };
  }
  throw new AppError(400, 'INVALID_THEME', {
    en: `A theme is one of ${Object.keys(THEME_PRESETS).join(', ')}, or an accent color like #4338ca.`,
    zh: `主题可以是 ${Object.keys(THEME_PRESETS).join('、')} 之一，或者一个强调色，比如 #4338ca。`,
  });
}
