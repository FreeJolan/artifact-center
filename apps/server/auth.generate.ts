// Used only by `pnpm --filter @artifact-center/server auth:generate` to (re)generate the Better Auth tables in
// packages/db/src/schema/auth.ts. It must enable the same plugins and user fields as src/auth/auth.ts.
import { apiKey } from '@better-auth/api-key';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { bearer, deviceAuthorization, genericOAuth, magicLink } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/node-postgres';

export const auth = betterAuth({
  database: drizzleAdapter(drizzle.mock(), { provider: 'pg' }),
  user: {
    additionalFields: {
      role: { type: 'string', required: true, defaultValue: 'viewer', input: false },
      roleSource: { type: 'string', required: true, defaultValue: 'auto', input: false },
      disabledAt: { type: 'date', required: false, input: false },
    },
  },
  plugins: [
    bearer(),
    deviceAuthorization({ verificationUri: '/device' }),
    genericOAuth({ config: [] }),
    magicLink({ sendMagicLink: async () => {} }),
    apiKey({ defaultPrefix: 'artc_' }),
  ],
});
