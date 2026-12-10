import { type Database, schema, user as userTable } from '@artifact-center/db';
import { apiKey } from '@better-auth/api-key';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { bearer, deviceAuthorization, type GenericOAuthConfig, genericOAuth, magicLink } from 'better-auth/plugins';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import { type EmailSender, signInEmail } from '../lib/email';
import { acceptInvites } from '../services/teams';
import { normalizeEmail, roleForEmail } from './roles';

export const CLI_CLIENT_ID = 'artifact-center-cli';
export const API_KEY_PREFIX = 'artc_';
const DAY = 24 * 60 * 60;
/** Token fields of a provider account, cleared before every write. */
const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null } as const;

export interface AuthDeps {
  config: Config;
  db: Database;
  sendEmail: EmailSender | null;
}

function notAllowed(): APIError {
  return new APIError('FORBIDDEN', {
    message: 'This instance is open to invited people only. Ask an administrator to add your email.',
    code: 'SIGN_IN_NOT_ALLOWED',
  });
}

export function createAuth({ config, db, sendEmail }: AuthDeps) {
  const socialProviders: Record<string, { clientId: string; clientSecret: string }> = {};
  if (config.github) socialProviders.github = config.github;
  if (config.google) socialProviders.google = config.google;

  const oauthConfigs: GenericOAuthConfig[] = config.oidc
    ? [
        {
          providerId: 'oidc',
          discoveryUrl: `${config.oidc.issuer}/.well-known/openid-configuration`,
          clientId: config.oidc.clientId,
          clientSecret: config.oidc.clientSecret,
          scopes: ['openid', 'email', 'profile'],
          pkce: true,
        },
      ]
    : [];

  return betterAuth({
    appName: 'Artifact Center',
    baseURL: config.appUrl,
    basePath: '/api/auth',
    secret: config.authSecret,
    trustedOrigins: [config.appUrl],
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    socialProviders,
    emailAndPassword: { enabled: false },
    user: {
      additionalFields: {
        role: { type: 'string', required: true, defaultValue: 'viewer', input: false },
        roleSource: { type: 'string', required: true, defaultValue: 'auto', input: false },
        disabledAt: { type: 'date', required: false, input: false },
      },
    },
    account: {
      // Sign-ins with the same verified email from different providers belong to one user.
      accountLinking: { enabled: true },
    },
    session: {
      expiresIn: 30 * DAY,
      updateAge: DAY,
    },
    advanced: {
      cookiePrefix: 'ac',
      useSecureCookies: config.scheme === 'https',
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true },
    },
    // The web app uses /api/v1 for tokens, sessions and its profile, where roles and the caller's kind are checked.
    // These Better Auth endpoints would bypass those checks, so they are not exposed over HTTP.
    disabledPaths: [
      '/api-key/create',
      '/api-key/update',
      '/api-key/get',
      '/api-key/list',
      '/api-key/delete',
      '/list-sessions',
      '/revoke-session',
      '/revoke-sessions',
      '/revoke-other-sessions',
      '/update-user',
      '/change-email',
      '/delete-user',
      '/link-social',
      '/unlink-account',
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (data) => {
            if (!data.emailVerified) {
              throw new APIError('FORBIDDEN', {
                message: 'Your email address is not verified with this sign-in provider.',
                code: 'EMAIL_NOT_VERIFIED',
              });
            }
            const email = normalizeEmail(data.email);
            const role = await roleForEmail(db, config, email);
            if (!role) throw notAllowed();
            return { data: { ...data, email, role, roleSource: 'auto' } };
          },
        },
      },
      // Sign-in providers' tokens are only needed during the sign-in itself (to read the profile), and the instance
      // never calls a provider's API afterwards, so they are not stored (the privacy policy says so).
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
      },
      session: {
        create: {
          before: async (session) => {
            const [row] = await db.select().from(userTable).where(eq(userTable.id, session.userId)).limit(1);
            if (!row || row.disabledAt) throw notAllowed();
            let role: string | null = row.role;
            if (row.roleSource === 'auto') {
              role = await roleForEmail(db, config, row.email);
              if (!role) throw notAllowed();
              if (role !== row.role) await db.update(userTable).set({ role }).where(eq(userTable.id, row.id));
            }
            // Team invitations for this address become memberships.
            await acceptInvites(db, row.id, row.email, role);
            return { data: session };
          },
        },
      },
    },
    plugins: [
      bearer(),
      deviceAuthorization({
        expiresIn: '15m',
        interval: '5s',
        verificationUri: '/device',
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
      }),
      ...(oauthConfigs.length > 0 ? [genericOAuth({ config: oauthConfigs })] : []),
      ...(sendEmail
        ? [
            magicLink({
              expiresIn: 600,
              sendMagicLink: async ({ email, url }) => {
                // Do not spend email on addresses that could not sign in anyway.
                const normalized = normalizeEmail(email);
                const [existing] = await db
                  .select({ id: userTable.id })
                  .from(userTable)
                  .where(eq(userTable.email, normalized))
                  .limit(1);
                if (!existing && !(await roleForEmail(db, config, normalized))) return;
                await sendEmail(signInEmail(normalized, url, config.appHost));
              },
            }),
          ]
        : []),
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        apiKeyHeaders: 'x-api-key',
        enableSessionForAPIKeys: true,
        // Request limits are enforced in front of the app; the plugin default allows only 10 requests a day.
        rateLimit: { enabled: false },
        keyExpiration: { defaultExpiresIn: 90 * DAY * 1000, minExpiresIn: 7, maxExpiresIn: 365 },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
