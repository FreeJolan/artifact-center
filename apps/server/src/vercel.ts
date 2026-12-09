// Entry point of the Vercel function (bundled by scripts/build-vercel.mjs): the whole app as a Node.js request handler.
import { createDatabase } from '@artifact-center/db';
import { getRequestListener } from '@hono/node-server';
import { attachDatabasePool } from '@vercel/functions';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';
import { recordTiming } from './lib/timing';

const config = loadConfig();
const database = createDatabase(config.databaseUrl, { max: 5, onQuery: (ms) => recordTiming('db', ms) });
// Lets Vercel close idle connections before a suspended function instance is frozen.
attachDatabasePool(database.pool);

export default getRequestListener(createApp(createAppContext(config, { db: database.db })).fetch);
