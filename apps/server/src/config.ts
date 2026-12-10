import { DEFAULT_LIMITS, type ManifestLimits, MiB } from '@artifact-center/core';

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface Config {
  /** Platform origin, e.g. `https://app.example.com`. */
  appUrl: string;
  appHost: string;
  scheme: 'http' | 'https';
  /** Content domain (may include a port locally), e.g. `example-content.com`. */
  filesDomain: string;
  databaseUrl: string;
  authSecret: string;
  contentTokenSecret: string;
  storage:
    | {
        kind: 's3';
        endpoint?: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey: string;
        forcePathStyle: boolean;
        /** Origin of presigned URLs, allowed in the platform CSP for redirected media. */
        publicOrigin: string;
      }
    | { kind: 'local'; directory: string };
  github: OAuthClient | null;
  google: OAuthClient | null;
  oidc: (OAuthClient & { issuer: string; name: string }) | null;
  email: { resendApiKey: string; from: string } | null;
  adminEmails: string[];
  signupEmails: string[];
  signupDomains: string[];
  cronSecret: string | null;
  limits: ManifestLimits;
  userStorageLimitBytes: number;
  /** Default storage per team (TEAM_STORAGE_LIMIT_MB) until an administrator sets one. */
  teamStorageLimitBytes: number;
  /** Seconds a content cookie stays valid. */
  contentCookieTtl: number;
  /** Bytes of small files kept in memory per server instance (0 turns the cache off). */
  blobCacheBytes: number;
  /** Webhooks may post to http and private addresses (internal services). */
  allowPrivateWebhooks: boolean;
  /** Days the access log keeps records. */
  accessLogDays: number;
  /** Custom domains for public artifacts: on when set; `target` is the host name people point their DNS at. */
  customDomains: { target: string } | null;
  /** On Vercel: lets the app add custom domains to its own project (it issues their certificates). */
  vercel: { token: string; projectId: string; teamId: string | null } | null;
  privacy: {
    /** The operator's own privacy policy (PRIVACY_POLICY_URL); `/privacy` redirects there instead of the built-in one. */
    policyUrl: string | null;
    /** Where people send privacy questions and requests (PRIVACY_CONTACT): an email address or a URL. */
    contact: { kind: 'email' | 'url'; value: string } | null;
    /** The hosting provider, when the platform tells (Vercel sets `VERCEL`). Named in the built-in policy. */
    hosting: string | null;
  };
}

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function megabytes(env: Env, key: string, fallback: number, problems: string[]): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    problems.push(`${key} must be a positive integer (megabytes).`);
    return fallback;
  }
  return value * MiB;
}

