// Entry point for Vercel's Node.js runtime (Build Output API). Static files under public/ are served by the CDN on
// every host, before requests reach this function.
import { createDatabase } from '@artifact-center/db';
import { handle } from '@hono/node-server/vercel';
import { attachDatabasePool } from '@vercel/functions';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const database = createDatabase(config.databaseUrl, { max: 5 });
// Lets Fluid compute close idle pool clients before an instance is suspended.
attachDatabasePool(database.pool);

export default handle(createApp(createAppContext(config, { db: database.db })));
