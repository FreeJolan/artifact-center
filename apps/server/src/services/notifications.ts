// Notifications (design phase 2, section 4): in the app, by email, and to webhooks.
import { randomBytes } from 'node:crypto';
import { AppError, randomId } from '@artifact-center/core';
import {
  type EmailPreferences,
  type NotificationKind,
  notificationSettings,
  notifications,
  teamMembers,
  teams,
  user as userTable,
  type WebhookFormat,
  webhooks,
} from '@artifact-center/db';
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import { normalizeEmail } from '../auth/roles';
import type { AppContext } from '../context';
import type { EmailMessage } from '../lib/email';
import { checkWebhookUrl, feishuSign, postWebhook, signature, WebhookError } from '../lib/webhook';
import { type ArtifactRow, artifactLinks, canRead, loadArtifact } from './access';
import { IMAGE_PATH_PREFIX, imageIdsIn } from './comment-images';

export const EMAIL_DEFAULTS: EmailPreferences = {
  'share.added': true,
  'comment.created': false,
  'comment.replied': true,
  'team.invited': true,
  'cleanup.trashed': true,
};
const KINDS = Object.keys(EMAIL_DEFAULTS) as NotificationKind[];
const EMAIL_GAP_MS = 10 * 60_000;
const KEEP_DAYS = 90;
/** Emails to addresses without an account that one person may cause in a day (sharing, invitations). */
const OUTSIDE_EMAILS_PER_DAY = 50;
const FORMATS: WebhookFormat[] = ['json', 'slack', 'feishu'];

export interface NotifyEvent {
  kind: NotificationKind;
  /** Who did it; null for the instance itself (cleanup). */
  actor: { id: string; name: string; email: string } | null;
  artifact?: ArtifactRow;
  team?: { id: string; slug: string; name: string };
  comment?: { id: string; body: string; quote?: string | null };
  /** People to tell, by user ID. */
  userIds?: string[];
  /** People to tell by address; addresses without an account get an email for shares and team invitations. */
  emails?: string[];
  /** More for the message (cleanup: how many, after how many days, which titles, where to restore them). */
  extra?: Data;
}

type Data = Record<string, string | number | null>;

