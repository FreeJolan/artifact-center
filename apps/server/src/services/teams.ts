// Teams (design phase 2, section 2): shared spaces whose members see and manage the team's artifacts together.
import { AppError, randomId } from '@artifact-center/core';
import {
  artifacts,
  type Database,
  type TeamRole,
  teamInvites,
  teamMembers,
  teams,
  user as userTable,
} from '@artifact-center/db';
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import { requirePublisher } from '../auth/principal';
import { canPublish, normalizeEmail } from '../auth/roles';
import type { AppContext } from '../context';
import { type ArtifactRow, canManage, loadArtifact, notFound, teamRoleOf } from './access';
import { lockSpace, quotaError, type Space, spaceLimit, spaceOfArtifact, spaceUsage, storageOf } from './quotas';

export const TEAM_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
export const MAX_TEAMS_PER_PERSON = 50;
export const MAX_MEMBERS_PER_TEAM = 200;
const ROLES: readonly TeamRole[] = ['admin', 'member', 'viewer'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type TeamRow = typeof teams.$inferSelect;

export function teamMismatch(): AppError {
  return new AppError(409, 'TEAM_MISMATCH', {
    en: 'This artifact belongs to another space. Leave out --team when updating it.',
    zh: '这个产物属于另一个空间。更新时不要指定 --team。',
  });
}

export function teamNotFound(slug: string): AppError {
  return new AppError(404, 'TEAM_NOT_FOUND', {
    en: slug
      ? `There is no team "${slug}" that you can publish to. Run \`teams\` to see your teams.`
      : 'You can no longer publish to this team.',
    zh: slug ? `没有你能发布到的团队「${slug}」。运行 \`teams\` 查看你的团队。` : '你已经不能发布到这个团队了。',
  });
}

function forbidden(): AppError {
  return new AppError(403, 'TEAM_ADMIN_ONLY', {
    en: 'Only team admins can do this.',
    zh: '只有团队管理员能这样做。',
  });
}

export async function teamBySlug(ctx: AppContext, slug: string): Promise<TeamRow | null> {
  const [row] = await ctx.db
    .select()
    .from(teams)
    .where(and(eq(teams.slug, slug), isNull(teams.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** Publishing to a team needs publishing rights on the instance and the member or admin role in the team. */
export async function canPublishTo(ctx: AppContext, teamId: string, principal: Principal): Promise<boolean> {
  if (!canPublish(principal.user.role)) return false;
  const role = await teamRoleOf(ctx, teamId, principal.user.id);
  return role === 'admin' || role === 'member';
}

/** Guests who may not publish on the instance can only view a team. */
function capRole(role: TeamRole, instanceRole: string | null | undefined): TeamRole {
  return canPublish(instanceRole) ? role : 'viewer';
}

/** Narrowing access in a team (someone removed or demoted) invalidates content cookies of all its artifacts. */
async function bumpTeamEpoch(ctx: AppContext, teamId: string): Promise<void> {
  await ctx.db
    .update(artifacts)
    .set({ accessEpoch: sql`${artifacts.accessEpoch} + 1` })
    .where(eq(artifacts.teamId, teamId));
}

async function membership(ctx: AppContext, principal: Principal, slug: string) {
  const team = await teamBySlug(ctx, slug);
  const role = team ? await teamRoleOf(ctx, team.id, principal.user.id) : null;
  if (!team || !role) {
    throw new AppError(404, 'TEAM_NOT_FOUND', {
      en: 'This team does not exist, or you are not in it.',
      zh: '这个团队不存在，或者你不在其中。',
    });
  }
  return { team, role };
}

async function asAdmin(ctx: AppContext, principal: Principal, slug: string) {
  const found = await membership(ctx, principal, slug);
  if (found.role !== 'admin') throw forbidden();
  return found;
}

export async function listMyTeams(ctx: AppContext, principal: Principal) {
  const rows = await ctx.db
    .select({ id: teams.id, slug: teams.slug, name: teams.name, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, principal.user.id), isNull(teams.deletedAt)))
    .orderBy(teams.name);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const members = await ctx.db
    .select({ teamId: teamMembers.teamId, n: count() })
    .from(teamMembers)
    .where(inArray(teamMembers.teamId, ids))
    .groupBy(teamMembers.teamId);
  const items = await ctx.db
    .select({ teamId: artifacts.teamId, n: count() })
    .from(artifacts)
    .where(and(inArray(artifacts.teamId, ids), isNull(artifacts.deletedAt)))
    .groupBy(artifacts.teamId);
  const memberCount = new Map(members.map((row) => [row.teamId, row.n]));
  const artifactCount = new Map(items.map((row) => [row.teamId, row.n]));
  return rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    role: row.role,
    canPublish: canPublish(principal.user.role) && (row.role === 'admin' || row.role === 'member'),
    members: memberCount.get(row.id) ?? 0,
    artifacts: artifactCount.get(row.id) ?? 0,
  }));
}

function teamName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  if (!name || name.length > 80) {
    throw new AppError(400, 'INVALID_TEAM_NAME', {
      en: 'A team name has 1 to 80 characters.',
      zh: '团队名称需要 1 到 80 个字符。',
    });
  }
  return name;
}

