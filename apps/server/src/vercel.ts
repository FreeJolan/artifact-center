// Entry point of the Vercel function (bundled by scripts/build-vercel.mjs): the whole app as a Node.js request handler.
import { createDatabase } from '@artifact-center/db';
import { getRequestListener } from '@hono/node-server';
import { attachDatabasePool, waitUntil } from '@vercel/functions';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';
import { timingFor } from './lib/timing';

const config = loadConfig();
const database = createDatabase(config.databaseUrl, { max: 5, onQueryStart: () => timingFor('db') });
// Lets Vercel close idle connections before a suspended function instance is frozen.
attachDatabasePool(database.pool);

// Work after the response (emails, webhooks) keeps the function alive until it is done.
const defer = (task: Promise<unknown>) => waitUntil(task.catch((error) => console.error('[background]', error)));
export default getRequestListener(createApp(createAppContext(config, { db: database.db, defer })).fetch);
