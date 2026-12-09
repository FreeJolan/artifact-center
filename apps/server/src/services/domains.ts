// Custom domains (design "later", section 4): a domain someone controls serves one public artifact. Control is proved
// with a TXT record; the domain must also point at the instance (a CNAME to CUSTOM_DOMAIN_TARGET, or the same
// addresses). On Vercel the app adds the domain to its project, which issues the certificate.
import { randomBytes } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { AppError } from '@artifact-center/core';
import { customDomains } from '@artifact-center/db';
import { and, eq } from 'drizzle-orm';
import type { Principal } from '../auth/principal';
import type { AppContext } from '../context';
import { type ArtifactRow, loadArtifact, loadManaged } from './access';

const MAX_PER_ARTIFACT = 5;
const CACHE_MS = 60_000;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** DNS lookups, replaceable in tests. Each returns [] when there is no such record. */
export interface Resolver {
  txt(name: string): Promise<string[]>;
  cname(name: string): Promise<string[]>;
  addresses(name: string): Promise<string[]>;
}

const none = () => [] as string[];
let resolver: Resolver = {
  txt: (name) => dns.resolveTxt(name).then((rows) => rows.map((parts) => parts.join('')), none),
  cname: (name) => dns.resolveCname(name).catch(none),
  addresses: async (name) => [...(await dns.resolve4(name).catch(none)), ...(await dns.resolve6(name).catch(none))],
};

export function useResolver(next: Resolver): void {
  resolver = next;
}

function disabled(): AppError {
  return new AppError(404, 'CUSTOM_DOMAINS_OFF', {
    en: 'Custom domains are not turned on for this instance.',
    zh: '这个实例没有开启自定义域名。',
  });
}

function invalid(domain: string): AppError {
  return new AppError(400, 'INVALID_DOMAIN', {
    en: `${domain} is not a domain you can connect. Use a host name like docs.example.com.`,
    zh: `${domain} 不能用作自定义域名。请使用类似 docs.example.com 的域名。`,
  });
}

/** The TXT record that proves control of a domain. */
export function verificationRecord(domain: string, token: string) {
  return { name: `_artifact-center.${domain}`, value: `artifact-center-verify=${token}` };
}

function view(ctx: AppContext, row: typeof customDomains.$inferSelect) {
  return {
    domain: row.domain,
    status: row.status,
    lastError: row.lastError,
    checkedAt: row.checkedAt ? row.checkedAt.toISOString() : null,
    url: `https://${row.domain}/`,
    records: {
      route: { type: 'CNAME', name: row.domain, value: ctx.config.customDomains?.target ?? '' },
      verify: { type: 'TXT', ...verificationRecord(row.domain, row.token) },
    },
  };
}

export function normalizeDomain(ctx: AppContext, value: unknown): string {
  const domain = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
  const reserved = [ctx.config.appHost.split(':')[0]!, ctx.config.filesDomain.split(':')[0]!];
  if (
    !DOMAIN_RE.test(domain) ||
    isIP(domain) ||
    reserved.some((host) => domain === host || domain.endsWith(`.${host}`))
  ) {
    throw invalid(domain || String(value ?? ''));
  }
  return domain;
}

export async function listDomains(ctx: AppContext, principal: Principal, artifactId: string) {
  if (!ctx.config.customDomains) return { ok: true as const, enabled: false, domains: [] };
  const artifact = await loadManaged(ctx, artifactId, principal, { allowDeleted: true });
  const rows = await ctx.db.select().from(customDomains).where(eq(customDomains.artifactId, artifact.id));
  return {
    ok: true as const,
    enabled: true,
    target: ctx.config.customDomains.target,
    domains: rows.map((row) => view(ctx, row)),
  };
}

