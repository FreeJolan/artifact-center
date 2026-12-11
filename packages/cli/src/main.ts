import { CliError, parseArgs } from './args';
import {
  commentsCommand,
  deploy,
  edit,
  info,
  links,
  list,
  login,
  logout,
  remove,
  replyCommand,
  restore,
  tagCommand,
  tagsCommand,
  teamsCommand,
  viewerSetting,
  views,
  whoami,
} from './commands';
import { resolveServer } from './config';
import { CLI_VERSION, latestCli } from './http';

const HELP = `Artifact Center CLI ${CLI_VERSION}: publish static sites, HTML reports and files, and get a link.
Output is one JSON object on stdout; progress goes to stderr.

Usage: node artifact-center.mjs <command> [options]

Commands:
  deploy <path>              Publish a directory with index.html, a single .html page, or any single file.
    --update <link>          Publish a new version of an existing artifact (the link stays the same).
    --title <title>          Set the title (otherwise the page <title> or the file name; kept on updates).
    --description <text>     A short description, shown in the lists (kept on updates unless given).
    --tags <tags>            Comma-separated tags (kept on updates unless given; --tags "" removes them).
    --lang <code>            The content's language. New artifact: its main language. With --update: adds or updates
                             that language's version (en, zh, zh-Hant, ja, ko, fr, de, es, pt, ru, it).
    --private                Only you can open it (the default for new artifacts).
    --link                   Anyone with the link can open the latest version (new artifacts only).
    --share <emails>         Also let these people open it after signing in (comma-separated).
    --team <team>            Publish a new artifact to a team space (see \`teams\`); its members can open it.
    --spa | --static         Serve index.html for unknown page paths, or not (detected automatically).
    --force                  With --update: publish even if someone published a newer version meanwhile.
    --allow-secrets          Skip the credential checks. Only when the user explicitly asks for it.
  login                      Start a browser sign-in; prints a link for the user to confirm.
  login --complete [--wait <seconds>]
                             Finish the sign-in after the user confirmed it (waits up to 100 seconds).
  logout                     Sign out on this machine.
  whoami                     Show the server, sign-in state and storage use.
  list [--shared] [--all]    My artifacts; --shared: artifacts shared with me; --all: include deleted ones.
  list --team <team>         A team's artifacts.
    --tag <tag>              Only artifacts with this tag (repeat it for artifacts with all of them).
    --untagged               Only artifacts without tags.
    --search <text>          Only artifacts whose title or description has these words.
  tags [--team <team>] [--shared]
                             The tags in use, with how many artifacts have each, most recently used first.
  tags --rename <tag> --to <new> [--team <team>]
                             Rename a tag on every artifact in my space (or the team's); an existing name merges.
  tag <link> [--add <tags>] [--remove <tags>]
                             Add or remove tags without publishing (comma-separated).
  teams                      The teams I am in, with my role in each.
  comments [<link>] [--all]  Open comment threads on an artifact (--all: resolved ones too), or on everything I manage.
                             Images in comments are downloaded; each comment's \`images\` lists { url, file }.
  reply <thread id> --text "<answer>" [--agent "<name>"]
                             Answer a comment thread as me, labelled with the agent's name.
  info <link>                Details and version history.
  edit <link> [--title <title>] [--description <text>] [--tags <tags>]
                             Change the title, description or tags without publishing.
  views <link>               Who opened it in the last 30 days, and how often.
  header <link> --off | --on The viewer opens it with its bars hidden (--off), or shown (--on, the default).
  toc <link> --off | --on    Turn the viewer's heading navigation off or on for this artifact.
  remove <link> [--purge]    Delete (can be restored); --purge deletes permanently.
  restore <link>             Restore a deleted artifact.
  links <link> [--revoke <id>]
                             Temporary links that open the artifact without an account: list them, or revoke one.
                             They are created in the web app.

Global options:
  --server <url>             Artifact Center server (default: ARTIFACT_CENTER_SERVER, then the skill's server.json).
  --version, --help

Environment:
  ARTIFACT_CENTER_SERVER     Server address.
  ARTIFACT_CENTER_TOKEN      Access token for CI; when set, no sign-in is needed.
  ARTIFACT_CENTER_HOME       Where credentials are stored (default ~/.config/artifact-center).
`;

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export async function run(argv: string[]): Promise<{ output: Record<string, unknown>; exitCode: number }> {
  const log = (message: string) => process.stderr.write(`${message}\n`);
  try {
    const args = parseArgs(argv);
    const command = args.positional[0];
    if (args.options.version) return { output: { ok: true, version: CLI_VERSION }, exitCode: 0 };
    if (args.options.help || !command || command === 'help') {
      process.stderr.write(HELP);
      return { output: { ok: true, help: true }, exitCode: 0 };
    }
    const server = await resolveServer(typeof args.options.server === 'string' ? args.options.server : undefined);
    let output: Record<string, unknown>;
    switch (command) {
      case 'deploy':
      case 'publish':
        output = await deploy(server, args, log);
        break;
      case 'login':
        output = await login(server, args, log);
        break;
      case 'logout':
        output = await logout(server);
        break;
      case 'whoami':
        output = await whoami(server);
        break;
      case 'list':
        output = await list(server, args);
        break;
      case 'info':
        output = await info(server, args);
        break;
      case 'edit':
        output = await edit(server, args);
        break;
      case 'views':
        output = await views(server, args);
        break;
      case 'remove':
        output = await remove(server, args);
        break;
      case 'restore':
        output = await restore(server, args);
        break;
      case 'links':
        output = await links(server, args);
        break;
      case 'teams':
        output = await teamsCommand(server);
        break;
      case 'tags':
        output = await tagsCommand(server, args);
        break;
      case 'tag':
        output = await tagCommand(server, args);
        break;
      case 'comments':
        output = await commentsCommand(server, args);
        break;
      case 'reply':
        output = await replyCommand(server, args);
        break;
      case 'header':
      case 'toc':
        output = await viewerSetting(server, args, command);
        break;
      default:
        throw new CliError('INVALID_ARGUMENT', `Unknown command: ${command}. Run --help for the list.`);
    }
    if (latestCli && compareVersions(latestCli, CLI_VERSION) > 0) {
      output.update = {
        current: CLI_VERSION,
        latest: latestCli,
        message: `A newer skill is available (${latestCli}). Reinstall it from the server: ${server}/skill/install.sh`,
      };
    }
    return { output, exitCode: 0 };
  } catch (error) {
    if (error instanceof CliError) {
      return {
        output: {
          ok: false,
          error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) },
        },
        exitCode: 1,
      };
    }
    return {
      output: { ok: false, error: { code: 'UNEXPECTED_ERROR', message: (error as Error)?.message ?? String(error) } },
      exitCode: 1,
    };
  }
}

const { output, exitCode } = await run(process.argv.slice(2));
process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
process.exitCode = exitCode;