/** Reads and validates the configuration once at startup. Throws a {@link ConfigError} listing every problem. */
export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const required = (key: string): string => {
    const value = env[key]?.trim();
    if (!value) problems.push(`${key} is required.`);
    return value ?? '';
  };

  const appUrlRaw = required('APP_URL');
  let appUrl = '';
  let appHost = '';
  let scheme: 'http' | 'https' = 'https';
  if (appUrlRaw) {
    try {
      const url = new URL(appUrlRaw);
      if (url.pathname !== '/' || url.search || url.hash) problems.push('APP_URL must be an origin without a path.');
      appUrl = url.origin;
      appHost = url.host;
      scheme = url.protocol === 'http:' ? 'http' : 'https';
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        problems.push('APP_URL must use https (http is only allowed for localhost).');
      }
    } catch {
      problems.push('APP_URL is not a valid URL.');
    }
  }

  const filesDomain = required('FILES_DOMAIN').toLowerCase();
  if (filesDomain && /[/:]{2}|\//.test(filesDomain))
    problems.push('FILES_DOMAIN must be a host name, e.g. example-content.com.');
  if (filesDomain && appHost) {
    const files = filesDomain.split(':')[0]!;
    const app = appHost.split(':')[0]!;
    // Local development may use localhost for both (content hosts are then <id>.localhost).
    if ((app === files && app !== 'localhost') || app.endsWith(`.${files}`)) {
      problems.push('APP_URL must not be on FILES_DOMAIN or one of its subdomains.');
    } else if (files.endsWith(`.${app}`) && app !== 'localhost') {
      problems.push('FILES_DOMAIN must not be a subdomain of the platform host.');
    }
  }

  const databaseUrl = required('DATABASE_URL');
  const authSecret = required('AUTH_SECRET');
  const contentTokenSecret = required('CONTENT_TOKEN_SECRET');
  if (authSecret && authSecret.length < 32) problems.push('AUTH_SECRET must be at least 32 characters.');
  if (contentTokenSecret && contentTokenSecret.length < 32)
    problems.push('CONTENT_TOKEN_SECRET must be at least 32 characters.');
  if (authSecret && authSecret === contentTokenSecret)
    problems.push('AUTH_SECRET and CONTENT_TOKEN_SECRET must differ.');

  let storage: Config['storage'] = { kind: 'local', directory: '' };
  const storageKind = env.STORAGE?.trim();
  if (storageKind === 's3') {
    const bucket = required('S3_BUCKET');
    const region = env.S3_REGION?.trim() || 'auto';
    const endpoint = env.S3_ENDPOINT?.trim() || undefined;
    const forcePathStyle = env.S3_FORCE_PATH_STYLE === 'true';
    let publicOrigin = `https://${bucket}.s3.${region}.amazonaws.com`;
    if (endpoint) {
      try {
        const url = new URL(endpoint);
        // Presigned URLs use virtual-hosted style (bucket as a subdomain) unless path style is forced.
        publicOrigin = forcePathStyle ? url.origin : `${url.protocol}//${bucket}.${url.host}`;
      } catch {
        problems.push('S3_ENDPOINT is not a valid URL.');
      }
    }
    storage = {
      kind: 's3',
      endpoint,
      region,
      bucket,
      accessKeyId: required('S3_ACCESS_KEY_ID'),
      secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
      forcePathStyle,
      publicOrigin,
    };
  } else if (storageKind === 'local') {
    storage = { kind: 'local', directory: required('STORAGE_DIR') };
  } else {
    problems.push('STORAGE must be "s3" or "local".');
  }

  const pair = (id: string, secret: string): OAuthClient | null => {
    const clientId = env[id]?.trim();
    const clientSecret = env[secret]?.trim();
    if (!clientId && !clientSecret) return null;
    if (!clientId || !clientSecret) {
      problems.push(`${id} and ${secret} must be set together.`);
      return null;
    }
    return { clientId, clientSecret };
  };
  const github = pair('GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET');
  const google = pair('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET');
  const oidcClient = pair('OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET');
  let oidc: Config['oidc'] = null;
  if (oidcClient) {
    const issuer = env.OIDC_ISSUER?.trim();
    if (!issuer) problems.push('OIDC_ISSUER is required when OIDC_CLIENT_ID is set.');
    else oidc = { ...oidcClient, issuer: issuer.replace(/\/$/, ''), name: env.OIDC_NAME?.trim() || 'SSO' };
  }

  const resendApiKey = env.RESEND_API_KEY?.trim();
  const emailFrom = env.EMAIL_FROM?.trim();
  if (resendApiKey && !emailFrom) problems.push('EMAIL_FROM is required when RESEND_API_KEY is set.');
  const email = resendApiKey && emailFrom ? { resendApiKey, from: emailFrom } : null;

  if (!github && !google && !oidc && !email) {
    problems.push('Configure at least one sign-in method: GitHub, Google, OIDC, or email (RESEND_API_KEY).');
  }

  const adminEmails = list(env.ADMIN_EMAILS);
  if (adminEmails.length === 0) problems.push('ADMIN_EMAILS must list at least one administrator email.');

  const limits: ManifestLimits = {
    maxFiles: env.MAX_FILES ? Number(env.MAX_FILES) : DEFAULT_LIMITS.maxFiles,
    maxFileBytes: megabytes(env, 'MAX_FILE_MB', DEFAULT_LIMITS.maxFileBytes, problems),
    maxTotalBytes: megabytes(env, 'MAX_ARTIFACT_MB', DEFAULT_LIMITS.maxTotalBytes, problems),
  };
  if (!Number.isInteger(limits.maxFiles) || limits.maxFiles <= 0)
    problems.push('MAX_FILES must be a positive integer.');
  const userStorageLimitBytes = megabytes(env, 'USER_STORAGE_LIMIT_MB', 2048 * MiB, problems);
  const teamStorageLimitBytes = megabytes(env, 'TEAM_STORAGE_LIMIT_MB', 10240 * MiB, problems);
  const blobCacheMb = env.BLOB_CACHE_MB === undefined || env.BLOB_CACHE_MB === '' ? 64 : Number(env.BLOB_CACHE_MB);
  if (!Number.isInteger(blobCacheMb) || blobCacheMb < 0)
    problems.push('BLOB_CACHE_MB must be a whole number of megabytes (0 turns the cache off).');

  const accessLogDays =
    env.ACCESS_LOG_DAYS === undefined || env.ACCESS_LOG_DAYS === '' ? 90 : Number(env.ACCESS_LOG_DAYS);
  if (!Number.isInteger(accessLogDays) || accessLogDays < 1 || accessLogDays > 3650)
    problems.push('ACCESS_LOG_DAYS must be a whole number of days from 1 to 3650.');

  let customDomains: Config['customDomains'] = null;
  if (env.CUSTOM_DOMAINS === 'true') {
    const target = env.CUSTOM_DOMAIN_TARGET?.trim().toLowerCase().replace(/\.$/, '');
    if (!target)
      problems.push('CUSTOM_DOMAINS=true needs CUSTOM_DOMAIN_TARGET, the host name people point their DNS at.');
    else customDomains = { target };
  }
  const vercel =
    env.VERCEL_DOMAINS_TOKEN && env.VERCEL_PROJECT_ID
      ? { token: env.VERCEL_DOMAINS_TOKEN, projectId: env.VERCEL_PROJECT_ID, teamId: env.VERCEL_TEAM_ID || null }
      : null;

  let policyUrl: string | null = null;
  const policyRaw = env.PRIVACY_POLICY_URL?.trim();
  if (policyRaw) {
    try {
      const url = new URL(policyRaw);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme');
      policyUrl = url.href;
    } catch {
      problems.push('PRIVACY_POLICY_URL must be an http(s) URL.');
    }
  }
  let contact: Config['privacy']['contact'] = null;
  const contactRaw = env.PRIVACY_CONTACT?.trim();
  if (contactRaw) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactRaw)) contact = { kind: 'email', value: contactRaw };
    else {
      try {
        const url = new URL(contactRaw);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme');
        contact = { kind: 'url', value: url.href };
      } catch {
        problems.push('PRIVACY_CONTACT must be an email address or an http(s) URL.');
      }
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    appUrl,
    appHost,
    scheme,
    filesDomain,
    databaseUrl,
    authSecret,
    contentTokenSecret,
    storage,
    github,
    google,
    oidc,
    email,
    adminEmails,
    signupEmails: list(env.SIGNUP_ALLOWED_EMAILS),
    signupDomains: list(env.SIGNUP_ALLOWED_DOMAINS).map((domain) => domain.replace(/^@/, '')),
    cronSecret: env.CRON_SECRET?.trim() || null,
    limits,
    userStorageLimitBytes,
    teamStorageLimitBytes,
    contentCookieTtl: 4 * 60 * 60,
    blobCacheBytes: Math.max(0, blobCacheMb) * MiB,
    allowPrivateWebhooks: env.WEBHOOK_ALLOW_PRIVATE_NETWORKS === 'true',
    accessLogDays,
    customDomains,
    vercel,
    privacy: { policyUrl, contact, hosting: env.VERCEL ? 'Vercel' : null },
  };
}