export async function createTeam(ctx: AppContext, principal: Principal, body: Record<string, unknown>) {
  requirePublisher(principal);
  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  if (!TEAM_SLUG_RE.test(slug)) {
    throw new AppError(400, 'INVALID_TEAM_SLUG', {
      en: 'A team ID has 3 to 32 lowercase letters, digits and hyphens, and starts and ends with a letter or digit.',
      zh: '团队标识需要 3 到 32 个小写字母、数字或连字符，并以字母或数字开头和结尾。',
    });
  }
  const name = teamName(body.name ?? slug);
  const [mine] = await ctx.db
    .select({ n: count() })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, principal.user.id), isNull(teams.deletedAt)));
  if ((mine?.n ?? 0) >= MAX_TEAMS_PER_PERSON) {
    throw new AppError(409, 'TOO_MANY_TEAMS', {
      en: `You can be in at most ${MAX_TEAMS_PER_PERSON} teams.`,
      zh: `你最多只能加入 ${MAX_TEAMS_PER_PERSON} 个团队。`,
    });
  }
  const id = randomId(16);
  const created = await ctx.db.transaction(async (tx) => {
    const [team] = await tx
      .insert(teams)
      .values({ id, slug, name, createdBy: principal.user.id })
      .onConflictDoNothing()
      .returning();
    if (!team) return null;
    await tx
      .insert(teamMembers)
      .values({ teamId: id, userId: principal.user.id, role: 'admin', addedBy: principal.user.id });
    return team;
  });
  if (!created) {
    throw new AppError(409, 'TEAM_SLUG_TAKEN', {
      en: 'This team ID is taken. Choose another.',
      zh: '这个团队标识已被使用，请换一个。',
    });
  }
  return { slug: created.slug, name: created.name, role: 'admin' as const };
}

export async function getTeam(ctx: AppContext, principal: Principal, slug: string) {
  const { team, role } = await membership(ctx, principal, slug);
  const members = await ctx.db
    .select({
      userId: teamMembers.userId,
      email: userTable.email,
      name: userTable.name,
      image: userTable.image,
      role: teamMembers.role,
      addedAt: teamMembers.addedAt,
    })
    .from(teamMembers)
    .innerJoin(userTable, eq(userTable.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, team.id))
    .orderBy(userTable.email);
  const invites = await ctx.db
    .select({ email: teamInvites.email, role: teamInvites.role, createdAt: teamInvites.createdAt })
    .from(teamInvites)
    .where(eq(teamInvites.teamId, team.id))
    .orderBy(teamInvites.email);
  return {
    slug: team.slug,
    name: team.name,
    role,
    canPublish: canPublish(principal.user.role) && (role === 'admin' || role === 'member'),
    createdAt: team.createdAt.toISOString(),
    toc: team.toc,
    members: members.map((m) => ({ ...m, addedAt: m.addedAt.toISOString() })),
    invites: invites.map((i) => ({ ...i, createdAt: i.createdAt.toISOString() })),
    storage: await storageOf(ctx, { kind: 'team', id: team.id }),
  };
}