export async function addDomain(ctx: AppContext, principal: Principal, artifactId: string, value: unknown) {
  if (!ctx.config.customDomains) throw disabled();
  const artifact = await loadManaged(ctx, artifactId, principal);
  if (artifact.visibility !== 'link') {
    throw new AppError(409, 'DOMAIN_NEEDS_PUBLIC', {
      en: 'Only artifacts anyone with the link can open can have a custom domain.',
      zh: '只有“知道链接的任何人可访问”的产物才能绑定自定义域名。',
    });
  }
  const domain = normalizeDomain(ctx, value);
  const existing = await ctx.db.select().from(customDomains).where(eq(customDomains.artifactId, artifact.id));
  if (existing.length >= MAX_PER_ARTIFACT) {
    throw new AppError(409, 'TOO_MANY_DOMAINS', {
      en: `An artifact has at most ${MAX_PER_ARTIFACT} custom domains.`,
      zh: `一个产物最多绑定 ${MAX_PER_ARTIFACT} 个自定义域名。`,
    });
  }
  const inserted = await ctx.db
    .insert(customDomains)
    .values({
      domain,
      artifactId: artifact.id,
      token: randomBytes(18).toString('base64url'),
      createdBy: principal.user.id,
      createdAt: ctx.now(),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) {
    throw new AppError(409, 'DOMAIN_TAKEN', {
      en: `${domain} is already connected to an artifact.`,
      zh: `${domain} 已经绑定了一个产物。`,
    });
  }
  return { ok: true as const, domain: view(ctx, inserted[0]!) };
}

async function managedDomain(ctx: AppContext, principal: Principal, domain: string) {
  const [row] = await ctx.db.select().from(customDomains).where(eq(customDomains.domain, domain)).limit(1);
  if (!row) throw new AppError(404, 'DOMAIN_NOT_FOUND', { en: 'No such domain.', zh: '没有这个域名。' });
  await loadManaged(ctx, row.artifactId, principal, { allowDeleted: true });
  return row;
}

async function vercelRequest(ctx: AppContext, method: string, path: string, body?: unknown) {
  const { vercel } = ctx.config;
  if (!vercel) return null;
  const query = vercel.teamId ? `?teamId=${encodeURIComponent(vercel.teamId)}` : '';
  return fetch(`https://api.vercel.com${path}${query}`, {
    method,
    headers: { authorization: `Bearer ${vercel.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

/** Looks the DNS up; when control and routing check out, the domain becomes active (and is added on Vercel). */
export async function checkDomain(ctx: AppContext, principal: Principal, value: string) {
  if (!ctx.config.customDomains) throw disabled();
  const row = await managedDomain(ctx, principal, normalizeDomain(ctx, value));
  const target = ctx.config.customDomains.target;
  const expected = verificationRecord(row.domain, row.token);
  const problems: string[] = [];
  if (!(await resolver.txt(expected.name)).includes(expected.value)) {
    problems.push(`TXT record ${expected.name} is missing or different`);
  }
  const cnames = (await resolver.cname(row.domain)).map((name) => name.toLowerCase().replace(/\.$/, ''));
  if (!cnames.includes(target)) {
    // An apex domain cannot have a CNAME: the same addresses as the target will do.
    const [mine, theirs] = await Promise.all([resolver.addresses(row.domain), resolver.addresses(target)]);
    if (mine.length === 0 || !mine.every((address) => theirs.includes(address))) {
      problems.push(`${row.domain} does not point at ${target}`);
    }
  }
  if (problems.length === 0 && ctx.config.vercel) {
    const added = await vercelRequest(ctx, 'POST', `/v10/projects/${ctx.config.vercel.projectId}/domains`, {
      name: row.domain,
    }).catch((error: Error) => ({ ok: false, status: 0, statusText: error.message }) as const);
    if (added && !added.ok && added.status !== 409) problems.push(`Vercel refused the domain (${added.status})`);
  }
  const status = problems.length === 0 ? 'active' : 'pending';
  const [updated] = await ctx.db
    .update(customDomains)
    .set({ status, lastError: problems.join('; ') || null, checkedAt: ctx.now() })
    .where(eq(customDomains.domain, row.domain))
    .returning();
  cache.delete(row.domain);
  return { ok: true as const, domain: view(ctx, updated!) };
}

export async function removeDomain(ctx: AppContext, principal: Principal, value: string) {
  const row = await managedDomain(ctx, principal, normalizeDomain(ctx, value));
  await ctx.db.delete(customDomains).where(eq(customDomains.domain, row.domain));
  cache.delete(row.domain);
  if (ctx.config.vercel) {
    await vercelRequest(ctx, 'DELETE', `/v9/projects/${ctx.config.vercel.projectId}/domains/${row.domain}`).catch(
      () => null,
    );
  }
  return { ok: true as const, removed: row.domain };
}

const cache = new Map<string, { at: number; artifactId: string | null }>();

/**
 * The artifact an active custom domain serves, or null. Cached for a minute, so removing a domain (or making the
 * artifact private, deleting it) takes effect within a minute; the artifact itself is checked on every request.
 */
export async function artifactForDomain(ctx: AppContext, host: string): Promise<ArtifactRow | null> {
  const domain = host.toLowerCase().split(':')[0]!.replace(/\.$/, '');
  const hit = cache.get(domain);
  let artifactId: string | null;
  if (hit && Date.now() - hit.at < CACHE_MS) artifactId = hit.artifactId;
  else {
    const [row] = await ctx.db
      .select({ artifactId: customDomains.artifactId })
      .from(customDomains)
      .where(and(eq(customDomains.domain, domain), eq(customDomains.status, 'active')))
      .limit(1);
    artifactId = row?.artifactId ?? null;
    cache.set(domain, { at: Date.now(), artifactId });
    if (cache.size > 5000) cache.delete(cache.keys().next().value!);
  }
  if (!artifactId) return null;
  const artifact = await loadArtifact(ctx, artifactId);
  if (artifact?.visibility !== 'link' || artifact.deletedAt || artifact.blockedAt) return null;
  return artifact;
}

/** For reverse proxies that issue certificates on demand (Caddy's `ask`): is this an active domain? */
export async function isAllowedDomain(ctx: AppContext, value: string | undefined): Promise<boolean> {
  if (!ctx.config.customDomains || !value) return false;
  return Boolean(await artifactForDomain(ctx, value));
}
