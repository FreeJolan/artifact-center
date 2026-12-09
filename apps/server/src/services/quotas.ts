// Storage limits per person and per team (design phase 3, section 3), and the instance settings administrators change
// in the web app.
import { AppError, MiB, parseTheme, type Theme } from '@artifact-center/core';
import { artifacts, instanceSettings, quotaOverrides, uploads } from '@artifact-center/db';
import { and, eq, gt, isNull, sql, sum } from 'drizzle-orm';
import type { AppContext } from '../context';

/** Where storage is counted: a person's personal space, or a team. */
export interface Space {
  kind: 'user' | 'team';
  id: string;
}

export interface InstanceSettings {
  /** Default storage per person, in MiB (null: USER_STORAGE_LIMIT_MB). */
  userStorageMb: number | null;
  /** Default storage per team, in MiB (null: TEAM_STORAGE_LIMIT_MB). */
  teamStorageMb: number | null;
  /** Days deleted artifacts stay in the trash before they are purged (null: kept until purged by hand). */
  trashDays: number | null;
  /** The web app's color theme for everyone who has not chosen one (null: the built-in one). */
  theme: Theme | null;
}

const EMPTY: InstanceSettings = { userStorageMb: null, teamStorageMb: null, trashDays: null, theme: null };
const SETTINGS_TTL_MS = 30_000;
const cache = new WeakMap<AppContext, { at: number; value: InstanceSettings }>();

type Db = AppContext['db'] | Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];

/** Instance settings, cached for 30 seconds per server instance. */
export async function getInstanceSettings(ctx: AppContext): Promise<InstanceSettings> {
  const cached = cache.get(ctx);
  if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;
  const rows = await ctx.db.select({ key: instanceSettings.key, value: instanceSettings.value }).from(instanceSettings);
  const value = { ...EMPTY };
  for (const row of rows) {
    if (row.key in value) (value as Record<string, unknown>)[row.key] = row.value;
  }
  cache.set(ctx, { at: Date.now(), value });
  return value;
}

function invalid(field: string, max: number): AppError {
  return new AppError(400, 'INVALID_SETTING', {
    en: `${field} must be empty or a whole number from 0 to ${max}.`,
    zh: `${field} 必须为空，或者是 0 到 ${max} 之间的整数。`,
  });
}

/** Changes instance settings; `null` goes back to the default. */
export async function setInstanceSettings(ctx: AppContext, userId: string, body: Record<string, unknown>) {
  if (body.theme !== undefined) {
    const theme = parseTheme(body.theme);
    if (theme === null) await ctx.db.delete(instanceSettings).where(eq(instanceSettings.key, 'theme'));
    else {
      await ctx.db
        .insert(instanceSettings)
        .values({ key: 'theme', value: theme, updatedBy: userId, updatedAt: ctx.now() })
        .onConflictDoUpdate({
          target: instanceSettings.key,
          set: { value: theme, updatedBy: userId, updatedAt: ctx.now() },
        });
    }
  }
  const limits: Record<'userStorageMb' | 'teamStorageMb' | 'trashDays', number> = {
    userStorageMb: 10_000_000,
    teamStorageMb: 10_000_000,
    trashDays: 3650,
  };
  for (const [key, max] of Object.entries(limits) as ['userStorageMb' | 'teamStorageMb' | 'trashDays', number][]) {
    if (body[key] === undefined) continue;
    const value = body[key];
    if (value === null) {
      await ctx.db.delete(instanceSettings).where(eq(instanceSettings.key, key));
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < (key === 'trashDays' ? 1 : 0) || value > max)
      throw invalid(key, max);
    await ctx.db
      .insert(instanceSettings)
      .values({ key, value, updatedBy: userId, updatedAt: ctx.now() })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedBy: userId, updatedAt: ctx.now() } });
  }
  cache.delete(ctx);
  return getInstanceSettings(ctx);
}

export async function overrideOf(db: Db, space: Space): Promise<number | null> {
  const [row] = await db
    .select({ storageMb: quotaOverrides.storageMb })
    .from(quotaOverrides)
    .where(and(eq(quotaOverrides.ownerKind, space.kind), eq(quotaOverrides.ownerId, space.id)))
    .limit(1);
  return row?.storageMb ?? null;
}