/** Renames the team and changes its settings (`toc`: heading navigation in the viewer for its artifacts). */
export async function renameTeam(ctx: AppContext, principal: Principal, slug: string, body: Record<string, unknown>) {
  const { team } = await asAdmin(ctx, principal, slug);
  const patch: Partial<typeof teams.$inferInsert> = {};
  if (body.name !== undefined) patch.name = teamName(body.name);
  if (body.toc !== undefined) {
    if (typeof body.toc !== 'boolean') {
      throw new AppError(400, 'INVALID_SETTINGS', {
        en: 'toc must be true or false.',
        zh: 'toc 必须是 true 或 false。',
      });
    }
    patch.toc = body.toc;
  }
  if (Object.keys(patch).length > 0) await ctx.db.update(teams).set(patch).where(eq(teams.id, team.id));
  return getTeam(ctx, principal, slug);
}

export async function deleteTeam(ctx: AppContext, principal: Principal, slug: string) {
  const { team } = await asAdmin(ctx, principal, slug);
  const [left] = await ctx.db.select({ n: count() }).from(artifacts).where(eq(artifacts.teamId, team.id));
  if ((left?.n ?? 0) > 0) {
    throw new AppError(409, 'TEAM_NOT_EMPTY', {
      en: 'Move or permanently delete the team’s artifacts first, including deleted ones.',
      zh: '请先移走或彻底删除团队的产物，包括已删除的。',
    });
  }
  await ctx.db.transaction(async (tx) => {
    await tx.delete(teamMembers).where(eq(teamMembers.teamId, team.id));
    await tx.delete(teamInvites).where(eq(teamInvites.teamId, team.id));
    await tx.update(teams).set({ deletedAt: ctx.now() }).where(eq(teams.id, team.id));
  });
  return { ok: true as const, deleted: slug };
}

function parseRole(value: unknown): TeamRole {
  if (typeof value === 'string' && (ROLES as readonly string[]).includes(value)) return value as TeamRole;
  throw new AppError(400, 'INVALID_TEAM_ROLE', {
    en: 'A team role is admin, member or viewer.',
    zh: '团队角色只能是 admin、member 或 viewer。',
  });
}

/**
 * Adds people by email. Addresses with an account become members at once; others are invited and join when they sign
 * in (an invited address may sign in). Returns who was added and who was invited.
 */
