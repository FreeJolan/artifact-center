// Color themes for the web app (design "later", section 1): a person's choice, else the instance default.
import { createHash } from 'node:crypto';
import { parseTheme, type Theme, themeCss } from '@artifact-center/core';
import { userPreferences } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { getInstanceSettings } from './quotas';

async function ownTheme(ctx: AppContext, userId: string): Promise<Theme | null> {
  const [row] = await ctx.db
    .select({ theme: userPreferences.theme })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  return (row?.theme as Theme | null | undefined) ?? null;
}

/** The person's own theme (null when they follow the instance), the instance default, and the one in effect. */
export async function themeSettings(ctx: AppContext, userId: string | null) {
  const own = userId ? await ownTheme(ctx, userId) : null;
  const instance = (await getInstanceSettings(ctx)).theme;
  return { ok: true as const, theme: own, instance, effective: own ?? instance };
}

export async function setOwnTheme(ctx: AppContext, userId: string, value: unknown) {
  const theme = parseTheme(value);
  await ctx.db
    .insert(userPreferences)
    .values({ userId, theme, updatedAt: ctx.now() })
    .onConflictDoUpdate({ target: userPreferences.userId, set: { theme, updatedAt: ctx.now() } });
  return themeSettings(ctx, userId);
}

/** `/theme.css`: the tokens of the theme in effect for whoever asks (it is linked from every page of the app). */
export async function themeStylesheet(ctx: AppContext, userId: string | null, ifNoneMatch: string | null) {
  const { effective } = await themeSettings(ctx, userId);
  const css = themeCss(effective);
  const etag = `"${createHash('sha256').update(css).digest('base64url').slice(0, 16)}"`;
  const headers = {
    'Content-Type': 'text/css; charset=utf-8',
    'Cache-Control': 'private, no-cache',
    Vary: 'Cookie',
    ETag: etag,
  };
  if (ifNoneMatch === etag) return new Response(null, { status: 304, headers });
  return new Response(css, { status: 200, headers });
}
