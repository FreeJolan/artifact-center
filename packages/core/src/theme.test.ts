import { describe, expect, it } from 'vitest';
import { contrast, parseTheme, THEME_PRESETS, themeCss, themeTokens } from './theme';

describe('themes', () => {
  it('keep text readable on the accent in both variants, for every preset and odd custom colors', () => {
    for (const accent of [...Object.values(THEME_PRESETS), '#ffff00', '#00ffff', '#000000', '#ffffff', '#777777']) {
      const { light, dark } = themeTokens(accent);
      expect(contrast(light['--accent']!, '#ffffff'), accent).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark['--accent']!, dark['--accent-fg']!), accent).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark['--accent']!, '#181d1a'), accent).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('write a style sheet for light, system dark and explicit dark, and nothing for the default', () => {
    expect(themeCss(null)).toBe('/* default theme */\n');
    expect(themeCss({ preset: 'teal' })).toBe('/* default theme */\n');
    const css = themeCss({ preset: 'indigo' });
    expect(css).toContain(':root {');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toMatch(/--accent: #[0-9a-f]{6};/);
  });

  it('accept presets and #rrggbb colors only', () => {
    expect(parseTheme({ preset: 'rose' })).toEqual({ preset: 'rose' });
    expect(parseTheme({ accent: '#AABBCC' })).toEqual({ accent: '#aabbcc' });
    expect(parseTheme(null)).toBeNull();
    expect(() => parseTheme({ accent: 'red; } body { display: none' })).toThrow(/accent/);
    expect(() => parseTheme({ preset: 'neon' })).toThrow();
  });
});
