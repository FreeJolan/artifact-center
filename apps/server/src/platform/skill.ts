import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '@artifact-center/core';
import { type Context, Hono } from 'hono';
import type { AppContext } from '../context';
import type { Env } from '../lib/http';
import { createTarGz } from '../lib/tar';

export const SKILL_NAME = 'artifact-center';
const DISCOVERY_SCHEMA = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';

interface ServedFile {
  body: Buffer;
  type: string;
  etag: string;
}

export interface SkillBundle {
  install: ServedFile;
  skillMd: ServedFile;
  archive: ServedFile;
  index: ServedFile;
}

function served(body: Buffer, type: string): ServedFile {
  return { body, type, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"` };
}

/** The YAML front matter `description` of SKILL.md (a single-line value). */
export function frontmatterDescription(markdown: string): string {
  const front = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? '';
  return /^description:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? '';
}

/**
 * Where the built skill lives: SKILL_ROOT, a `skill` directory next to the server bundle, or `dist/skill` in a
 * checkout after `pnpm build`.
 */
export function defaultSkillRoot(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.SKILL_ROOT, join(here, 'skill'), join(here, '../../../../dist/skill')];
  return candidates.find((path): path is string => Boolean(path) && existsSync(join(path!, 'install.sh'))) ?? null;
}

export async function loadSkillBundle(root: string, appUrl: string): Promise<SkillBundle> {
  const read = (relative: string) => fs.readFile(join(root, relative));
  const [installTemplate, skillMd, cli] = await Promise.all([
    read('install.sh'),
    read(`${SKILL_NAME}/SKILL.md`),
    read(`${SKILL_NAME}/scripts/artifact-center.mjs`),
  ]);
  const archive = createTarGz([
    { path: 'SKILL.md', data: skillMd },
    { path: 'scripts/artifact-center.mjs', data: cli, mode: 0o755 },
    { path: 'scripts/server.json', data: Buffer.from(`${JSON.stringify({ server: appUrl }, null, 2)}\n`) },
  ]);
  const digest = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
  const index = {
    $schema: DISCOVERY_SCHEMA,
    skills: [
      {
        name: SKILL_NAME,
        type: 'archive',
        description: frontmatterDescription(skillMd.toString('utf8')),
        url: `/skill/${SKILL_NAME}.tar.gz`,
        digest,
      },
    ],
  };
  return {
    install: served(
      Buffer.from(installTemplate.toString('utf8').split('__APP_URL__').join(appUrl)),
      'text/x-shellscript; charset=utf-8',
    ),
    skillMd: served(skillMd, 'text/markdown; charset=utf-8'),
    archive: served(archive, 'application/gzip'),
    index: served(Buffer.from(`${JSON.stringify(index, null, 2)}\n`), 'application/json; charset=utf-8'),
  };
}

export function skillRoutes(ctx: AppContext, root: string | null) {
  const app = new Hono<Env>();
  let loading: Promise<SkillBundle> | null = null;
  const bundle = () => {
    if (!root) {
      throw new AppError(503, 'SKILL_UNAVAILABLE', {
        en: 'This server was deployed without the built skill. Run `pnpm build` and deploy again.',
        zh: '这个服务部署时没有带上构建好的 skill。请运行 pnpm build 后重新部署。',
      });
    }
    if (!loading) {
      loading = loadSkillBundle(root, ctx.config.appUrl);
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };
  const send = (c: Context<Env>, file: ServedFile) => {
    c.header('ETag', file.etag);
    c.header('Cache-Control', 'no-cache');
    if (c.req.header('if-none-match') === file.etag) return c.body(null, 304);
    c.header('Content-Type', file.type);
    return c.body(new Uint8Array(file.body));
  };
  app.get('/skill/install.sh', async (c) => send(c, (await bundle()).install));
  app.get('/skill/SKILL.md', async (c) => send(c, (await bundle()).skillMd));
  app.get(`/skill/${SKILL_NAME}.tar.gz`, async (c) => send(c, (await bundle()).archive));
  app.get('/.well-known/agent-skills/index.json', async (c) => send(c, (await bundle()).index));
  return app;
}