/** The space's limit in bytes: its own override, else the instance default, else the environment's. */
export async function spaceLimit(ctx: AppContext, space: Space, db: Db = ctx.db): Promise<number> {
  const override = await overrideOf(db, space);
  if (override !== null) return override * MiB;
  const settings = await getInstanceSettings(ctx);
  if (space.kind === 'user')
    return settings.userStorageMb !== null ? settings.userStorageMb * MiB : ctx.config.userStorageLimitBytes;
  return settings.teamStorageMb !== null ? settings.teamStorageMb * MiB : ctx.config.teamStorageLimitBytes;
}

/**
 * Storage a space is charged for: what its artifacts store (deleted ones too, until purged), plus what open uploads to
 * it may still add, so many unfinished uploads cannot exceed the limit. `exceptUpload` leaves out the one completing.
 */
export async function spaceUsage(db: Db, space: Space, now: Date, exceptUpload?: string): Promise<number> {
  const [row] = await db
    .select({ total: sum(artifacts.storageBytes) })
    .from(artifacts)
    .where(
      space.kind === 'user'
        ? and(eq(artifacts.ownerId, space.id), isNull(artifacts.teamId))
        : eq(artifacts.teamId, space.id),
    );
  const open = await db
    .select({ id: uploads.id, pending: uploads.pending })
    .from(uploads)
    .where(
      and(
        space.kind === 'user'
          ? and(eq(uploads.userId, space.id), isNull(uploads.teamId))
          : eq(uploads.teamId, space.id),
        eq(uploads.status, 'open'),
        gt(uploads.expiresAt, now),
      ),
    );
  const reserved = open
    .filter((upload) => upload.id !== exceptUpload)
    .reduce((total, upload) => total + Object.values(upload.pending).reduce((sum, item) => sum + item.size, 0), 0);
  return Number(row?.total ?? 0) + reserved;
}

/** Serializes checks against one space's limit inside a transaction. */
export async function lockSpace(tx: Db, space: Space): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`space:${space.kind}:${space.id}`}))`);
}

export function quotaError(limit: number, space: Space): AppError {
  const mib = Math.floor(limit / MiB);
  return new AppError(
    413,
    'QUOTA_EXCEEDED',
    space.kind === 'team'
      ? {
          en: `The team's storage is full (${mib} MiB). Permanently delete team artifacts it no longer needs, or ask an administrator for more space.`,
          zh: `团队的存储空间已满（${mib} MiB）。请彻底删除团队不再需要的产物，或者请管理员增加空间。`,
        }
      : {
          en: `Your storage is full (${mib} MiB). Permanently delete artifacts you no longer need, then publish again.`,
          zh: `你的存储空间已满（${mib} MiB）。请彻底删除不再需要的产物后再发布。`,
        },
    { limit, space: space.kind },
  );
}

/** Used and limit, for settings pages. */
export async function storageOf(ctx: AppContext, space: Space) {
  return {
    used: await spaceUsage(ctx.db, space, ctx.now()),
    limit: await spaceLimit(ctx, space),
    override: await overrideOf(ctx.db, space),
  };
}

/** An administrator sets (or with null, removes) the limit of one person or team, in MiB. */
export async function setOverride(ctx: AppContext, userId: string, space: Space, storageMb: unknown): Promise<void> {
  if (storageMb === null) {
    await ctx.db
      .delete(quotaOverrides)
      .where(and(eq(quotaOverrides.ownerKind, space.kind), eq(quotaOverrides.ownerId, space.id)));
    return;
  }
  if (typeof storageMb !== 'number' || !Number.isInteger(storageMb) || storageMb < 0 || storageMb > 10_000_000)
    throw invalid('storageMb', 10_000_000);
  await ctx.db
    .insert(quotaOverrides)
    .values({ ownerKind: space.kind, ownerId: space.id, storageMb, updatedBy: userId, updatedAt: ctx.now() })
    .onConflictDoUpdate({
      target: [quotaOverrides.ownerKind, quotaOverrides.ownerId],
      set: { storageMb, updatedBy: userId, updatedAt: ctx.now() },
    });
}

/** The space an artifact's storage counts in. */
export function spaceOfArtifact(artifact: { ownerId: string; teamId: string | null }): Space {
  return artifact.teamId ? { kind: 'team', id: artifact.teamId } : { kind: 'user', id: artifact.ownerId };
}