export async function inviteMembers(
  ctx: AppContext,
  principal: Principal,
  slug: string,
  body: Record<string, unknown>,
) {
  const { team } = await asAdmin(ctx, principal, slug);
  const entries = Array.isArray(body.invite) ? body.invite : [];
  if (entries.length === 0 || entries.length > 50) {
    throw new AppError(400, 'INVALID_INVITES', {
      en: 'Send 1 to 50 people to invite, as { email, role }.',
      zh: '一次邀请 1 到 50 个人，格式为 { email, role }。',
    });
  }
  const people = entries.map((entry) => {
    const email = normalizeEmail(String((entry as Record<string, unknown>)?.email ?? ''));
    if (!EMAIL_RE.test(email) || email.length > 254) {
      throw new AppError(400, 'INVALID_EMAIL', { en: `Not an email address: ${email}`, zh: `不是邮箱地址：${email}` });
    }
    return { email, role: parseRole((entry as Record<string, unknown>)?.role ?? 'member') };
  });
  const [members] = await ctx.db.select({ n: count() }).from(teamMembers).where(eq(teamMembers.teamId, team.id));
  const [invites] = await ctx.db.select({ n: count() }).from(teamInvites).where(eq(teamInvites.teamId, team.id));
  if ((members?.n ?? 0) + (invites?.n ?? 0) + people.length > MAX_MEMBERS_PER_TEAM) {
    throw new AppError(409, 'TEAM_FULL', {
      en: `A team has at most ${MAX_MEMBERS_PER_TEAM} people, invitations included.`,
      zh: `一个团队最多 ${MAX_MEMBERS_PER_TEAM} 人（包括待接受的邀请）。`,
    });
  }
  const added: string[] = [];
  const invited: string[] = [];
  for (const person of people) {
    const [existing] = await ctx.db
      .select({ id: userTable.id, role: userTable.role })
      .from(userTable)
      .where(eq(userTable.email, person.email))
      .limit(1);
    if (existing) {
      const inserted = await ctx.db
        .insert(teamMembers)
        .values({
          teamId: team.id,
          userId: existing.id,
          role: capRole(person.role, existing.role),
          addedBy: principal.user.id,
        })
        .onConflictDoNothing()
        .returning({ userId: teamMembers.userId });
      if (inserted.length > 0) added.push(person.email);
    } else {
      await ctx.db
        .insert(teamInvites)
        .values({ teamId: team.id, email: person.email, role: person.role, invitedBy: principal.user.id })
        .onConflictDoUpdate({ target: [teamInvites.teamId, teamInvites.email], set: { role: person.role } });
      invited.push(person.email);
    }
  }
  return { added, invited, team: await getTeam(ctx, principal, slug) };
}

type Tx = Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];

/**
 * Runs a change to a team's members with the team's row locked, so two admins demoting or removing each other at the
 * same time cannot leave the team without an admin.
 */
function lockedTeam<T>(ctx: AppContext, teamId: string, change: (tx: Tx) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('update');
    return change(tx);
  });
}

async function adminCount(db: Tx | AppContext['db'], teamId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.role, 'admin')));
  return row?.n ?? 0;
}

function lastAdmin(): AppError {
  return new AppError(409, 'LAST_ADMIN', {
    en: 'A team needs at least one admin. Make someone else an admin first.',
    zh: '团队至少需要一位管理员。请先把别人设为管理员。',
  });
}

const RANK: Record<TeamRole, number> = { viewer: 0, member: 1, admin: 2 };

export async function changeRole(
  ctx: AppContext,
  principal: Principal,
  slug: string,
  userId: string,
  body: Record<string, unknown>,
) {
  const { team } = await asAdmin(ctx, principal, slug);
  const [target] = await ctx.db
    .select({ role: teamMembers.role, instanceRole: userTable.role })
    .from(teamMembers)
    .innerJoin(userTable, eq(userTable.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)))
    .limit(1);
  if (!target)
    throw new AppError(404, 'MEMBER_NOT_FOUND', { en: 'This person is not in the team.', zh: '这个人不在团队里。' });
  const role = capRole(parseRole(body.role), target.instanceRole);
  await lockedTeam(ctx, team.id, async (tx) => {
    const [current] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)));
    if (!current) return;
    if (current.role === 'admin' && role !== 'admin' && (await adminCount(tx, team.id)) <= 1) throw lastAdmin();
    await tx
      .update(teamMembers)
      .set({ role })
      .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)));
  });
  if (RANK[role] < RANK[target.role]) await bumpTeamEpoch(ctx, team.id);
  return getTeam(ctx, principal, slug);
}

/** Removes someone; admins remove anyone, and everyone may leave. */
export async function removeMember(ctx: AppContext, principal: Principal, slug: string, userId: string) {
  const { team, role } = await membership(ctx, principal, slug);
  if (userId !== principal.user.id && role !== 'admin') throw forbidden();
  const [target] = await ctx.db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)))
    .limit(1);
  if (!target)
    throw new AppError(404, 'MEMBER_NOT_FOUND', { en: 'This person is not in the team.', zh: '这个人不在团队里。' });
  await lockedTeam(ctx, team.id, async (tx) => {
    const [current] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)));
    if (current?.role === 'admin' && (await adminCount(tx, team.id)) <= 1) throw lastAdmin();
    await tx.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)));
  });
  await bumpTeamEpoch(ctx, team.id);
  return { ok: true as const, removed: userId };
}