function excerpt(text: string, max = 280): string {
  // Images in comments become a word: the excerpt is plain text, and image addresses need a sign-in anyway.
  const flat = text
    .replace(/!\[[^\]]*\]\([^)]*\/api\/v1\/comment-images\/[0-9a-z]+[^)]*\)/gi, '[image]')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** One line in English and one in Chinese, for emails and webhooks (the recipient's language is not known). */
function describe(kind: NotificationKind, data: Data): { en: string; zh: string } {
  const actor = String(data.actor ?? '');
  const title = String(data.title ?? '');
  const team = String(data.team ?? '');
  switch (kind) {
    case 'share.added':
      return { en: `${actor} shared “${title}” with you`, zh: `${actor} 与你分享了「${title}」` };
    case 'comment.created':
      return { en: `${actor} commented on “${title}”`, zh: `${actor} 评论了「${title}」` };
    case 'comment.replied':
      return { en: `${actor} replied in a thread on “${title}”`, zh: `${actor} 回复了「${title}」上的讨论` };
    case 'team.invited':
      return { en: `${actor} added you to the team ${team}`, zh: `${actor} 把你加入了团队 ${team}` };
    case 'cleanup.trashed':
      return {
        en: `Moved to the trash after ${data.days} days without a view: ${data.titles}`,
        zh: `超过 ${data.days} 天没人打开，已移到回收站：${data.titles}`,
      };
  }
}

function emailFor(to: string, items: { kind: NotificationKind; data: Data }[], host: string): EmailMessage {
  const lines = items.map(({ kind, data }) => ({ ...describe(kind, data), data }));
  const subject =
    items.length === 1
      ? `${lines[0]!.en} · ${lines[0]!.zh}`
      : `${items.length} new notifications on Artifact Center · ${items.length} 条新通知`;
  const text = [
    ...lines.flatMap(({ en, zh, data }) => [
      en,
      zh,
      ...(data.quote ? [`> ${data.quote}`] : []),
      ...(data.excerpt ? [String(data.excerpt)] : []),
      String(data.url ?? ''),
      '',
    ]),
    `Change which emails you get in the settings of Artifact Center at ${host}. 可以在 ${host} 上 Artifact Center 的设置里调整邮件通知。`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;line-height:1.6;color:#1c2320">
${lines
  .map(
    ({ en, zh, data }) => `<div style="margin:0 0 18px">
<p style="margin:0;font-weight:600">${escapeHtml(en)}</p><p style="margin:0;color:#5a6560">${escapeHtml(zh)}</p>
${data.quote ? `<blockquote style="margin:6px 0;padding:2px 10px;border-left:3px solid #facc15;color:#5a6560">${escapeHtml(String(data.quote))}</blockquote>` : ''}
${data.excerpt ? `<p style="margin:6px 0">${escapeHtml(String(data.excerpt))}</p>` : ''}
${data.url ? `<p style="margin:6px 0"><a href="${escapeHtml(String(data.url))}" style="color:#0e6a5a">Open · 打开</a></p>` : ''}
</div>`,
  )
  .join('\n')}
<p style="color:#5a6560;font-size:13px">Change which emails you get in the settings of Artifact Center at ${escapeHtml(host)}. 可以在 ${escapeHtml(host)} 上 Artifact Center 的设置里调整邮件通知。</p>
</body></html>`;
  return { to, subject, text, html };
}

async function preferencesOf(ctx: AppContext, userIds: string[]): Promise<Map<string, EmailPreferences>> {
  if (userIds.length === 0) return new Map();
  const rows = await ctx.db
    .select({ userId: notificationSettings.userId, email: notificationSettings.email })
    .from(notificationSettings)
    .where(inArray(notificationSettings.userId, userIds));
  const stored = new Map(rows.map((row) => [row.userId, row.email]));
  return new Map(userIds.map((id) => [id, { ...EMAIL_DEFAULTS, ...(stored.get(id) ?? {}) }]));
}

/**
 * Who hears about a new thread: the owner of a personal artifact; for a team artifact, its publisher and the team's
 * members and admins who asked for emails about comments (in-app notifications follow the same choice, so a busy team
 * does not flood everyone's inbox). People who cannot read the artifact are dropped later, in {@link notify}.
 */
export async function threadWatchers(ctx: AppContext, artifact: ArtifactRow): Promise<string[]> {
  if (!artifact.teamId) return [artifact.ownerId];
  const managers = await ctx.db
    .select({ id: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, artifact.teamId), inArray(teamMembers.role, ['admin', 'member'])));
  const prefs = await preferencesOf(
    ctx,
    managers.map((row) => row.id),
  );
  return [artifact.ownerId, ...managers.map((row) => row.id).filter((id) => prefs.get(id)?.['comment.created'])];
}

/** Keeps the people who can still read the artifact (a share removed, a team left, a link artifact made private). */
async function readersOf(ctx: AppContext, artifact: ArtifactRow, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const people = await ctx.db
    .select({ id: userTable.id, email: userTable.email })
    .from(userTable)
    .where(inArray(userTable.id, userIds));
  const kept: string[] = [];
  for (const person of people) if (await canRead(ctx, artifact, person, null)) kept.push(person.id);
  return kept;
}

/** Records an event for everyone it concerns and delivers emails and webhooks after the response. */
export async function notify(ctx: AppContext, event: NotifyEvent): Promise<void> {
  // Events on a team's artifact say which team it is in.
  if (event.artifact?.teamId && !event.team) {
    const [team] = await ctx.db
      .select({ id: teams.id, slug: teams.slug, name: teams.name })
      .from(teams)
      .where(eq(teams.id, event.artifact.teamId));
    if (team) event = { ...event, team };
  }
  const ids = new Set(event.userIds ?? []);
  const outside: string[] = [];
  if (event.emails?.length) {
    const addresses = [...new Set(event.emails.map(normalizeEmail))];
    const found = await ctx.db
      .select({ id: userTable.id, email: userTable.email })
      .from(userTable)
      .where(inArray(userTable.email, addresses));
    for (const row of found) ids.add(row.id);
    const known = new Set(found.map((row) => row.email));
    if (event.kind === 'share.added' || event.kind === 'team.invited') {
      outside.push(...addresses.filter((address) => !known.has(address) && address !== event.actor?.email));
    }
  }
  if (event.actor) ids.delete(event.actor.id);
  const recipients = event.artifact ? await readersOf(ctx, event.artifact, [...ids]) : [...ids];
  const links = event.artifact ? artifactLinks(ctx, event.artifact.id, event.artifact.latestVersion) : null;
  const data: Data = {
    actor: event.actor ? event.actor.name || event.actor.email : 'Artifact Center',
    title: event.artifact?.title ?? null,
    team: event.team?.name ?? null,
    teamSlug: event.team?.slug ?? null,
    quote: event.comment?.quote ? excerpt(event.comment.quote, 160) : null,
    excerpt: event.comment ? excerpt(event.comment.body) : null,
    url: links ? links.viewUrl : event.team ? `${ctx.config.appUrl}/teams/${event.team.slug}` : ctx.config.appUrl,
    ...event.extra,
  };
  const base = {
    kind: event.kind,
    artifactId: event.artifact?.id ?? null,
    commentId: event.comment?.id ?? null,
    teamId: event.team?.id ?? null,
    actorId: event.actor?.id ?? null,
    data,
  };
  const prefs = await preferencesOf(ctx, recipients);
  const canEmail = ctx.sendEmail !== null;
  if (recipients.length > 0) {
    await ctx.db.insert(notifications).values(
      recipients.map((userId) => ({
        ...base,
        id: randomId(16),
        userId,
        emailPending: canEmail && prefs.get(userId)![event.kind],
      })),
    );
  }

  // Addresses without an account: an email now, within a daily limit per person.
  let outsideToSend: string[] = [];
  if (outside.length && canEmail && event.actor) {
    const [sent] = await ctx.db
      .select({ n: count() })
      .from(notifications)
      .where(
        and(
          eq(notifications.actorId, event.actor!.id),
          isNotNull(notifications.email),
          gt(notifications.createdAt, new Date(ctx.now().getTime() - 86_400_000)),
        ),
      );
    outsideToSend = outside.slice(0, Math.max(0, OUTSIDE_EMAILS_PER_DAY - (sent?.n ?? 0)));
    if (outsideToSend.length) {
      await ctx.db
        .insert(notifications)
        .values(outsideToSend.map((email) => ({ ...base, id: randomId(16), email, emailedAt: ctx.now() })));
    }
  }

  ctx.defer(
    (async () => {
      for (const email of outsideToSend) {
        await ctx.sendEmail!(emailFor(email, [{ kind: event.kind, data }], ctx.config.appHost)).catch((error) =>
          console.error('[notify] email failed', error),
        );
      }
      for (const userId of recipients) {
        if (prefs.get(userId)![event.kind]) await sendPending(ctx, userId, false);
      }
      await deliverWebhooks(ctx, event, data, recipients);
    })(),
  );
}

/**
 * Emails someone their pending notifications, unless they were emailed less than ten minutes ago (then the next
 * email or the hourly digest takes them). `force` ignores that gap (the digest).
 */
export async function sendPending(ctx: AppContext, userId: string, force: boolean): Promise<number> {
  if (!ctx.sendEmail) return 0;
  const [settings] = await ctx.db
    .select({ lastEmailAt: notificationSettings.lastEmailAt })
    .from(notificationSettings)
    .where(eq(notificationSettings.userId, userId))
    .limit(1);
  const now = ctx.now();
  if (!force && settings?.lastEmailAt && now.getTime() - settings.lastEmailAt.getTime() < EMAIL_GAP_MS) return 0;
  const pending = await ctx.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.emailPending, true)))
    .orderBy(notifications.createdAt)
    .limit(50);
  if (pending.length === 0) return 0;
  const [person] = await ctx.db
    .select({ email: userTable.email, disabledAt: userTable.disabledAt })
    .from(userTable)
    .where(eq(userTable.id, userId));
  const ids = pending.map((row) => row.id);
  // Claim them first, so a concurrent sender does not send them again.
  const claimed = await ctx.db
    .update(notifications)
    .set({ emailPending: false, emailedAt: now })
    .where(and(inArray(notifications.id, ids), eq(notifications.emailPending, true)))
    .returning({ id: notifications.id });
  if (claimed.length === 0 || !person || person.disabledAt) return 0;
  // Only what they can still read when the email goes out.
  const items = [];
  const readable = new Map<string, boolean>();
  for (const row of pending.filter((candidate) => claimed.some((c) => c.id === candidate.id))) {
    if (row.artifactId && !readable.has(row.artifactId)) {
      const artifact = await loadArtifact(ctx, row.artifactId);
      readable.set(
        row.artifactId,
        Boolean(artifact) && (await canRead(ctx, artifact!, { id: userId, email: person.email }, null)),
      );
    }
    if (!row.artifactId || readable.get(row.artifactId)) items.push(row);
  }
  if (items.length === 0) return 0;
  await ctx.db
    .insert(notificationSettings)
    .values({ userId, lastEmailAt: now })
    .onConflictDoUpdate({ target: notificationSettings.userId, set: { lastEmailAt: now } });
  try {
    await ctx.sendEmail(emailFor(person.email, items, ctx.config.appHost));
  } catch (error) {
    // Put them back for the next email or the digest, and free the ten-minute slot.
    await ctx.db
      .update(notifications)
      .set({ emailPending: true, emailedAt: null })
      .where(
        inArray(
          notifications.id,
          items.map((row) => row.id),
        ),
      );
    await ctx.db
      .update(notificationSettings)
      .set({ lastEmailAt: settings?.lastEmailAt ?? null })
      .where(eq(notificationSettings.userId, userId));
    throw error;
  }
  return items.length;
}

/** Hourly: the digest of what is still pending, and removing notifications older than 90 days. */
export async function runNotificationDigest(ctx: AppContext): Promise<{ emailed: number; removed: number }> {
  const cutoff = new Date(ctx.now().getTime() - EMAIL_GAP_MS);
  const users = await ctx.db
    .selectDistinct({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(eq(notifications.emailPending, true), lt(notifications.createdAt, cutoff), isNotNull(notifications.userId)),
    )
    .limit(500);
  let emailed = 0;
  for (const { userId } of users) {
    try {
      emailed += await sendPending(ctx, userId!, true);
    } catch (error) {
      console.error('[digest] email failed', error);
    }
  }
  const removed = await ctx.db
    .delete(notifications)
    .where(lt(notifications.createdAt, new Date(ctx.now().getTime() - KEEP_DAYS * 86_400_000)))
    .returning({ id: notifications.id });
  return { emailed, removed: removed.length };
}

// ---------- Webhooks ----------

/** Slack reads `<…>` as links and mentions (`<!channel>`), and `&` as the start of an entity. */
function slackText(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
}

/** Feishu text messages read tags such as `<at user_id="all">`: a zero-width space after `<` keeps them as text. */
function feishuText(text: string): string {
  return text.replace(/<(?=[\s/a-z])/gi, '<\u200b');
}

function webhookBody(format: WebhookFormat, event: NotifyEvent, data: Data, secret: string | null, ctx: AppContext) {
  const line = describe(event.kind, data);
  // What people wrote (names, titles, comments) is escaped for chat apps; the link is ours.
  const written = [line.en, data.quote ? `> ${data.quote}` : null, data.excerpt].filter(Boolean).join('\n');
  const timestamp = String(Math.floor(ctx.now().getTime() / 1000));
  if (format === 'slack') return { body: JSON.stringify({ text: `${slackText(written)}\n${data.url}` }), headers: {} };
  if (format === 'feishu') {
    const text = `${feishuText(written)}\n${data.url}`;
    const payload: Record<string, unknown> = { msg_type: 'text', content: { text } };
    if (secret) Object.assign(payload, { timestamp, sign: feishuSign(secret, timestamp) });
    return { body: JSON.stringify(payload), headers: {} };
  }
  const body = JSON.stringify({
    event: event.kind,
    occurredAt: ctx.now().toISOString(),
    actor: event.actor ? { name: event.actor.name, email: event.actor.email } : null,
    artifact: event.artifact ? { id: event.artifact.id, title: event.artifact.title, url: data.url } : null,
    team: event.team ? { slug: event.team.slug, name: event.team.name } : null,
    comment: event.comment
      ? {
          id: event.comment.id,
          // Images as full addresses (they open for people who can read the artifact, after signing in).
          body: event.comment.body.split(IMAGE_PATH_PREFIX).join(`${ctx.config.appUrl}${IMAGE_PATH_PREFIX}`),
          images: imageIdsIn(event.comment.body).map((id) => `${ctx.config.appUrl}${IMAGE_PATH_PREFIX}${id}`),
          quote: event.comment.quote ?? null,
          url: data.url,
        }
      : null,
    text: line.en,
  });
  const headers: Record<string, string> = {
    'x-artifact-center-event': event.kind,
    'x-artifact-center-timestamp': timestamp,
  };
  if (secret) headers['x-artifact-center-signature'] = signature(secret, timestamp, body);
  return { body, headers };
}

async function send(ctx: AppContext, hook: typeof webhooks.$inferSelect, event: NotifyEvent, data: Data) {
  const { body, headers } = webhookBody(hook.format, event, data, hook.secret, ctx);
  let status: string;
  try {
    const code = await postWebhook(hook.url, body, headers, ctx.config.allowPrivateWebhooks);
    status = code >= 200 && code < 300 ? `ok ${code}` : `error ${code}`;
  } catch (error) {
    status = `error ${error instanceof WebhookError ? error.message : (error as Error).message}`.slice(0, 200);
  }
  await ctx.db.update(webhooks).set({ lastStatus: status, lastAt: ctx.now() }).where(eq(webhooks.id, hook.id));
  return status;
}

async function deliverWebhooks(ctx: AppContext, event: NotifyEvent, data: Data, recipients: string[]) {
  const hooks = [];
  if (recipients.length) {
    hooks.push(
      ...(await ctx.db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.ownerKind, 'user'), inArray(webhooks.ownerId, recipients)))),
    );
  }
  // A team's webhook hears about comments on the team's artifacts.
  if (event.artifact?.teamId && event.kind.startsWith('comment.')) {
    hooks.push(
      ...(await ctx.db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.ownerKind, 'team'), eq(webhooks.ownerId, event.artifact.teamId)))),
    );
  }
  // Each webhook on its own: a slow one does not hold up the others.
  await Promise.allSettled(hooks.map((hook) => send(ctx, hook, event, data)));
}

function webhookView(hook: typeof webhooks.$inferSelect | undefined) {
  return hook
    ? {
        url: hook.url,
        format: hook.format,
        hasSecret: Boolean(hook.secret),
        lastStatus: hook.lastStatus,
        lastAt: hook.lastAt ? hook.lastAt.toISOString() : null,
      }
    : null;
}

export async function getWebhook(ctx: AppContext, ownerKind: 'user' | 'team', ownerId: string) {
  const [hook] = await ctx.db
    .select()
    .from(webhooks)
    .where(and(eq(webhooks.ownerKind, ownerKind), eq(webhooks.ownerId, ownerId)))
    .limit(1);
  return hook;
}

/** Sets (or with `null`, removes) a webhook. A new secret is made unless one is given; it is returned once. */
export async function setWebhook(
  ctx: AppContext,
  ownerKind: 'user' | 'team',
  ownerId: string,
  value: Record<string, unknown> | null,
) {
  if (value === null) {
    await ctx.db.delete(webhooks).where(and(eq(webhooks.ownerKind, ownerKind), eq(webhooks.ownerId, ownerId)));
    return { webhook: null, secret: null };
  }
  let url: string;
  try {
    url = checkWebhookUrl(value.url, ctx.config.allowPrivateWebhooks);
  } catch (error) {
    throw new AppError(400, 'INVALID_WEBHOOK', {
      en: (error as Error).message,
      zh: `Webhook 地址无效：${(error as Error).message}`,
    });
  }
  const format = (value.format ?? 'json') as WebhookFormat;
  if (!FORMATS.includes(format)) {
    throw new AppError(400, 'INVALID_WEBHOOK', {
      en: 'format is json, slack or feishu.',
      zh: 'format 只能是 json、slack 或 feishu。',
    });
  }
  const existing = await getWebhook(ctx, ownerKind, ownerId);
  let secret: string | null = existing?.secret ?? null;
  let created: string | null = null;
  if (typeof value.secret === 'string') secret = value.secret.trim().slice(0, 200) || null;
  else if (!secret && format !== 'slack') {
    created = randomBytes(24).toString('base64url');
    secret = created;
  }
  if (existing) {
    await ctx.db
      .update(webhooks)
      .set({ url, format, secret, lastStatus: null, lastAt: null })
      .where(eq(webhooks.id, existing.id));
  } else {
    await ctx.db.insert(webhooks).values({ id: randomId(16), ownerKind, ownerId, url, format, secret });
  }
  return { webhook: webhookView(await getWebhook(ctx, ownerKind, ownerId)), secret: created };
}

export async function testWebhook(ctx: AppContext, principal: Principal, ownerKind: 'user' | 'team', ownerId: string) {
  const hook = await getWebhook(ctx, ownerKind, ownerId);
  if (!hook) throw new AppError(404, 'NO_WEBHOOK', { en: 'Set a webhook first.', zh: '请先设置 Webhook。' });
  const event: NotifyEvent = {
    kind: 'comment.created',
    actor: { id: principal.user.id, name: principal.user.name, email: principal.user.email },
    comment: { id: 'test', body: 'This is a test from Artifact Center. 这是一条测试消息。', quote: null },
  };
  const data: Data = {
    actor: principal.user.name || principal.user.email,
    title: 'Webhook test',
    team: null,
    teamSlug: null,
    quote: null,
    excerpt: event.comment!.body,
    url: ctx.config.appUrl,
  };
  const status = await send(ctx, hook, event, data);
  return { ok: status.startsWith('ok'), status, webhook: webhookView(await getWebhook(ctx, ownerKind, ownerId)) };
}

// ---------- The inbox and settings ----------

export async function listNotifications(ctx: AppContext, principal: Principal, before?: string) {
  const cursor = before ? new Date(before) : null;
  const rows = await ctx.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, principal.user.id),
        cursor && !Number.isNaN(cursor.getTime()) ? lt(notifications.createdAt, cursor) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(51);
  const page = rows.slice(0, 50);
  return {
    notifications: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      artifactId: row.artifactId,
      commentId: row.commentId,
      data: row.data,
      text: describe(row.kind, row.data),
      createdAt: row.createdAt.toISOString(),
      read: Boolean(row.readAt),
    })),
    unread: await unreadCount(ctx, principal),
    next: rows.length > 50 ? page[page.length - 1]!.createdAt.toISOString() : null,
  };
}

export async function unreadCount(ctx: AppContext, principal: Principal): Promise<number> {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, principal.user.id), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export async function markRead(ctx: AppContext, principal: Principal, body: Record<string, unknown>) {
  const ids = Array.isArray(body.ids)
    ? body.ids.filter((id): id is string => typeof id === 'string').slice(0, 200)
    : [];
  await ctx.db
    .update(notifications)
    .set({ readAt: ctx.now() })
    .where(
      and(
        eq(notifications.userId, principal.user.id),
        isNull(notifications.readAt),
        body.all === true ? undefined : inArray(notifications.id, ids.length ? ids : ['']),
      ),
    );
  return { ok: true as const, unread: await unreadCount(ctx, principal) };
}

export async function getSettings(ctx: AppContext, principal: Principal) {
  const prefs = (await preferencesOf(ctx, [principal.user.id])).get(principal.user.id)!;
  return {
    email: prefs,
    emailAvailable: ctx.sendEmail !== null,
    webhook: webhookView(await getWebhook(ctx, 'user', principal.user.id)),
  };
}

export async function updateSettings(ctx: AppContext, principal: Principal, body: Record<string, unknown>) {
  let secret: string | null = null;
  if (body.email && typeof body.email === 'object') {
    const next: Partial<EmailPreferences> = {};
    for (const kind of KINDS) {
      const value = (body.email as Record<string, unknown>)[kind];
      if (typeof value === 'boolean') next[kind] = value;
    }
    const [current] = await ctx.db
      .select({ email: notificationSettings.email })
      .from(notificationSettings)
      .where(eq(notificationSettings.userId, principal.user.id));
    const email = { ...(current?.email ?? {}), ...next };
    await ctx.db
      .insert(notificationSettings)
      .values({ userId: principal.user.id, email })
      .onConflictDoUpdate({ target: notificationSettings.userId, set: { email } });
  }
  if (body.webhook !== undefined) {
    secret = (await setWebhook(ctx, 'user', principal.user.id, body.webhook as Record<string, unknown> | null)).secret;
  }
  return { ...(await getSettings(ctx, principal)), secret };
}
