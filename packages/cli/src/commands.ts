import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARTIFACT_ID_PATTERN } from '@artifact-center/core';
import { CliError, type ParsedArgs, splitEmails, splitTags } from './args';
import { collect } from './collect';
import { homeDir, loadProfile, type Profile, tokenFromEnv, updateProfile } from './config';
import { type Auth, authHeaders, CLI_VERSION, call, describeFetchError, USER_AGENT } from './http';

// biome-ignore lint/suspicious/noExplicitAny: server responses are untyped JSON that the CLI passes through.
type Json = Record<string, any>;
type Log = (message: string) => void;

const ID_RE = new RegExp(`^${ARTIFACT_ID_PATTERN}$`);
const LABEL_RE = new RegExp(`^(${ARTIFACT_ID_PATTERN})(?:-v[1-9][0-9]*)?$`);

/** What the agent should do with a browser sign-in link. */
const CONFIRM_STEPS =
  'Write the link out in full in your reply (the user cannot see command output), ask the user to open it, check the ' +
  'device details and click Confirm, then end your turn. When they say it is done, run `login --complete`.';

/** Accepts a viewer link, an artifact link, a version link, a web app link, or a bare artifact ID. */
export function parseArtifactRef(value: string): string {
  const text = value.trim();
  if (ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new CliError('INVALID_ARTIFACT', `Not an artifact link or ID: ${value}`);
  }
  const label = url.hostname.split('.')[0] ?? '';
  const fromHost = LABEL_RE.exec(label)?.[1];
  if (fromHost) return fromHost;
  const fromPath = /^\/(?:v|open|embed)\/([^/?#]+)/.exec(url.pathname)?.[1];
  if (fromPath && ID_RE.test(fromPath)) return fromPath;
  const fromHash = url.hash.slice(1);
  if (ID_RE.test(fromHash)) return fromHash;
  throw new CliError('INVALID_ARTIFACT', `Not an artifact link or ID: ${value}`);
}

async function startLogin(server: string): Promise<NonNullable<Profile['pending']>> {
  const started = await call<Json>(server, null, 'POST', '/api/v1/cli/login', {
    json: { hostname: os.hostname(), clientVersion: CLI_VERSION },
  });
  const pending = {
    deviceCode: String(started.deviceCode),
    userCode: String(started.userCode),
    url: String(started.url),
    interval: Number(started.interval) || 5,
    expiresAt: new Date(Date.now() + Number(started.expiresIn) * 1000).toISOString(),
  };
  await updateProfile(server, (profile) => ({ ...profile, pending, loggedOut: false }));
  return pending;
}

/** The credentials for API calls. Without them, `deploy` starts a browser sign-in and stops with its link. */
async function requireAuth(server: string, options: { startSignIn: boolean }): Promise<Auth> {
  const token = tokenFromEnv();
  if (token) return { kind: 'api-key', token };
  const profile = await loadProfile(server);
  if (profile.token) return { kind: 'bearer', token: profile.token };
  if (profile.loggedOut) {
    throw new CliError('LOGGED_OUT', 'You signed out on this machine. Run `login` to sign in again.');
  }
  if (!options.startSignIn) throw new CliError('LOGIN_REQUIRED', 'Not signed in. Run `login` first.');
  const pending = await startLogin(server);
  throw new CliError(
    'LOGIN_REQUIRED',
    `Sign-in needed. A browser sign-in has started: ${pending.url}. ${CONFIRM_STEPS}`,
    {
      url: pending.url,
      userCode: pending.userCode,
      expiresAt: pending.expiresAt,
    },
  );
}

/** Runs an authenticated call; when the stored session is no longer valid, forgets it and reports LOGIN_EXPIRED. */
async function authed<T = Json>(server: string, auth: Auth, method: string, route: string, json?: unknown): Promise<T> {
  try {
    return await call<T>(server, auth, method, route, json === undefined ? {} : { json });
  } catch (error) {
    if (error instanceof CliError && error.code === 'LOGIN_REQUIRED' && auth?.kind === 'bearer') {
      await updateProfile(server, ({ token: _token, user: _user, ...rest }) => rest);
      throw new CliError(
        'LOGIN_EXPIRED',
        'The sign-in on this machine has expired or was revoked. Run the command again to start a new sign-in.',
      );
    }
    if (error instanceof CliError && error.code === 'LOGIN_REQUIRED' && auth?.kind === 'api-key') {
      throw new CliError('TOKEN_INVALID', 'ARTIFACT_CENTER_TOKEN was rejected: it is invalid, expired or revoked.');
    }
    throw error;
  }
}

async function putBlob(item: Json, data: Uint8Array, auth: Auth): Promise<void> {
  const headers: Record<string, string> = { ...(item.headers as Record<string, string>) };
  if (item.authenticate) Object.assign(headers, authHeaders(auth), { 'user-agent': USER_AGENT });
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(String(item.url), {
        method: 'PUT',
        headers,
        body: data as RequestInit['body'],
        signal: AbortSignal.timeout(10 * 60_000),
      });
      if (response.ok) {
        await response.arrayBuffer().catch(() => {});
        return;
      }
      const text = await response.text();
      let code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      if (!code) {
        try {
          code = (JSON.parse(text) as Json).error?.code;
        } catch {
          // not JSON
        }
      }
      code ??= `HTTP_${response.status}`;
      last = `${response.status} ${code}`;
      if (response.status < 500 && response.status !== 429) {
        throw new CliError('UPLOAD_FAILED', `Uploading a file was rejected (${last}).`);
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      last = describeFetchError(error);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }
  throw new CliError('UPLOAD_FAILED', `Uploading a file failed after 3 attempts (${last}).`);
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

export async function deploy(server: string, args: ParsedArgs, log: Log): Promise<Json> {
  const input = args.positional[1];
  if (!input) throw new CliError('INVALID_ARGUMENT', 'Usage: deploy <directory or file> [--update <link>]');
  const { options } = args;
  if (options.link && options.private)
    throw new CliError('INVALID_ARGUMENT', 'Use either --link or --private, not both.');
  if (options.spa && options.static) throw new CliError('INVALID_ARGUMENT', 'Use either --spa or --static, not both.');
  const artifactId = typeof options.update === 'string' ? parseArtifactRef(options.update) : null;
  const shares = typeof options.share === 'string' ? splitEmails(options.share) : undefined;

  log(`Reading ${input}…`);
  const collected = await collect(input, { allowSecrets: options['allow-secrets'] === true });
  const auth = await requireAuth(server, { startSignIn: true });

  const warnings: Json[] = [];
  let routing: 'static' | 'spa' | undefined;
  if (options.spa) routing = 'spa';
  else if (options.static) routing = 'static';
  else if (collected.historyRouter) {
    routing = 'spa';
    warnings.push({
      code: 'SPA_ROUTING',
      message: `${collected.historyRouter.file} uses a history-mode router (${collected.historyRouter.marker}), so unknown page paths serve index.html. Pass --static to turn this off.`,
    });
  }
  const title = typeof options.title === 'string' ? options.title : (collected.pageTitle ?? undefined);
  const request = {
    kind: collected.kind,
    files: collected.files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    artifactId: artifactId ?? undefined,
    title,
    explicitTitle: typeof options.title === 'string',
    visibility: options.link ? 'link' : options.private ? 'private' : undefined,
    shares,
    routing,
    allowSecrets: options['allow-secrets'] === true,
    force: options.force === true,
    team: typeof options.team === 'string' ? options.team : undefined,
    description: typeof options.description === 'string' ? options.description : undefined,
    tags: typeof options.tags === 'string' ? options.tags : undefined,
    lang: typeof options.lang === 'string' ? options.lang : undefined,
  };
  const plan = await authed<Json>(server, auth, 'POST', '/api/v1/uploads', request);
  let result: Json;
  if (!plan.uploadId) {
    result = plan;
  } else {
    const items = plan.plan as Json[];
    const bySha = new Map(collected.files.map((file) => [file.sha256, file]));
    const total = items.reduce((sum, item) => sum + Number(item.size), 0);
    if (items.length > 0) log(`Uploading ${items.length} file(s), ${(total / 1024 / 1024).toFixed(1)} MiB…`);
    try {
      await runPool(items, 3, async (item) => {
        const file = bySha.get(String(item.sha256));
        if (!file) throw new CliError('UPLOAD_FAILED', 'The server asked for a file this upload does not contain.');
        await putBlob(item, await fs.readFile(file.absolute), auth);
      });
      result = await authed<Json>(server, auth, 'POST', `/api/v1/uploads/${plan.uploadId}/complete`);
    } catch (error) {
      // Free what the upload reserved on the server (a completed upload is left alone), then report the failure.
      await authed(server, auth, 'DELETE', `/api/v1/uploads/${plan.uploadId}`).catch(() => {});
      throw error;
    }
  }
  return { ...result, warnings: [...(result.warnings ?? []), ...warnings] };
}

export async function login(server: string, args: ParsedArgs, log: Log): Promise<Json> {
  if (tokenFromEnv()) {
    return { ok: true, status: 'token', message: 'ARTIFACT_CENTER_TOKEN is set, so no sign-in is needed.' };
  }
  if (!args.options.complete) {
    const pending = await startLogin(server);
    return {
      ok: true,
      status: 'pending',
      url: pending.url,
      userCode: pending.userCode,
      expiresAt: pending.expiresAt,
      next: CONFIRM_STEPS,
    };
  }
  const profile = await loadProfile(server);
  const pending = profile.pending;
  if (!pending) {
    if (profile.token) return { ok: true, status: 'signed-in', user: profile.user ?? null };
    throw new CliError('LOGIN_NOT_STARTED', 'No sign-in is in progress on this machine. Run `login` first.');
  }
  const requested = args.options.wait === undefined ? 100 : Number(args.options.wait);
  if (!Number.isFinite(requested) || requested < 0)
    throw new CliError('INVALID_ARGUMENT', '--wait takes a number of seconds.');
  const waitSeconds = Math.min(requested, 600);
  const deadline = Date.now() + waitSeconds * 1000;
  let interval = pending.interval;
  // The server refuses polls closer together than the interval (slow_down), also across separate runs of this command.
  const since = pending.lastPolledAt ? Date.now() - Date.parse(pending.lastPolledAt) : Number.POSITIVE_INFINITY;
  if (since < interval * 1000) await new Promise((resolve) => setTimeout(resolve, interval * 1000 - since + 200));
  for (;;) {
    await updateProfile(server, (profile) =>
      profile.pending
        ? { ...profile, pending: { ...profile.pending, lastPolledAt: new Date().toISOString() } }
        : profile,
    );
    let response: Json;
    try {
      response = await call<Json>(server, null, 'POST', '/api/v1/cli/login/poll', {
        json: { deviceCode: pending.deviceCode },
      });
    } catch (error) {
      if (error instanceof CliError && ['LOGIN_EXPIRED', 'LOGIN_DENIED', 'SIGN_IN_NOT_ALLOWED'].includes(error.code)) {
        await updateProfile(server, ({ pending: _pending, ...rest }) => rest);
      }
      throw error;
    }
    if (response.status === 'approved' && typeof response.token === 'string') {
      const user = response.user
        ? { email: response.user.email, name: response.user.name, role: response.user.role }
        : undefined;
      await updateProfile(server, ({ pending: _pending, ...rest }) => ({
        ...rest,
        token: response.token,
        user,
        loggedOut: false,
      }));
      return { ok: true, status: 'signed-in', user: user ?? null, server };
    }
    if (response.slowDown) interval += 5;
    if (Date.now() + interval * 1000 > deadline) break;
    log('Waiting for the confirmation in the browser…');
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
  throw new CliError('LOGIN_PENDING', `The sign-in has not been confirmed yet: ${pending.url}. ${CONFIRM_STEPS}`, {
    url: pending.url,
    userCode: pending.userCode,
    expiresAt: pending.expiresAt,
  });
}

export async function logout(server: string): Promise<Json> {
  const profile = await loadProfile(server);
  if (profile.token) {
    await call(server, { kind: 'bearer', token: profile.token }, 'POST', '/api/v1/cli/logout').catch(() => {});
  }
  await updateProfile(server, () => ({ loggedOut: true }));
  return { ok: true, status: 'signed-out' };
}

export async function whoami(server: string): Promise<Json> {
  const token = tokenFromEnv();
  const profile = await loadProfile(server);
  const auth: Auth = token
    ? { kind: 'api-key', token }
    : profile.token
      ? { kind: 'bearer', token: profile.token }
      : null;
  if (!auth)
    return { ok: true, server, signedIn: false, loggedOut: Boolean(profile.loggedOut), cliVersion: CLI_VERSION };
  const me = await authed<Json>(server, auth, 'GET', '/api/v1/me');
  return {
    ok: true,
    server,
    signedIn: Boolean(me.user),
    via: me.via,
    user: me.user,
    canPublish: me.canPublish,
    storage: me.storage,
    serverVersion: me.version,
    cliVersion: CLI_VERSION,
  };
}

export async function list(server: string, args: ParsedArgs): Promise<Json> {
  // Filters: --tag <tag> (repeated: all of them), --untagged, --search <text in the title or description>.
  const tags = splitTags(args.lists.tag);
  if (tags.length > 0 && args.options.untagged) {
    throw new CliError('INVALID_ARGUMENT', 'Use either --tag or --untagged, not both.');
  }
  const auth = await requireAuth(server, { startSignIn: false });
  const filter = new URLSearchParams();
  for (const tag of tags) filter.append('tag', tag);
  if (args.options.untagged) filter.set('untagged', '1');
  if (typeof args.options.search === 'string') filter.set('q', args.options.search);
  const and = filter.size > 0 ? `&${filter}` : '';
  if (typeof args.options.team === 'string') {
    const team = encodeURIComponent(args.options.team);
    const live = await authed<Json>(server, auth, 'GET', `/api/v1/artifacts?team=${team}${and}`);
    if (!args.options.all) return { ok: true, artifacts: live.artifacts, nextCursor: live.nextCursor };
    const deleted = await authed<Json>(server, auth, 'GET', `/api/v1/artifacts?team=${team}&deleted=1${and}`);
    return { ok: true, artifacts: [...live.artifacts, ...deleted.artifacts], nextCursor: live.nextCursor };
  }
  const query = args.options.shared ? 'scope=shared' : args.options.all ? 'deleted=1' : 'scope=mine';
  const mine = await authed<Json>(server, auth, 'GET', `/api/v1/artifacts?${query}${and}`);
  if (args.options.all && !args.options.shared) {
    const live = await authed<Json>(server, auth, 'GET', `/api/v1/artifacts?scope=mine${and}`);
    return { ok: true, artifacts: [...live.artifacts, ...mine.artifacts], nextCursor: live.nextCursor };
  }
  return { ok: true, artifacts: mine.artifacts, nextCursor: mine.nextCursor };
}

export async function info(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  if (!ref) throw new CliError('INVALID_ARGUMENT', 'Usage: info <link>');
  const auth = await requireAuth(server, { startSignIn: false });
  return authed<Json>(server, auth, 'GET', `/api/v1/artifacts/${parseArtifactRef(ref)}`);
}

/** Changes the title, description or tags without publishing a new version. */
export async function edit(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  const { title, description, tags } = args.options;
  const patch: Json = {};
  if (typeof title === 'string') patch.title = title;
  if (typeof description === 'string') patch.description = description;
  if (typeof tags === 'string') patch.tags = tags;
  if (!ref || Object.keys(patch).length === 0) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'Usage: edit <link> [--title <title>] [--description <text>] [--tags <tags>]',
    );
  }
  const auth = await requireAuth(server, { startSignIn: false });
  return authed<Json>(server, auth, 'PATCH', `/api/v1/artifacts/${parseArtifactRef(ref)}`, patch);
}

/**
 * The tags in use, with how many artifacts have each and when one of them was last updated: mine, a team's (`--team`)
 * or those shared with me (`--shared`). `--rename <tag> --to <new>` renames a tag on every artifact in that space
 * (renaming to a tag in use merges the two).
 */
export async function tagsCommand(server: string, args: ParsedArgs): Promise<Json> {
  const { rename, to, team, shared } = args.options;
  if (rename !== undefined || to !== undefined) {
    if (typeof rename !== 'string' || typeof to !== 'string' || shared) {
      throw new CliError('INVALID_ARGUMENT', 'Usage: tags --rename <tag> --to <new name> [--team <team>]');
    }
    const auth = await requireAuth(server, { startSignIn: false });
    const result = await authed<Json>(server, auth, 'POST', '/api/v1/tags/rename', {
      from: rename,
      to,
      ...(typeof team === 'string' ? { team } : { scope: 'mine' }),
    });
    // Only one space was renamed: say where else the old name is still in use, so the agent can tell the user.
    try {
      const left = await authed<Json>(server, auth, 'POST', '/api/v1/tags/rename', { from: rename, to, dryRun: true });
      const elsewhere = ((left.spaces ?? []) as Json[]).map((space) => ({
        team: space.team?.slug ?? null,
        count: space.count,
      }));
      if (elsewhere.length > 0) {
        return {
          ...result,
          elsewhere,
          note: `Other spaces still use "${result.from}": ${elsewhere.map((space) => `${space.team ? `team ${space.team}` : 'your personal space'} (${space.count})`).join(', ')}. Rename there with --team <team> if the user wants.`,
        };
      }
    } catch (error) {
      if (!(error instanceof CliError && error.code === 'TAG_NOT_FOUND')) throw error;
    }
    return result;
  }
  const auth = await requireAuth(server, { startSignIn: false });
  const query = typeof team === 'string' ? `team=${encodeURIComponent(team)}` : shared ? 'scope=shared' : 'scope=mine';
  const result = await authed<Json>(server, auth, 'GET', `/api/v1/tags?${query}`);
  return { ok: true, tags: result.tags, untagged: result.untagged, total: result.total };
}

/** Adds or removes tags on one artifact without publishing; `edit --tags` replaces them all. */
export async function tagCommand(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  const add = splitTags(args.lists.add);
  const remove = splitTags(args.lists.remove);
  if (!ref || (add.length === 0 && remove.length === 0)) {
    throw new CliError('INVALID_ARGUMENT', 'Usage: tag <link> [--add <tags>] [--remove <tags>]');
  }
  const id = parseArtifactRef(ref);
  const auth = await requireAuth(server, { startSignIn: false });
  const result = await authed<Json>(server, auth, 'POST', '/api/v1/artifacts/tags', { ids: [id], add, remove });
  const failed = result.failed?.[0];
  if (failed) throw new CliError(String(failed.code), String(failed.message));
  return { ok: true, artifactId: id, tags: result.updated?.[0]?.tags ?? [], warnings: result.warnings ?? [] };
}

/** Views in the last 30 days (people who manage the artifact). */
export async function views(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  if (!ref) throw new CliError('INVALID_ARGUMENT', 'Usage: views <link>');
  const auth = await requireAuth(server, { startSignIn: false });
  return authed<Json>(server, auth, 'GET', `/api/v1/artifacts/${parseArtifactRef(ref)}/views`);
}

export async function remove(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  if (!ref) throw new CliError('INVALID_ARGUMENT', 'Usage: remove <link> [--purge]');
  const id = parseArtifactRef(ref);
  const auth = await requireAuth(server, { startSignIn: false });
  if (!args.options.purge) return authed<Json>(server, auth, 'DELETE', `/api/v1/artifacts/${id}`);
  return authed<Json>(server, auth, 'POST', `/api/v1/artifacts/${id}/purge`, { confirm: id });
}

/** The agent running this CLI, when it can tell (shown with agent replies as "<agent> for <person>"). */
export function detectAgent(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return 'Claude Code';
  if (env.CODEX_SANDBOX || env.CODEX_HOME || env.CODEX_MANAGED_BY_NPM || env.CODEX_THREAD_ID) return 'Codex';
  if (env.GEMINI_CLI) return 'Gemini CLI';
  if (env.CURSOR_AGENT || env.CURSOR_TRACE_ID) return 'Cursor';
  return undefined;
}

/** Comment threads: open ones on one artifact (`--all` includes resolved), or open ones on everything I manage. */
const IMAGE_PATH = '/api/v1/comment-images/';
const IMAGE_ID_RE = /\/api\/v1\/comment-images\/([0-9a-z]{20})/g;
const MAX_IMAGE_DOWNLOADS = 50;

/**
 * Images in comments: their addresses become full links, and each image is downloaded (once) into
 * `<ARTIFACT_CENTER_HOME>/comment-images/`, readable only by this user, so the agent can look at screenshots.
 */
async function withImages(server: string, auth: Auth, artifacts: Json[]): Promise<Json[]> {
  const dir = path.join(homeDir(), 'comment-images');
  let downloads = 0;
  const fetchImage = async (id: string): Promise<string | null> => {
    const file = path.join(dir, id);
    for (const ext of ['png', 'jpg', 'gif', 'webp']) {
      try {
        await fs.access(`${file}.${ext}`);
        return `${file}.${ext}`;
      } catch {}
    }
    if (downloads >= MAX_IMAGE_DOWNLOADS) return null;
    downloads += 1;
    try {
      const response = await fetch(`${server}${IMAGE_PATH}${id}`, {
        headers: { 'user-agent': USER_AGENT, ...authHeaders(auth) },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) return null;
      const type = response.headers.get('content-type') ?? '';
      const ext = type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : type.includes('gif') ? 'gif' : 'webp';
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(`${file}.${ext}`, new Uint8Array(await response.arrayBuffer()), { mode: 0o600 });
      return `${file}.${ext}`;
    } catch {
      return null;
    }
  };
  const convert = async (comment: Json): Promise<Json> => {
    const body = String(comment.body ?? '');
    // The server lists the images it found in the body; older servers do not, so look for them then.
    const ids: string[] = Array.isArray(comment.images)
      ? comment.images.filter((id: unknown): id is string => typeof id === 'string' && /^[0-9a-z]{20}$/.test(id))
      : [...new Set([...body.matchAll(IMAGE_ID_RE)].map((match) => match[1]!))];
    if (ids.length === 0) return comment;
    const images = [];
    for (const id of ids) images.push({ url: `${server}${IMAGE_PATH}${id}`, file: await fetchImage(id) });
    return { ...comment, body: body.split(IMAGE_PATH).join(`${server}${IMAGE_PATH}`), images };
  };
  const out = [];
  for (const artifact of artifacts) {
    const threads = [];
    for (const thread of (artifact.threads ?? []) as Json[]) {
      const replies = [];
      for (const reply of (thread.replies ?? []) as Json[]) replies.push(await convert(reply));
      threads.push({ ...(await convert(thread)), replies });
    }
    out.push({ ...artifact, threads });
  }
  return out;
}

export async function commentsCommand(server: string, args: ParsedArgs): Promise<Json> {
  const auth = await requireAuth(server, { startSignIn: false });
  const ref = args.positional[1];
  if (!ref) {
    const result = await authed<Json>(server, auth, 'GET', '/api/v1/comments');
    return { ...result, artifacts: await withImages(server, auth, result.artifacts ?? []) };
  }
  const id = parseArtifactRef(ref);
  const status = args.options.all ? 'all' : 'open';
  const result = await authed<Json>(server, auth, 'GET', `/api/v1/artifacts/${id}/comments?status=${status}`);
  return { ok: true, artifacts: await withImages(server, auth, [{ artifactId: id, threads: result.threads }]) };
}

/**
 * How the viewer opens an artifact for everyone: `header` (its bars hidden at first) and `toc` (heading navigation).
 * Each takes --off or --on.
 */
export async function viewerSetting(server: string, args: ParsedArgs, setting: 'header' | 'toc'): Promise<Json> {
  const ref = args.positional[1];
  const { on, off } = args.options;
  if (!ref || Boolean(on) === Boolean(off)) {
    throw new CliError('INVALID_ARGUMENT', `Usage: ${setting} <link> --off | --on`);
  }
  const auth = await requireAuth(server, { startSignIn: false });
  // header --off hides the bars: collapseHeader true.
  const patch = setting === 'header' ? { collapseHeader: Boolean(off) } : { toc: Boolean(on) };
  const result = await authed<Json>(server, auth, 'PATCH', `/api/v1/artifacts/${parseArtifactRef(ref)}`, patch);
  const artifact = result.artifact ?? {};
  const output: Json = {
    ok: true,
    id: artifact.id,
    viewUrl: artifact.viewUrl,
    collapseHeader: artifact.collapseHeader,
    toc: artifact.tocSetting?.artifact ?? artifact.toc,
  };
  if (setting === 'toc' && on && artifact.tocSetting && !artifact.tocSetting.space) {
    output.note =
      'Heading navigation is turned off for the whole space in its settings, so the viewer still shows none.';
  }
  const shown = artifact.kind === 'site' || ['markdown'].includes(artifact.file?.previewKind);
  if (setting === 'toc' && on && artifact.tocSetting?.space && !shown) {
    output.note = 'Heading navigation is drawn for sites and Markdown files only; this artifact shows none.';
  }
  return output;
}

/** Answers a thread as the signed-in person, labelled with the agent's name. */
export async function replyCommand(server: string, args: ParsedArgs): Promise<Json> {
  const thread = args.positional[1];
  const text = args.options.text;
  if (!thread || typeof text !== 'string' || !text.trim()) {
    throw new CliError('INVALID_ARGUMENT', 'Usage: reply <thread id> --text "<answer>" [--agent "<name>"]');
  }
  const auth = await requireAuth(server, { startSignIn: false });
  const agent = typeof args.options.agent === 'string' ? args.options.agent : detectAgent();
  return authed<Json>(server, auth, 'POST', `/api/v1/comments/${encodeURIComponent(thread)}/replies`, {
    body: text,
    agent,
  });
}

/** The teams you are in, with your role in each. Teams are created and managed in the web app. */
export async function teamsCommand(server: string): Promise<Json> {
  const auth = await requireAuth(server, { startSignIn: false });
  return authed<Json>(server, auth, 'GET', '/api/v1/teams');
}

/** Temporary links of an artifact: list them, or revoke one. Creating them is for the web app (it widens access). */
export async function links(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  if (!ref) throw new CliError('INVALID_ARGUMENT', 'Usage: links <link> [--revoke <link id>]');
  const id = parseArtifactRef(ref);
  const auth = await requireAuth(server, { startSignIn: false });
  const revoke = args.options.revoke;
  if (typeof revoke === 'string') {
    return authed<Json>(server, auth, 'DELETE', `/api/v1/artifacts/${id}/links/${encodeURIComponent(revoke)}`);
  }
  return authed<Json>(server, auth, 'GET', `/api/v1/artifacts/${id}/links`);
}

export async function restore(server: string, args: ParsedArgs): Promise<Json> {
  const ref = args.positional[1];
  if (!ref) throw new CliError('INVALID_ARGUMENT', 'Usage: restore <link>');
  const auth = await requireAuth(server, { startSignIn: false });
  return authed<Json>(server, auth, 'POST', `/api/v1/artifacts/${parseArtifactRef(ref)}/restore`);
}