export async function revokeInvite(ctx: AppContext, principal: Principal, slug: string, email: string) {
  const { team } = await asAdmin(ctx, principal, slug);
  await ctx.db
    .delete(teamInvites)
    .where(and(eq(teamInvites.teamId, team.id), eq(teamInvites.email, normalizeEmail(email))));
  return getTeam(ctx, principal, slug);
}

/** Turns invitations for this address into memberships (at sign-in). */
export async function acceptInvites(db: Database, userId: string, email: string, instanceRole: string | null) {
  const pending = await db
    .select()
    .from(teamInvites)
    .where(eq(teamInvites.email, normalizeEmail(email)));
  for (const invite of pending) {
    await db
      .insert(teamMembers)
      .values({ teamId: invite.teamId, userId, role: capRole(invite.role, instanceRole), addedBy: invite.invitedBy })
      .onConflictDoNothing();
    await db.delete(teamInvites).where(and(eq(teamInvites.teamId, invite.teamId), eq(teamInvites.email, invite.email)));
  }
  return pending.length;
}

/**
 * Moves an artifact between a personal space and a team. Into a team: the owner of a personal artifact, when they may
 * publish to the team. Back to the owner's personal space: a team admin, or the owner while they manage it as a team
 * member. A team artifact never moves straight to another team.
 */
export async function moveArtifact(ctx: AppContext, principal: Principal, id: string, body: Record<string, unknown>) {
  const artifact: ArtifactRow | null = await loadArtifact(ctx, id);
  if (!artifact || artifact.deletedAt || artifact.blockedAt || !(await canManage(ctx, artifact, principal.user))) {
    throw notFound();
  }
  let teamId: string | null = null;
  if (body.team !== null) {
    if (typeof body.team !== 'string') throw teamNotFound('');
    const team = await teamBySlug(ctx, body.team);
    if (!team || !(await canPublishTo(ctx, team.id, principal))) throw teamNotFound(body.team);
    if (team.id === artifact.teamId) return { ok: true as const, moved: false };
    if (artifact.teamId) {
      throw new AppError(409, 'MOVE_BETWEEN_TEAMS', {
        en: 'A team artifact moves only to its owner’s personal space. Move it there first.',
        zh: '团队产物只能移回发布者的个人空间，请先移回个人空间。',
      });
    }
    if (artifact.ownerId !== principal.user.id) throw forbidden();
    teamId = team.id;
  } else if (artifact.teamId && artifact.ownerId !== principal.user.id) {
    if ((await teamRoleOf(ctx, artifact.teamId, principal.user.id)) !== 'admin') throw forbidden();
  }
  if (teamId === artifact.teamId) return { ok: true as const, moved: false };
  // Its bytes move too: the destination needs room for them. Both spaces are locked (in a fixed order, so two moves
  // cannot wait on each other), then the artifact's row, so a version completing meanwhile is counted.
  const destination: Space = teamId ? { kind: 'team', id: teamId } : { kind: 'user', id: artifact.ownerId };
  const source = spaceOfArtifact(artifact);
  await ctx.db.transaction(async (tx) => {
    const spaces = [source, destination].sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
    for (const space of spaces) await lockSpace(tx, space);
    const [current] = await tx
      .select({ storageBytes: artifacts.storageBytes })
      .from(artifacts)
      .where(eq(artifacts.id, artifact.id))
      .for('update');
    const limit = await spaceLimit(ctx, destination, tx);
    if ((await spaceUsage(tx, destination, ctx.now())) + (current?.storageBytes ?? 0) > limit) {
      throw quotaError(limit, destination);
    }
    await tx
      .update(artifacts)
      .set({ teamId, accessEpoch: sql`${artifacts.accessEpoch} + 1`, updatedAt: ctx.now() })
      .where(eq(artifacts.id, artifact.id));
  });
  return { ok: true as const, moved: true };
}
