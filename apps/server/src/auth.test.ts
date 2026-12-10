import { cliLogins, session } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import { APP, cliToken, createHarness, type Harness, signIn } from './testing';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});

afterAll(async () => {
  await h?.close();
});

const me = async (headers: Record<string, string>) =>
  (await (await h.fetch(`${APP}/api/v1/me`, { headers })).json()) as any;

describe('sign-in', () => {
  it('gives administrators and allowlisted domains their roles', async () => {
    const admin = await signIn(h, 'Admin@Example.com');
    expect((await me({ cookie: admin })).user).toMatchObject({ email: 'admin@example.com', role: 'admin' });
    const member = await signIn(h, 'dev@team.example');
    expect((await me({ cookie: member })).user).toMatchObject({ role: 'member' });
  });

  it('sends no email to addresses that may not sign in', async () => {
    const before = h.emails.length;
    const res = await h.fetch(`${APP}/api/auth/sign-in/magic-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: APP },
      body: JSON.stringify({ email: 'stranger@elsewhere.example', callbackURL: '/' }),
    });
    expect(res.ok).toBe(true);
    expect(h.emails.length).toBe(before);
  });

  it('signs the CLI in through the device flow', async () => {
    const web = await signIn(h, 'cli@team.example');
    const token = await cliToken(h, web);
    const result = await me({ authorization: `Bearer ${token}` });
    expect(result.user.email).toBe('cli@team.example');
    expect(result.via).toBe('cli');
    const sessions = (await (await h.fetch(`${APP}/api/v1/sessions`, { headers: { cookie: web } })).json()) as any;
    expect(sessions.sessions.some((s: any) => s.kind === 'cli' && s.hostname === 'test-host')).toBe(true);
    const logout = await h.fetch(`${APP}/api/v1/cli/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.ok).toBe(true);
    expect((await me({ authorization: `Bearer ${token}` })).user).toBeNull();
  });
});

describe('sessions', () => {
  it('are deleted with their sign-in details once they expire', async () => {
    const web = await signIn(h, 'expiring@team.example');
    await cliToken(h, web);
    const userId = (await me({ cookie: web })).user.id;
    const mine = () => h.ctx.db.select({ id: session.id }).from(session).where(eq(session.userId, userId));
    expect(await mine()).toHaveLength(2);
    expect(await h.ctx.db.select().from(cliLogins).where(eq(cliLogins.userId, userId))).toHaveLength(1);

    await runHourlyCleanup(h.ctx);
    expect(await mine()).toHaveLength(2);
    await h.ctx.db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.userId, userId));
    const cleaned = await runHourlyCleanup(h.ctx);
    expect(cleaned).toMatchObject({ sessions: 2, cliLogins: 1 });
    expect(await mine()).toEqual([]);
    expect(await h.ctx.db.select().from(cliLogins).where(eq(cliLogins.userId, userId))).toEqual([]);
  });
});
