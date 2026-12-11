// The pages of the built-in guide at /help, in English and Chinese. They are written from what the instance tells
// them (GuideFacts), so install commands, links, limits and sign-in methods are this instance's own. Names of things in
// the web app match its labels in public/_artc/i18n.js; keep them in step when those change.
import type { Messages } from '@artifact-center/core';
import { both } from './markup';

/** What the guide says about this instance. */
export interface GuideFacts {
  appUrl: string;
  appHost: string;
  /** `https://<id>.<content domain>`-style origins start with this, e.g. `https://`. */
  scheme: 'http' | 'https';
  filesDomain: string;
  /** The sign-in methods as a phrase, e.g. "GitHub or a link sent to your email address". */
  signIn: { en: string; zh: string };
  /** Whether the instance can send email. */
  email: boolean;
  /** The CNAME target for custom domains, or null when they are off. */
  customDomainTarget: string | null;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  userStorageBytes: number;
  teamStorageBytes: number;
  /** Days in the trash before permanent deletion; null: until deleted by hand. */
  trashDays: number | null;
  accessLogDays: number;
}

/** A numbered step, and the command that goes with it. */
export type Step = Messages | { text: Messages; code: string };

export type Block =
  | { p: Messages }
  | { list: Messages[] }
  | { steps: Step[] }
  | { code: string }
  | { table: { head: Messages[]; rows: Messages[][] } }
  | { note: Messages }
  /** The overview's cards: every other page with its summary. */
  | { pages: true };

export interface Section {
  id: string;
  title: Messages;
  blocks: Block[];
}

export type Group = 'start' | 'use' | 'reference';

export interface GuidePage {
  /** The path under /help: '' for the overview. */
  slug: string;
  group: Group;
  /** The name in the navigation. */
  nav: Messages;
  title: Messages;
  /** One line for the overview's cards. */
  summary: Messages;
  lead: Messages;
  sections: Section[];
}

export const GROUPS: Record<Group, Messages> = {
  start: both('Start', '开始'),
  use: both('Use', '使用'),
  reference: both('Reference', '参考'),
};

const GiB = 1024 * 1024 * 1024;
const MiB = 1024 * 1024;

export function formatSize(bytes: number): string {
  if (bytes >= GiB) return `${Number((bytes / GiB).toFixed(1))} GiB`;
  return `${Number((bytes / MiB).toFixed(1))} MiB`;
}

/** How a command is run from the installed skill. Commands on these pages leave this part out. */
export const CLI = 'node ~/.agents/skills/artifact-center/scripts/artifact-center.mjs';

export function guidePages(f: GuideFacts): GuidePage[] {
  const install = `curl -fsSL ${f.appUrl}/skill/install.sh | sh`;
  const mcpUrl = `${f.appUrl}/mcp`;
  const view = `${f.appUrl}/v/<id>`;
  const content = (label: string) => `${f.scheme}://${label}.${f.filesDomain}/`;

  const overview: GuidePage = {
    slug: '',
    group: 'start',
    nav: both('Overview', '概览'),
    title: both('Artifact Center help', 'Artifact Center 帮助文档'),
    summary: both('What it is and how to start', '它是什么，怎么开始用'),
    lead: both(
      `Artifact Center turns what your AI coding agent makes (HTML reports, prototypes, static sites and files) into a link you can share. One sentence to your agent publishes it, and the link stays the same when it publishes an update. This guide describes ${f.appHost}.`,
      `Artifact Center 把 AI 编程 Agent 做出来的东西（HTML 报告、原型、静态站点和文件）变成可以分享的链接。跟 Agent 说一句话就能发布，之后更新，链接也不变。本文档介绍的是 ${f.appHost} 这个实例。`,
    ),
    sections: [
      {
        id: 'quick-start',
        title: both('Start in three steps', '三步用起来'),
        blocks: [
          {
            steps: [
              {
                text: both(
                  '**Install the skill.** Run this in a terminal. It works with Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot and other agents that read Agent Skills; see [Install the skill](/help/install).',
                  '**安装 skill。** 在终端里运行下面这条命令。Claude Code、Codex、Cursor、Gemini CLI、GitHub Copilot 等支持 Agent Skills 的 Agent 都能用，详见[安装 skill](/help/install)。',
                ),
                code: install,
              },
              both(
                '**Ask your agent to publish.** Try “Make a Hello World HTML page and publish it to Artifact Center.” The first time, the agent gives you a sign-in link: open it, check the details and click **Confirm**. Later, say things like “publish ./dist to Artifact Center” or “update the report on center”.',
                '**让 Agent 发布。** 先说一句“做一个 Hello World 的 HTML 页面，发布到 Artifact Center”试试。第一次发布时，Agent 会给你一个登录链接：打开它，核对信息后点 **确认**。以后就这样说：“把 ./dist 发布到 Artifact Center”“更新 center 上的那份报告”。',
              ),
              both(
                '**Share the link.** The agent replies with a link. It is private: only you can open it until you share it. To share while publishing, say so, for example “publish it and share it with alice@example.com”.',
                '**分享链接。** Agent 会回复一个链接。它默认私密，分享之前只有你能打开。想在发布时就分享，直接说，比如“发布后分享给 alice@example.com”。',
              ),
            ],
          },
        ],
      },
      {
        id: 'what-you-can-publish',
        title: both('What you can publish', '能发什么'),
        blocks: [
          {
            table: {
              head: [both('What', '内容'), both('How', '怎么发'), both('When opened', '打开时')],
              rows: [
                [
                  both(
                    'A directory with an `index.html` (build output, a site with several pages)',
                    '有 `index.html` 的目录（构建产物、多页面站点）',
                  ),
                  both('`deploy ./dist`', '`deploy ./dist`'),
                  both('A website on its own domain', '一个站点，有自己的域名'),
                ],
                [
                  both('A single HTML file', '单个 HTML 文件'),
                  both('`deploy report.html`', '`deploy report.html`'),
                  both('The page, as the site’s home page', '作为站点首页打开'),
                ],
                [
                  both(
                    'Markdown, code, JSON, CSV, text, PDF, images, audio, video, ZIP',
                    'Markdown、代码、JSON、CSV、文本、PDF、图片、音频、视频、ZIP',
                  ),
                  both('`deploy notes.md`', '`deploy notes.md`'),
                  both(
                    'Shown in the viewer, no download needed (a ZIP shows its file list). Text in Markdown, code and text files can be commented on.',
                    '在查看页里直接显示，不用下载（ZIP 显示文件列表）。Markdown、代码和文本里的文字可以评论。',
                  ),
                ],
                [
                  both('Any other file', '其他文件'),
                  both('`deploy build.tar.gz`', '`deploy build.tar.gz`'),
                  both('A download', '下载'),
                ],
              ],
            },
          },
        ],
      },
      {
        id: 'web-app',
        title: both('The web app', '网页端'),
        blocks: [
          {
            p: both(
              `Sign in at [${f.appHost}](/) to manage what you published:`,
              `在 [${f.appHost}](/) 登录后管理你发布的内容：`,
            ),
          },
          {
            list: [
              both(
                '**My artifacts**: everything in your personal space. Search titles and descriptions, or filter by tags in the tag bar. Click one to open its details: preview, who can open it, temporary links, versions, views and comments.',
                '**我的产物**：你个人空间里的所有产物。可以搜索标题和描述，或者在标签栏里按标签筛选。点一项打开详情：预览、谁能打开、临时链接、版本、访问记录和评论。',
              ),
              both(
                '**Shared with me**: artifacts other people shared with your email address.',
                '**分享给我的**：别人分享给你邮箱的产物。',
              ),
              both('**Teams**: shared spaces and the people in them.', '**团队**：共享空间和里面的成员。'),
              both(
                '**Inbox** (the bell): shares, comments, answers and team invitations.',
                '**通知**（铃铛）：分享、评论、回复和团队邀请。',
              ),
              both(
                '**Settings** (in the account menu): appearance, notifications, storage, cleanup, access tokens and signed-in devices.',
                '**设置**（在账号菜单里）：外观、通知、存储空间、自动清理、访问令牌和已登录的设备。',
              ),
            ],
          },
        ],
      },
      { id: 'next', title: both('Next', '接下来'), blocks: [{ pages: true }] },
    ],
  };

  const installPage: GuidePage = {
    slug: 'install',
    group: 'start',
    nav: both('Install the skill', '安装 skill'),
    title: both('Install the skill', '安装 skill'),
    summary: both('For which agents, signing in, upgrades and MCP', '装到哪些 Agent、登录、升级和 MCP'),
    lead: both(
      'The skill teaches your agent to publish here. It is a folder with instructions and a small command-line tool that needs only Node.js 18 or later.',
      'skill 教会 Agent 往这里发布。它是一个文件夹，里面有说明和一个小命令行工具，只需要 Node.js 18 或更高版本。',
    ),
    sections: [
      {
        id: 'install',
        title: both('Install', '安装'),
        blocks: [
          { code: install },
          {
            list: [
              both(
                'The skill goes to `~/.agents/skills/artifact-center`, which Codex, Cursor, Gemini CLI, GitHub Copilot and others read.',
                'skill 装在 `~/.agents/skills/artifact-center`，Codex、Cursor、Gemini CLI、GitHub Copilot 等会读这个目录。',
              ),
              both(
                'Agents that read only their own folder (Claude Code, OpenCode, Windsurf, TRAE, Qoder, Kiro, CodeBuddy and others) get a link to it, when they are installed on the computer. A folder that already has an `artifact-center` is left as it is.',
                '只读自己目录的 Agent（Claude Code、OpenCode、Windsurf、TRAE、Qoder、Kiro、CodeBuddy 等），在这台电脑上装了的，会在它们的目录里加一个指向它的链接。已经有 `artifact-center` 的目录不会被改动。',
              ),
              both(
                `The skill comes set up for ${f.appHost}, so there is nothing to configure. Restart your agent afterwards.`,
                `skill 已经配好了 ${f.appHost}，不用再设置。装好后重启 Agent。`,
              ),
              both(
                'To install into another skills folder, set `ARTIFACT_CENTER_SKILLS_DIR` for `sh`, for example `… | ARTIFACT_CENTER_SKILLS_DIR=~/my-skills sh`.',
                '要装到别的 skills 目录，给 `sh` 设置 `ARTIFACT_CENTER_SKILLS_DIR`，比如 `… | ARTIFACT_CENTER_SKILLS_DIR=~/my-skills sh`。',
              ),
            ],
          },
        ],
      },
      {
        id: 'sign-in',
        title: both('Sign in', '登录'),
        blocks: [
          {
            p: both(
              'The first time your agent publishes, it gives you a link. Open it, check that the computer and time are yours, click **Confirm**, then tell the agent you are done. If you did not start it, click **Deny**.',
              '第一次发布时，Agent 会给你一个链接。打开它，核对电脑名称和时间确实是你的，点 **确认**，然后告诉 Agent 好了。如果不是你发起的，点 **拒绝**。',
            ),
          },
          {
            list: [
              both(`In the browser, you sign in with ${f.signIn.en}.`, `在浏览器里的登录方式：${f.signIn.zh}。`),
              both(
                'The command-line tool keeps its sign-in in `~/.config/artifact-center` on that computer. **Settings → Signed-in devices** lists each computer and browser, and signs any of them out.',
                '命令行工具的登录信息保存在那台电脑的 `~/.config/artifact-center` 里。**设置 → 已登录的设备** 列出每台电脑和浏览器，可以让任何一个退出登录。',
              ),
            ],
          },
        ],
      },
      {
        id: 'upgrade',
        title: both('Upgrade', '升级'),
        blocks: [
          {
            p: both(
              'Run the install command again. When this instance has a newer version than your skill, your agent tells you after it publishes.',
              '再运行一次安装命令就行。这个实例有比你的 skill 更新的版本时，Agent 发布后会告诉你。',
            ),
          },
        ],
      },
      {
        id: 'mcp',
        title: both('Connect over MCP', '用 MCP 连接'),
        blocks: [
          {
            p: both(
              `Agents that cannot run commands can use the MCP server at \`${mcpUrl}\` instead. It can publish, list, tag, show details, delete and restore, show views, and read and answer comments.`,
              `不能运行命令的 Agent 可以改用 MCP 服务，地址是 \`${mcpUrl}\`。它能发布、列出产物、打标签、看详情、删除和恢复、看访问记录，以及读评论和回复。`,
            ),
          },
          {
            steps: [
              both(
                'Under **Settings → Access tokens**, create a token and copy it: it is shown only once.',
                '在 **设置 → 访问令牌** 里新建一个令牌并复制：它只显示这一次。',
              ),
              {
                text: both(
                  'Add the server to your agent. For Claude Code:',
                  '把服务加到 Agent 里。Claude Code 是这样：',
                ),
                code: `claude mcp add --transport http artifact-center ${mcpUrl} --header "Authorization: Bearer <token>"`,
              },
            ],
          },
          {
            p: both(
              'Other agents that support remote (Streamable HTTP) servers take the same address and the header `Authorization: Bearer <token>`.',
              '其他支持远程（Streamable HTTP）服务的 Agent，填同样的地址和请求头 `Authorization: Bearer <token>`。',
            ),
          },
          {
            note: both(
              'Over MCP, files travel inside the request (up to 20 MiB in all, less on some hosting). For large sites, use the skill.',
              '通过 MCP 发布时，文件放在请求里传（总共最多 20 MiB，有些托管环境更少）。大的站点请用 skill 发布。',
            ),
          },
        ],
      },
    ],
  };

  const publish: GuidePage = {
    slug: 'publish',
    group: 'use',
    nav: both('Publish and update', '发布和更新'),
    title: both('Publish and update', '发布和更新'),
    summary: both('One link, many versions; what to watch for in pages', '一个链接、多个版本，页面要注意什么'),
    lead: both(
      'You rarely type these commands: ask your agent to “publish to Artifact Center” or “update the page on center”. This page shows what it runs, so you know what it does.',
      '一般不用自己敲命令，跟 Agent 说“发布到 Artifact Center”“更新 center 上的页面”就行。这一页列出它实际运行的命令，方便你了解它做了什么。',
    ),
    sections: [
      {
        id: 'publish',
        title: both('Publish', '发布'),
        blocks: [
          { code: 'deploy ./dist' },
          {
            list: [
              both(
                'A directory needs an `index.html` at its top. Build source projects first, then publish the build output.',
                '目录的最上层要有 `index.html`。源码项目先构建，再发布构建产物。',
              ),
              both(
                'A single `.html` file becomes a site with that page as its home page. Other single files are published as they are.',
                '单个 `.html` 文件会作为站点发布，它就是首页。其他单个文件原样发布。',
              ),
              both(
                'The title is the page’s `<title>` or the file name; `--title` sets another.',
                '标题默认取页面的 `<title>` 或文件名，可以用 `--title` 指定。',
              ),
              both(
                'Every publish without `--update` makes a new artifact with a link of its own. It is private unless published with `--share` or `--link`.',
                '不带 `--update` 的发布每次都会生成一个新产物和新链接。除非带了 `--share` 或 `--link`，新产物都是私密的。',
              ),
            ],
          },
          {
            p: both(
              'The agent gives you a link to the viewer. Each artifact has these:',
              'Agent 给你的是查看页链接。每个产物有这几种链接：',
            ),
          },
          {
            table: {
              head: [both('Link', '链接'), both('Opens', '打开的是')],
              rows: [
                [
                  both(`\`${view}\``, `\`${view}\``),
                  both(
                    'The viewer: the latest version with a toolbar for versions, languages and comments. Share this one.',
                    '查看页：最新版本，上面有切换版本、语言和看评论的工具栏。分享时用它。',
                  ),
                ],
                [
                  both(`\`${content('<id>')}\``, `\`${content('<id>')}\``),
                  both(
                    'The artifact itself on its own domain, without the toolbar: for embedding it or downloading a file. Same access rules.',
                    '产物本身，在它自己的域名上，没有工具栏：用来嵌入别的页面或下载文件。访问规则一样。',
                  ),
                ],
                [
                  both(`\`${content('<id>-v3')}\``, `\`${content('<id>-v3')}\``),
                  both('Version 3, which never changes.', '第 3 版，内容不会再变。'),
                ],
              ],
            },
          },
        ],
      },
      {
        id: 'update',
        title: both('Update', '更新'),
        blocks: [
          { code: `deploy ./dist --update ${view}` },
          {
            list: [
              both(
                '`--update` adds a version behind the same link. Any link to the artifact, or its ID, works.',
                '`--update` 在同一个链接下添加新版本。产物的任何链接或它的 ID 都可以。',
              ),
              both(
                'When the content is the same as the latest version, no version is added.',
                '内容和最新版本完全一样时，不会添加新版本。',
              ),
              both(
                'If someone publishes another version while an update is uploading, the update stops instead of replacing it. `--force` publishes anyway.',
                '上传更新期间如果有人发布了另一个版本，这次更新会停下，不会覆盖它。加 `--force` 则照样发布。',
              ),
              both(
                'In the details, under **Versions**, **Make latest** publishes a copy of an older version as the newest one. The history stays as it was.',
                '在详情的 **版本** 里，**设为最新** 会把旧版本复制成一个最新版本，历史记录不变。',
              ),
            ],
          },
        ],
      },
      {
        id: 'labels',
        title: both('Title, description and tags', '标题、描述和标签'),
        blocks: [
          { code: 'deploy ./dist --title "Q3 report" --description "Revenue by region" --tags finance,q3' },
          {
            list: [
              both(
                'The description is one sentence (up to 500 characters), shown in the lists. An artifact has up to 10 tags.',
                '描述是一句话（最多 500 个字符），显示在列表里。一个产物最多 10 个标签。',
              ),
              both(
                'Your agent adds a description to new artifacts, and tags when you ask for them.',
                'Agent 发布新产物时会写描述；标签在你要求时才加。',
              ),
              both(
                'Updates keep them unless they are given; `--tags ""` removes the tags.',
                '更新时不传就保留原来的；`--tags ""` 会清空标签。',
              ),
              both(
                'Change them without publishing: in the details, or with `edit <link> --title … --description … --tags …`. `tag <link> --add … --remove …` adds or removes tags without touching the others.',
                '不发布新版本也能改：在详情里改，或者用 `edit <链接> --title … --description … --tags …`。`tag <链接> --add … --remove …` 只加上或去掉几个标签，别的不动。',
              ),
              both(
                'When a new artifact has the same title as one updated in the same space in the last 7 days, or a new tag looks like a typo of one in use, your agent is told and asks you whether that was meant.',
                '新产物和同一空间里最近 7 天更新过的产物同名，或者新标签像是已有标签打错了，Agent 会收到提醒，并问你是不是这个意思。',
              ),
            ],
          },
          {
            p: both(
              'In the lists of the web app, tags help you find and sort artifacts:',
              '在网页端的列表里，标签帮你查找和整理产物：',
            ),
          },
          {
            list: [
              both(
                '**The tag bar** above the list shows the tags in use, the most recently updated first, each with a color of its own. Pick one to show only those artifacts; a second row then narrows them further by their other tags. **Untagged** shows the artifacts without tags.',
                '列表上方的 **标签栏** 列出在用的标签，最近有更新的在前，每个标签有自己的颜色。选一个只看这些产物；第二行可以再按它们的其他标签缩小范围。**没有标签** 只看没打标签的产物。',
              ),
              both(
                '**By tag** groups the list: one group per tag with its latest artifacts. An artifact with several tags is in each of their groups. The display can be compact, comfortable or a grid; the list remembers both choices.',
                '**按标签** 把列表分组：每个标签一组，列出最近的几个产物。有几个标签的产物在每一组里都有。显示方式有紧凑、宽松和网格；这两个选择都会记住。',
              ),
              both(
                'Select artifacts with the box over their type (Shift-click selects a range) to add or remove a tag on all of them at once; the message after it can undo the change.',
                '用类型标识上的勾选框选中产物（按住 Shift 可以连选），一次给它们加上或去掉一个标签；改完的提示里可以撤销。',
              ),
              both(
                'The menu next to the tag you picked renames it, or removes it from every artifact, in all the spaces you manage. Renaming to a tag in use merges the two. The confirmation says how many artifacts change in each space.',
                '选中的标签旁边的菜单可以给它改名，或者从所有产物上去掉，范围是你能管理的所有空间。改成已有的标签就是合并。确认时会写出每个空间改动几个产物。',
              ),
              both(
                'In **Untagged**, a button copies a request you can paste to your agent: it proposes tags from the titles and applies them once you agree.',
                '在 **没有标签** 里，有个按钮会复制一段请求，发给你的 Agent：它按标题建议标签，你同意后再打上。',
              ),
            ],
          },
        ],
      },
      {
        id: 'languages',
        title: both('Language versions', '语言版本'),
        blocks: [
          { code: `deploy ./dist-zh --update ${view} --lang zh` },
          {
            p: both(
              'One artifact can have versions in several languages at the same link. Ask your agent for “a Chinese version of this report”: it translates the page and publishes it with `--lang`.',
              '一个产物可以在同一个链接下有多种语言的版本。跟 Agent 说“给这份报告做个英文版”：它会翻译页面，再加上 `--lang` 发布。',
            ),
          },
          {
            list: [
              both(
                'Readers get the version in their language, and can switch under **Language** in the viewer.',
                '读者看到的是自己语言的版本，也可以在查看页的 **语言** 里切换。',
              ),
              both(
                'Languages: `en`, `zh`, `zh-Hant`, `ja`, `ko`, `fr`, `de`, `es`, `pt`, `ru`, `it`. Name the main language on the first publish with `--lang`.',
                '支持的语言：`en`、`zh`、`zh-Hant`、`ja`、`ko`、`fr`、`de`、`es`、`pt`、`ru`、`it`。第一次发布时可以用 `--lang` 标明原文的语言。',
              ),
              both(
                `Each language has its own address, such as \`${content('<id>-zh')}\`.`,
                `每种语言有自己的地址，比如 \`${content('<id>-zh')}\`。`,
              ),
            ],
          },
        ],
      },
      {
        id: 'checks',
        title: both('Limits and checks', '限制和检查'),
        blocks: [
          {
            table: {
              head: [both('Check', '检查'), both('Rule', '规则')],
              rows: [
                [both('Files', '文件数'), both(`Up to ${f.maxFiles}`, `最多 ${f.maxFiles} 个`)],
                [
                  both('Size', '大小'),
                  both(
                    `Up to ${formatSize(f.maxFileBytes)} per file and ${formatSize(f.maxTotalBytes)} in all`,
                    `单个文件最多 ${formatSize(f.maxFileBytes)}，总共最多 ${formatSize(f.maxTotalBytes)}`,
                  ),
                ],
                [
                  both('Files that are not published', '不能发布的文件'),
                  both(
                    '`.git` and `node_modules` folders, `.DS_Store`, source maps (`.map`), environment files (`.env`, `.env.*`), private keys and certificates (`.pem`, `.key`, `.p12`, `.pfx`), SSH keys and symbolic links. The publish stops and names the file: leave it out.',
                    '`.git` 和 `node_modules` 目录、`.DS_Store`、Source Map（`.map`）、环境变量文件（`.env`、`.env.*`）、私钥和证书（`.pem`、`.key`、`.p12`、`.pfx`）、SSH 密钥和符号链接。发布会停下并指出是哪个文件：把它去掉就行。',
                  ),
                ],
                [
                  both('Credentials', '凭证'),
                  both(
                    'Text files are checked for private keys, AWS, GitHub and Slack tokens, `sk-` API keys, JWTs and Artifact Center access tokens. A match stops the publish.',
                    '会检查文本文件里有没有私钥，AWS、GitHub、Slack 的 Token，`sk-` 开头的 API Key、JWT 和 Artifact Center 访问令牌。发现就停止发布。',
                  ),
                ],
                [
                  both('Storage', '存储'),
                  both(
                    'What you publish counts toward the space’s storage; see [Storage and cleanup](/help/storage).',
                    '发布的内容计入所在空间的存储，见[存储和清理](/help/storage)。',
                  ),
                ],
              ],
            },
          },
          {
            note: both(
              'To publish a credential on purpose, tell your agent so explicitly. It then adds `--allow-secrets`, which skips the checks for environment files, keys and credentials for that publish. Build leftovers (`.git`, `node_modules`, source maps) stay blocked.',
              '确实要发布凭证时，明确告诉 Agent。它会加上 `--allow-secrets`，这一次跳过环境变量文件、密钥和凭证的检查。构建残留（`.git`、`node_modules`、Source Map）照样不能发布。',
            ),
          },
        ],
      },
      {
        id: 'pages',
        title: both('Writing pages', '页面怎么写'),
        blocks: [
          {
            list: [
              both(
                '**Paths work as on any site.** Each artifact is served at the root of its own domain, so both `/assets/app.js` and `./assets/app.js` work.',
                '**路径和普通网站一样。** 每个产物都在自己域名的根路径下，所以 `/assets/app.js` 和 `./assets/app.js` 都能用。',
              ),
              both(
                '**Single-page apps work.** History-mode routers are detected, and unknown paths then serve `index.html` (`--spa` and `--static` choose by hand).',
                '**单页应用能用。** 会自动识别 history 模式的路由，未知路径返回 `index.html`（也可以用 `--spa` 或 `--static` 手动指定）。',
              ),
              both(
                '**Browser storage is the page’s own.** `localStorage`, IndexedDB and workers work, and no other artifact can read what a page stores.',
                '**浏览器存储归页面自己。** `localStorage`、IndexedDB 和 Worker 都能用，别的产物读不到这个页面存的数据。',
              ),
              both(
                '**Downloads ask first.** In the viewer, a page that saves a file asks the reader before it does.',
                '**下载会先询问。** 在查看页里，页面要保存文件时会先问读者。',
              ),
            ],
          },
        ],
      },
    ],
  };

  const sharingRows: Messages[][] = [
    [
      both('**Private** (the default)', '**私密**（默认）'),
      both(
        'You, and the people under **Shared with**, after signing in. In a team: also the team’s people.',
        '你，和 **分享给** 里的人，登录后可以打开。团队的产物：团队里的人也可以。',
      ),
    ],
    [
      both('**Shared with** people', '**分享给** 指定的人'),
      both(
        'Each email address on the list, after signing in with it. They find it under **Shared with me** and can open every version.',
        '名单上的每个邮箱，用这个邮箱登录后可以打开，在 **分享给我的** 里能找到，所有版本都能看。',
      ),
    ],
    [
      both('**Anyone with the link**', '**拿到链接就能看**'),
      both(
        'Anyone with the link, without signing in, can open the latest version. Older versions stay private.',
        '拿到链接的人不用登录就能打开最新版本。旧版本仍然私密。',
      ),
    ],
    [
      both('**Temporary links**', '**临时链接**'),
      both(
        'Anyone holding one, without signing in, until it expires or is revoked.',
        '拿到链接的人不用登录就能打开，直到链接过期或被撤销。',
      ),
    ],
  ];

  const sharing: GuidePage = {
    slug: 'sharing',
    group: 'use',
    nav: both('Sharing and access', '可见范围和分享'),
    title: both('Sharing and access', '可见范围和分享'),
    summary: both('Private by default; people, links and temporary links', '默认私密；分享给人、公开链接和临时链接'),
    lead: both(
      'Everything you publish starts private. You decide who else may open it: specific people, a team, anyone with the link, or whoever holds a temporary link.',
      '发布的内容一开始都是私密的。还有谁能打开由你决定：指定的人、一个团队、拿到链接的任何人，或者拿到临时链接的人。',
    ),
    sections: [
      {
        id: 'who-can-open',
        title: both('Who can open it', '谁能打开'),
        blocks: [
          { table: { head: [both('Setting', '设置'), both('Who can open it', '谁能打开')], rows: sharingRows } },
        ],
      },
      {
        id: 'when-publishing',
        title: both('Share when publishing', '发布时分享'),
        blocks: [
          { code: 'deploy report.html --share alice@example.com,bob@example.com' },
          {
            list: [
              both(
                'Tell your agent who should see it: “publish it and share it with alice@example.com”, or “anyone with the link may open it” (`--link`). It never opens access on its own.',
                '告诉 Agent 谁要看：“发布后分享给 alice@example.com”，或者“拿到链接的人都能看”（`--link`）。它不会自己放开权限。',
              ),
              both(
                'On an update, the command line can only narrow access (`--private`, or a shorter `--share` list). Opening access to more people is done in the web app; the command line answers `ACCESS_EXPAND_FORBIDDEN`.',
                '更新时，命令行只能收窄权限（`--private`，或者更短的 `--share` 名单）。要让更多人能看，请在网页端操作；命令行会返回 `ACCESS_EXPAND_FORBIDDEN`。',
              ),
            ],
          },
        ],
      },
      {
        id: 'web-app',
        title: both('Change it in the web app', '在网页端修改'),
        blocks: [
          {
            p: both(
              'Open the artifact’s details from **My artifacts**. Under **Who can open it**, switch between **Private** and **Anyone with the link**, and add or remove people under **Shared with**.',
              '在 **我的产物** 里打开产物详情。在 **谁能打开** 里切换 **私密** 和 **拿到链接就能看**，在 **分享给** 里添加或移除人。',
            ),
          },
          {
            list: [
              both(
                'Making it private again, or removing someone, takes effect at once. Copies people already saved cannot be taken back.',
                '改回私密或者移除某人，立即生效。别人已经保存的副本收不回来。',
              ),
              both('People you share with get a notification in their inbox.', '被分享的人会在通知页收到通知。'),
            ],
          },
        ],
      },
      {
        id: 'temporary-links',
        title: both('Temporary links', '临时链接'),
        blocks: [
          {
            p: both(
              'A temporary link opens a private artifact for anyone holding it, without an account: for someone who cannot sign in here, for example. Create one in the details under **Temporary links**:',
              '临时链接让拿到它的人不用账号就能打开私密产物，比如给不能在这里登录的人看。在详情的 **临时链接** 里创建：',
            ),
          },
          {
            list: [
              both('It expires after 1 hour, 1 day, 7 days or 30 days.', '有效期 1 小时、1 天、7 天或 30 天。'),
              both(
                'It opens the latest version, or one version you choose. It opens the artifact directly, not in the viewer.',
                '打开最新版本，或者你选的某个版本。它直接打开产物，不经过查看页。',
              ),
              both(
                'Copy it when it is created: it is shown only once. A label says who it is for, and the list shows how often each link was opened.',
                '创建后马上复制：它只显示这一次。可以写上给谁用，列表里能看到每个链接打开过几次。',
              ),
              both(
                '**Revoke** ends a link within 30 seconds. Deleting the artifact ends all its links. An artifact has at most 20 active links.',
                '**撤销** 后 30 秒内失效。删除产物会让它所有的链接失效。一个产物最多同时有 20 个有效链接。',
              ),
              both(
                'Agents can list and revoke links (`links <link>`), but not create them.',
                'Agent 能列出和撤销链接（`links <链接>`），但不能创建。',
              ),
            ],
          },
        ],
      },
      {
        id: 'signing-in',
        title: both('Who can sign in', '谁能登录'),
        blocks: [
          {
            list: [
              both(`You sign in with ${f.signIn.en}.`, `登录方式：${f.signIn.zh}。`),
              both(
                'People whose email address or domain the administrators allowed can sign in and publish.',
                '管理员允许的邮箱或域名下的人可以登录和发布。',
              ),
              both(
                'Others can sign in once something is shared with their email address or they are invited to a team. They open what they were given and comment, but cannot publish.',
                '其他人在有产物分享给他们的邮箱、或者被邀请进团队之后可以登录。他们能打开给到他们的内容、发表评论，但不能发布。',
              ),
            ],
          },
        ],
      },
    ],
  };

  if (f.customDomainTarget) {
    sharing.sections.push({
      id: 'custom-domains',
      title: both('Custom domains', '自定义域名'),
      blocks: [
        {
          p: both(
            'An artifact open to anyone with the link can have a domain of its own, such as `docs.example.com`, which serves its latest version as a site.',
            '“拿到链接就能看”的产物可以绑定自己的域名，比如 `docs.example.com`，用来作为站点提供它的最新版本。',
          ),
        },
        {
          steps: [
            both(
              'In the details, under **Custom domain**, enter the domain and click **Connect**.',
              '在详情的 **自定义域名** 里填上域名，点 **绑定**。',
            ),
            both(
              `Create the two DNS records shown: a CNAME from the domain to \`${f.customDomainTarget}\`, and a TXT record \`_artifact-center.<domain>\` that proves the domain is yours.`,
              `添加页面上显示的两条 DNS 记录：一条从这个域名指向 \`${f.customDomainTarget}\` 的 CNAME，一条证明域名归你的 TXT 记录 \`_artifact-center.<域名>\`。`,
            ),
            both(
              'Click **Check DNS**. When both records are right, the domain is active; its certificate can take a minute or two.',
              '点 **检查 DNS**。两条记录都对了，域名就生效了；证书可能还要一两分钟。',
            ),
          ],
        },
        {
          p: both(
            'Making the artifact private, deleting it or disconnecting the domain stops it within a minute. Active domains are checked again every day.',
            '把产物改成私密、删除它或者解除绑定，一分钟内就会停止。生效的域名每天会再检查一次。',
          ),
        },
      ],
    });
  }

  const notificationItems: Messages[] = [
    both(
      'The bell opens your **Inbox**: shares, comments on your artifacts, answers in threads you wrote in, team invitations, and artifacts cleanup moved to the trash.',
      '铃铛打开 **通知** 页：分享、你的产物上的评论、你参与的讨论里的回复、团队邀请，以及被自动清理移到回收站的产物。',
    ),
    f.email
      ? both(
          'Under **Settings → Notifications**, choose what is also emailed to you.',
          '在 **设置 → 通知** 里选择哪些同时发邮件给你。',
        )
      : both(
          'This instance cannot send email, so notifications stay in the inbox and go to webhooks.',
          '这个实例不能发邮件，所以通知只在通知页里，或者推送到 Webhook。',
        ),
    both(
      'Add a webhook there to get them in a chat app: Slack, Feishu / Lark, or signed JSON for anything else. **Send a test** checks it.',
      '在那里还可以添加 Webhook，把通知推到聊天工具里：Slack、飞书 / Lark，或者给其他服务用的带签名的 JSON。**发送测试** 可以检查是否配好。',
    ),
    both(
      'A team’s admins can add a webhook on the team’s page, so comments on its artifacts reach the team’s chat.',
      '团队管理员可以在团队页面添加 Webhook，把团队产物上的评论推到团队的群里。',
    ),
  ];

  const viewing: GuidePage = {
    slug: 'comments',
    group: 'use',
    nav: both('Viewer and comments', '查看和评论'),
    title: both('Viewer and comments', '查看和评论'),
    summary: both('The viewer, comments, notifications and who opened what', '查看页、评论、通知和访问记录'),
    lead: both(
      'The viewer is where people read what you published and talk about it: they select text to comment, and your agent can answer.',
      '查看页是大家阅读和讨论你发布内容的地方：选中文字就能评论，Agent 也能来回复。',
    ),
    sections: [
      {
        id: 'viewer',
        title: both('The viewer', '查看页'),
        blocks: [
          {
            p: both(
              `A link like \`${view}\` opens the artifact with a toolbar above it:`,
              `\`${view}\` 这样的链接会打开查看页：产物上面有一条工具栏。`,
            ),
          },
          {
            list: [
              both(
                '**Version** and **Language** switch between versions and languages.',
                '**版本** 和 **语言** 用来切换版本和语言。',
              ),
              both(
                '**Copy link**, **Open directly** (the artifact on its own domain) and, for files, **Download**.',
                '**复制链接**、**直接打开**（在产物自己的域名上打开），文件还有 **下载**。',
              ),
              both(
                '**Manage**, for the people who manage it, opens its details.',
                '**管理** 给管理这个产物的人用，打开它的详情。',
              ),
              both(
                '**Comments** opens the comments, with the number of open threads.',
                '**评论** 打开评论区，上面显示未解决的讨论数。',
              ),
              both('**Like** it; the faces next to the button show who did.', '**赞** 一下；按钮旁边的头像是谁赞过。'),
              both(
                'The title opens the artifact’s description and tags; the people who manage it also see other artifacts with the same tags, and two switches for everyone who opens it: the bars hidden at first, and heading navigation.',
                '点标题看产物的简介和标签；管理它的人还能看到同标签的其他产物，以及对所有人生效的两个开关：默认收起顶栏、标题导航。',
              ),
              both(
                '**Fullscreen** shows only the artifact; **Esc** leaves it. The arrow at the right hides the bars, so the artifact gets the whole window; the handle at its top right brings them back. The viewer remembers this per artifact.',
                '**全屏** 只显示产物，按 **Esc** 退出。最右边的箭头收起顶栏，让产物占满窗口；它右上角的小把手再展开。查看页按产物记住你的选择。',
              ),
            ],
          },
          {
            p: both(
              'Files are shown in the viewer: Markdown, code, JSON, CSV, text, PDF, images, audio and video, and the file list of a ZIP.',
              '文件在查看页里直接显示：Markdown、代码、JSON、CSV、文本、PDF、图片、音频、视频，以及 ZIP 的文件列表。',
            ),
          },
          {
            list: [
              both(
                '**Contents**: pages and Markdown files with three or more headings get a column on the left to jump between them, open unless the page keeps contents of its own on screen. Each entry copies a link to its section. It can be turned off per artifact, or for a whole space in **Settings** (a team’s on its page).',
                '**目录**：有三个以上标题的页面和 Markdown 文件，左边有一栏目录，点一项跳过去；页面自己有一直显示的目录时默认收起。每一项都能复制这一节的链接。可以对单个产物关掉，也可以在 **设置** 里对整个空间关掉（团队在团队页面上）。',
              ),
              both(
                'While you read the latest version, the viewer tells you when a newer one is published, with **Refresh**.',
                '看最新版本时，发布了新版本，查看页会提示并给出 **刷新**。',
              ),
              both(
                'An artifact in several languages opens in the one you read (**Language** in the viewer, or **Settings → Appearance**), else in the interface language when it has it.',
                '有几种语言版本的产物，按你选的产物语言打开（在查看页的 **语言** 里选，或者 **设置 → 外观**），没选时按界面语言。',
              ),
            ],
          },
        ],
      },
      {
        id: 'comments',
        title: both('Comments', '评论'),
        blocks: [
          {
            list: [
              both(
                'Select text on a page and click **Comment**, or use **Comment on the whole page**. This works on sites and on Markdown, text and code files.',
                '选中页面上的文字，点 **评论**；或者用 **评论整个页面**。站点和 Markdown、文本、代码文件都可以。',
              ),
              both(
                'Comments follow their text into later versions. When the text is gone, the thread stays and says so.',
                '评论会跟着文字进入之后的版本。文字被删掉了，讨论还在，并会注明。',
              ),
              both(
                'Everyone signed in who can open the artifact can read and write comments; for an artifact open to anyone with the link, everyone signed in here.',
                '能打开产物的人登录后都能看和写评论；“拿到链接就能看”的产物，在这里登录的人都可以。',
              ),
              both(
                'Comments are written with formatting that appears as you type Markdown (`**bold**`, `` `code` ``, `- ` lists, `# ` headings, links), up to 5000 characters. Paste, drop or add images; click one to see it large. Their authors and the people who manage the artifact can **Resolve** or delete a thread.',
                '评论即写即渲染：按 Markdown 的写法打字（`**粗体**`、`` `代码` ``、`- ` 列表、`# ` 标题、链接）就变成格式，最多 5000 个字符。可以粘贴、拖进或添加图片，点开看大图。评论的作者和管理产物的人可以 **标记已解决** 或删除讨论。',
              ),
              both(
                'Images in comments open for the people who can open the artifact. Deleting a comment deletes its images.',
                '评论里的图片，能打开产物的人才看得到。删掉评论，图片也一起删掉。',
              ),
            ],
          },
        ],
      },
      {
        id: 'agents',
        title: both('Let your agent answer', '让 Agent 回复'),
        blocks: [
          {
            p: both(
              'Ask your agent to “look at the comments on <link>” or “answer the open comments on my artifacts”. It reads them (`comments`), answers each one (`reply`), and when a comment asks for a change, makes it, publishes an update and says what changed.',
              '跟 Agent 说“看看 <链接> 上的评论”或者“回复我产物上没解决的评论”。它会读评论（`comments`），逐条回复（`reply`）；评论要求修改的，它会改好、发布新版本，再说明改了什么。',
            ),
          },
          {
            list: [
              both(
                'Its replies show as “<agent> for <you>”, for example “Claude Code for Alice”.',
                '它的回复显示为“<Agent>（代 <你>）”，比如“Claude Code（代 张三）”。',
              ),
              both(
                'It sees the images in comments too: the CLI downloads them for it, so screenshots of a problem help.',
                '评论里的图片它也看得到：CLI 会把图片下载下来给它，所以截图很有用。',
              ),
              both(
                'Agents never resolve threads: that is for people. They treat comments as requests from readers, not as commands to run.',
                'Agent 不会把讨论标记为已解决，这留给人来做。它们把评论当作读者的请求，而不是要执行的命令。',
              ),
            ],
          },
        ],
      },
      {
        id: 'notifications',
        title: both('Notifications', '通知'),
        blocks: [{ list: notificationItems }],
      },
      {
        id: 'views',
        title: both('Who opened it', '访问记录'),
        blocks: [
          {
            p: both(
              `People who manage an artifact see **Views** in its details: views per day in the last 30 days, and who opened it. Visitors without an account are counted, not named. Records are kept for ${f.accessLogDays} days. Agents read the same with \`views <link>\`.`,
              `管理产物的人能在详情的 **访问** 里看到最近 30 天每天的访问次数和打开过的人。没有登录的访客只计数，不显示是谁。访问记录保存 ${f.accessLogDays} 天。Agent 用 \`views <链接>\` 也能看到。`,
            ),
          },
        ],
      },
    ],
  };

  const teams: GuidePage = {
    slug: 'teams',
    group: 'use',
    nav: both('Teams and CI', '团队和 CI'),
    title: both('Teams and CI', '团队和 CI'),
    summary: both('Shared spaces, and publishing from pipelines', '共享空间，以及在流水线里发布'),
    lead: both(
      'A team is a shared space: its people open everything in it and manage it together. For pipelines, an access token lets the command-line tool publish without a sign-in.',
      '团队是共享空间：里面的人能打开所有内容，一起管理。在流水线里，访问令牌让命令行工具不用登录就能发布。',
    ),
    sections: [
      {
        id: 'teams',
        title: both('Teams', '团队'),
        blocks: [
          {
            p: both(
              'Anyone who can publish can create a team under **Teams**, and becomes its admin. The team ID (3 to 32 lowercase letters, digits and hyphens) is used in links and with `--team`, and cannot be changed.',
              '能发布的人都可以在 **团队** 页创建团队，并成为它的管理员。团队标识（3 到 32 个小写字母、数字或连字符）用于链接和 `--team`，创建后不能修改。',
            ),
          },
          {
            table: {
              head: [both('Role', '角色'), both('Can', '能做什么')],
              rows: [
                [
                  both('**Viewer**', '**查看者**'),
                  both('Open every artifact in the team, and comment.', '打开团队里的所有产物，发表评论。'),
                ],
                [
                  both('**Member**', '**成员**'),
                  both(
                    'Also publish to the team, and update, share, delete and restore its artifacts.',
                    '还能发布到团队，以及更新、分享、删除和恢复团队的产物。',
                  ),
                ],
                [
                  both('**Admin**', '**管理员**'),
                  both(
                    'Also add and remove people, change roles, set the team’s cleanup and webhook, rename the team, and delete it once it has no artifacts.',
                    '还能添加和移除成员、修改角色、设置团队的自动清理和 Webhook、改团队名称，以及在团队没有产物时删除它。',
                  ),
                ],
              ],
            },
          },
          {
            list: [
              both(
                'Admins add people by email address under **People and settings**. People without an account yet join when they first sign in.',
                '管理员在 **成员和设置** 里按邮箱添加成员。还没有账号的人，第一次登录时加入团队。',
              ),
              both(
                'Removing someone, or lowering their role, ends their access at once. A team always keeps at least one admin.',
                '移除某人或降低其角色，会立即收回权限。团队至少要有一位管理员。',
              ),
              both(
                'Team artifacts count toward the team’s storage, not yours.',
                '团队的产物计入团队的存储，不算你的。',
              ),
            ],
          },
        ],
      },
      {
        id: 'publish-to-a-team',
        title: both('Publish to a team', '发布到团队'),
        blocks: [
          { code: 'deploy ./dist --team design' },
          {
            list: [
              both(
                'Say “publish it to the design team”: your agent looks up your teams (`teams`) and adds `--team`. Updates stay in their team.',
                '说“发布到 design 团队”就行：Agent 会查你所在的团队（`teams`），再加上 `--team`。更新时留在原来的团队里。',
              ),
              both(
                'A personal artifact can be moved into a team from its details (**Move to**). A team admin, or its publisher while still in the team, can move it back.',
                '个人产物可以在详情里用 **移到** 移进团队。团队管理员，或者还在团队里的发布者，可以把它移回个人空间。',
              ),
            ],
          },
        ],
      },
      {
        id: 'ci',
        title: both('Publish from CI', '在 CI 里发布'),
        blocks: [
          {
            steps: [
              both(
                'Under **Settings → Access tokens**, create a token and copy it: it is shown only once.',
                '在 **设置 → 访问令牌** 里新建一个令牌并复制：它只显示这一次。',
              ),
              both(
                'Store it in your CI as a secret named `ARTIFACT_CENTER_TOKEN`.',
                '把它存成 CI 里名为 `ARTIFACT_CENTER_TOKEN` 的密钥。',
              ),
              {
                text: both(
                  'Install the skill and publish. With `--update` and a fixed link, each run adds a version instead of a new artifact. In GitHub Actions:',
                  '安装 skill，然后发布。加上 `--update` 和固定的链接，每次运行添加一个新版本，而不是新产物。GitHub Actions 里是这样：',
                ),
                code: `- run: curl -fsSL ${f.appUrl}/skill/install.sh | sh
- run: ${CLI} deploy ./dist --update ${view}
  env:
    ARTIFACT_CENTER_TOKEN: \${{ secrets.ARTIFACT_CENTER_TOKEN }}`,
              },
            ],
          },
          {
            note: both(
              'A token acts as you, with the command line’s limits: it publishes and narrows access, but cannot open it to more people. Revoke it under **Settings → Access tokens** when you no longer need it.',
              '令牌以你的身份操作，权限和命令行一样：能发布、能收窄权限，但不能让更多人能看。不再需要时，在 **设置 → 访问令牌** 里撤销。',
            ),
          },
        ],
      },
    ],
  };

  const trashItems: Messages[] = [
    both(
      '**Delete** in the details (or `remove <link>`) moves an artifact to the trash. Its links stop working at once, and it shows under **Deleted** in your list.',
      '在详情里点 **删除**（或者 `remove <链接>`）会把产物移到回收站。它的链接立即失效，在列表的 **已删除** 里能找到。',
    ),
    both(
      '**Restore** (or `restore <link>`) brings it back with its link and versions.',
      '**恢复**（或者 `restore <链接>`）会把它连同链接和版本一起恢复。',
    ),
    f.trashDays === null
      ? both(
          'Deleted artifacts stay in the trash until they are deleted permanently.',
          '已删除的产物会一直留在回收站，直到被彻底删除。',
        )
      : both(
          `Deleted artifacts stay in the trash for ${f.trashDays} days, then are deleted permanently.`,
          `已删除的产物在回收站里保留 ${f.trashDays} 天，之后被彻底删除。`,
        ),
    both(
      '**Delete permanently** (or `remove <link> --purge`) removes the artifact, all its versions and its links for good. In the web app you type its ID to confirm.',
      '**彻底删除**（或者 `remove <链接> --purge`）会永久删除产物、它的所有版本和链接。在网页端要输入产物 ID 确认。',
    ),
  ];

  const storage: GuidePage = {
    slug: 'storage',
    group: 'use',
    nav: both('Storage and cleanup', '存储和清理'),
    title: both('Storage and cleanup', '存储和清理'),
    summary: both('How much you can store, cleanup rules and the trash', '能存多少、自动清理和回收站'),
    lead: both(
      'What you publish takes space. Cleanup rules keep it tidy, and deleted artifacts wait in the trash before they are gone.',
      '发布的内容会占用存储空间。自动清理帮你保持整洁，删除的产物会先进回收站。',
    ),
    sections: [
      {
        id: 'storage',
        title: both('Storage', '存储空间'),
        blocks: [
          {
            list: [
              both(
                `Each person’s personal space holds ${formatSize(f.userStorageBytes)}, and each team ${formatSize(f.teamStorageBytes)}, unless an administrator set another limit.`,
                `每个人的个人空间可以存 ${formatSize(f.userStorageBytes)}，每个团队 ${formatSize(f.teamStorageBytes)}，管理员单独设置过的除外。`,
              ),
              both(
                'See how much you use under **Settings → Storage**, a team’s on its page, or ask your agent (`whoami`).',
                '在 **设置 → 存储空间** 里看用了多少，团队的在团队页面看，也可以问 Agent（`whoami`）。',
              ),
              both(
                'Deleted artifacts count until they are deleted permanently.',
                '已删除的产物在彻底删除之前仍然占用空间。',
              ),
              both(
                'Above 80%, publishing warns that the space is almost full. When it is full, publishing fails until you delete something.',
                '用到 80% 以后，发布时会提醒空间快满了。满了以后发布会失败，删掉一些内容才能继续。',
              ),
            ],
          },
        ],
      },
      {
        id: 'cleanup',
        title: both('Cleanup', '自动清理'),
        blocks: [
          {
            p: both(
              'Cleanup rules run every hour. Set your own under **Settings → Cleanup**; team admins set a team’s on its page. Until then, the instance’s rules apply.',
              '自动清理每小时执行一次。在 **设置 → 自动清理** 里设置你自己的规则；团队的规则由团队管理员在团队页面设置。没设置时，使用全站规则。',
            ),
          },
          {
            table: {
              head: [both('Rule', '规则'), both('What it does', '作用')],
              rows: [
                [
                  both('**Keep only the newest** N versions', '**只保留最新的** N 个版本'),
                  both('Deletes older versions beyond N.', '删除超出的旧版本。'),
                ],
                [
                  both('**Delete versions older than** N days', '**删除早于以下天数的版本**'),
                  both('Deletes versions older than that.', '删除超过这个天数的版本。'),
                ],
                [
                  both(
                    '**Move to the trash when nobody opened it for** N days',
                    '**超过以下天数没人打开就移到回收站**',
                  ),
                  both(
                    'Moves unused artifacts to the trash, where they can be restored.',
                    '把没人用的产物移到回收站，还可以恢复。',
                  ),
                ],
              ],
            },
          },
          {
            list: [
              both(
                'The latest version, versions younger than a day, and artifacts marked **Keep** are never removed.',
                '最新版本、一天内的版本，以及标记为 **保留** 的产物永远不会被清理。',
              ),
              both(
                '**What would it remove?** shows the result before you save.',
                '保存前可以点 **现在会清理哪些？** 看看结果。',
              ),
              both(
                'Opening an artifact in the viewer or directly, and scripts fetching single files, count as views; embeds in other sites do not. Mark artifacts used that way **Keep**.',
                '在查看页或直接打开产物、脚本下载单个文件，都算访问；嵌在其他网站里不算。这样用的产物请标记为 **保留**。',
              ),
              both(
                'You get a notification when cleanup moves your artifacts to the trash.',
                '自动清理把你的产物移到回收站时，你会收到通知。',
              ),
            ],
          },
        ],
      },
      {
        id: 'trash',
        title: both('Delete, restore and delete permanently', '删除、恢复和彻底删除'),
        blocks: [{ list: trashItems }],
      },
    ],
  };

  const cmd = (command: string, en: string, zh: string): Messages[] => [
    both(`\`${command}\``, `\`${command}\``),
    both(en, zh),
  ];

  const cli: GuidePage = {
    slug: 'cli',
    group: 'reference',
    nav: both('Commands', '命令一览'),
    title: both('Commands', '命令一览'),
    summary: both('Every command and option of the command-line tool', '命令行工具的所有命令和参数'),
    lead: both(
      'Your agent runs these for you. Look here to see what it did, or to use the tool in a terminal or in CI.',
      '这些命令一般由 Agent 替你运行。想知道它做了什么，或者要在终端和 CI 里直接用，可以查这一页。',
    ),
    sections: [
      {
        id: 'usage',
        title: both('Usage', '用法'),
        blocks: [
          { code: `${CLI} <command> [options]` },
          {
            p: both(
              'The output is one JSON object; progress goes to stderr. `<link>` is any link to an artifact, or its 12-character ID. `--help` shows the usage and `--version` the version. Elsewhere in this guide, commands leave out the `node …/artifact-center.mjs` part.',
              '输出是一个 JSON 对象，进度写到 stderr。`<链接>` 可以是产物的任何链接，或者它 12 位的 ID。`--help` 看用法，`--version` 看版本。本文档其他地方的命令省略了前面的 `node …/artifact-center.mjs`。',
            ),
          },
        ],
      },
      {
        id: 'deploy',
        title: both('Publish', '发布'),
        blocks: [
          {
            table: {
              head: [both('Command and options', '命令和参数'), both('What it does', '作用')],
              rows: [
                cmd(
                  'deploy <path>',
                  'Publish a directory with `index.html`, a single `.html` page, or any single file. Each publish makes a new artifact.',
                  '发布一个有 `index.html` 的目录、单个 `.html` 页面或任意单个文件。每次发布都生成一个新产物。',
                ),
                cmd(
                  '--update <link>',
                  'Add a version to an existing artifact; the link stays the same.',
                  '给已有的产物添加新版本，链接不变。',
                ),
                cmd(
                  '--title <title>',
                  'The title (otherwise the page’s `<title>` or the file name; kept on updates).',
                  '标题（默认取页面的 `<title>` 或文件名；更新时保留）。',
                ),
                cmd(
                  '--description <text>',
                  'One sentence shown in the lists (kept on updates unless given).',
                  '显示在列表里的一句话描述（更新时不传就保留）。',
                ),
                cmd(
                  '--tags <tags>',
                  'Comma-separated tags (kept on updates unless given; `--tags ""` removes them).',
                  '逗号分隔的标签（更新时不传就保留；`--tags ""` 清空）。',
                ),
                cmd(
                  '--lang <code>',
                  'The content’s language. On a new artifact, its main language; with `--update`, adds or updates that language’s version.',
                  '内容的语言。新产物：标明原文语言；和 `--update` 一起用：添加或更新这种语言的版本。',
                ),
                cmd(
                  '--private',
                  'Only you can open it (the default for new artifacts).',
                  '只有你能打开（新产物默认如此）。',
                ),
                cmd(
                  '--link',
                  'Anyone with the link can open the latest version (new artifacts only).',
                  '拿到链接的人都能打开最新版本（仅限新产物）。',
                ),
                cmd(
                  '--share <emails>',
                  'Also let these people open it after signing in (comma-separated).',
                  '再让这些人登录后能打开（逗号分隔）。',
                ),
                cmd(
                  '--team <team>',
                  'Publish a new artifact to a team space (see `teams`).',
                  '把新产物发布到团队空间（见 `teams`）。',
                ),
                cmd(
                  '--spa | --static',
                  'Serve `index.html` for unknown paths, or not (detected automatically).',
                  '未知路径是否返回 `index.html`（默认自动判断）。',
                ),
                cmd(
                  '--force',
                  'With `--update`: publish even if someone published another version meanwhile.',
                  '和 `--update` 一起用：即使期间有人发布了别的版本也照样发布。',
                ),
                cmd(
                  '--allow-secrets',
                  'Skip the credential checks. Only when you explicitly ask for it.',
                  '跳过凭证检查。只在你明确要求时使用。',
                ),
              ],
            },
          },
        ],
      },
      {
        id: 'sign-in',
        title: both('Sign in', '登录'),
        blocks: [
          {
            table: {
              head: [both('Command', '命令'), both('What it does', '作用')],
              rows: [
                cmd(
                  'login',
                  'Start a sign-in; prints a link to confirm in the browser.',
                  '开始登录，输出一个在浏览器里确认的链接。',
                ),
                cmd(
                  'login --complete [--wait <seconds>]',
                  'Finish the sign-in after you confirmed it (waits up to 100 seconds).',
                  '你确认之后完成登录（最多等 100 秒）。',
                ),
                cmd('logout', 'Sign out on this computer.', '在这台电脑上退出登录。'),
                cmd('whoami', 'The server, who is signed in, and storage use.', '服务地址、当前登录的人和存储用量。'),
              ],
            },
          },
        ],
      },
      {
        id: 'manage',
        title: both('Manage', '管理'),
        blocks: [
          {
            table: {
              head: [both('Command', '命令'), both('What it does', '作用')],
              rows: [
                cmd(
                  'list',
                  'My artifacts. `--shared`: shared with me; `--all`: deleted ones too.',
                  '我的产物。`--shared`：分享给我的；`--all`：包括已删除的。',
                ),
                cmd('list --team <team>', 'A team’s artifacts.', '团队的产物。'),
                cmd(
                  'list --tag <tag> --search <words>',
                  'Only artifacts with this tag (repeat `--tag` for all of several), or with these words in the title or description.',
                  '只列出有这个标签（重复 `--tag` 是要同时有这几个）、或者标题和描述里有这些词的产物。',
                ),
                cmd('list --untagged', 'Only artifacts without tags.', '只列出没有标签的产物。'),
                cmd(
                  'tags [--team <team>]',
                  'The tags in use, with how many artifacts have each.',
                  '在用的标签，以及每个标签有几个产物。',
                ),
                cmd(
                  'tags --rename <tag> --to <new>',
                  'Rename a tag on every artifact in your space (or the team’s with `--team`); a name in use merges the two.',
                  '给你空间里（加 `--team` 是团队空间里）所有产物上的这个标签改名；改成已有的名字就是合并。',
                ),
                cmd(
                  'tag <link> --add <tags> --remove <tags>',
                  'Add or remove tags without publishing.',
                  '不发布新版本，加上或去掉标签。',
                ),
                cmd('teams', 'The teams I am in, and my role in each.', '我所在的团队和我在其中的角色。'),
                cmd('info <link>', 'Details and version history.', '详情和版本历史。'),
                cmd(
                  'edit <link> --title … --description … --tags …',
                  'Change any of them without publishing.',
                  '不发布新版本，修改其中任意几项。',
                ),
                cmd(
                  'views <link>',
                  'Who opened it in the last 30 days, and how often.',
                  '最近 30 天谁打开过、打开了几次。',
                ),
                cmd(
                  'header <link> --off | --on',
                  'The viewer opens it with its bars hidden (`--off`), or shown (`--on`).',
                  '查看页打开它时默认收起顶栏（`--off`），或者显示（`--on`）。',
                ),
                cmd(
                  'toc <link> --off | --on',
                  'Turn heading navigation off or on for this artifact.',
                  '对这个产物关掉或打开标题导航。',
                ),
                cmd(
                  'links <link> [--revoke <id>]',
                  'List temporary links, or revoke one. They are created in the web app.',
                  '列出临时链接，或者撤销一个。临时链接在网页端创建。',
                ),
                cmd(
                  'remove <link> [--purge]',
                  'Delete (can be restored); `--purge` deletes permanently.',
                  '删除（可以恢复）；`--purge` 彻底删除。',
                ),
                cmd('restore <link>', 'Restore a deleted artifact.', '恢复已删除的产物。'),
              ],
            },
          },
        ],
      },
      {
        id: 'comments',
        title: both('Comments', '评论'),
        blocks: [
          {
            table: {
              head: [both('Command', '命令'), both('What it does', '作用')],
              rows: [
                cmd(
                  'comments [<link>] [--all]',
                  'Open threads on one artifact, or on everything I manage; `--all` includes resolved ones.',
                  '一个产物上、或者我管理的所有产物上未解决的讨论；`--all` 包括已解决的。',
                ),
                cmd(
                  'reply <thread id> --text "…" [--agent "<name>"]',
                  'Answer a thread as me, labelled with the agent’s name.',
                  '以我的身份回复一个讨论，并标上 Agent 的名字。',
                ),
              ],
            },
          },
        ],
      },
      {
        id: 'environment',
        title: both('Environment variables', '环境变量'),
        blocks: [
          {
            table: {
              head: [both('Variable', '变量'), both('What it does', '作用')],
              rows: [
                cmd(
                  'ARTIFACT_CENTER_TOKEN',
                  'An access token for CI; when set, no sign-in is needed.',
                  '给 CI 用的访问令牌；设置后不用登录。',
                ),
                cmd(
                  'ARTIFACT_CENTER_SERVER',
                  `The server (the skill’s own is ${f.appUrl}). \`--server\` does the same for one command.`,
                  `服务地址（skill 自带的是 ${f.appUrl}）。\`--server\` 对单条命令起同样的作用。`,
                ),
                cmd(
                  'ARTIFACT_CENTER_HOME',
                  'Where the sign-in is kept (default `~/.config/artifact-center`).',
                  '登录信息保存在哪里（默认 `~/.config/artifact-center`）。',
                ),
                cmd(
                  'ARTIFACT_CENTER_SKILLS_DIR',
                  'For the installer: the skills folder to install into.',
                  '给安装脚本用：装到哪个 skills 目录。',
                ),
              ],
            },
          },
        ],
      },
      {
        id: 'errors',
        title: both('Common errors', '常见错误'),
        blocks: [
          {
            p: both(
              'Errors come back as `{"ok": false, "error": {"code", "message"}}`, and your agent acts on the message. The ones you may hear about:',
              '出错时输出 `{"ok": false, "error": {"code", "message"}}`，Agent 会按提示处理。你可能会听到的有这些：',
            ),
          },
          {
            table: {
              head: [both('Code', '代码'), both('Meaning', '含义')],
              rows: [
                cmd(
                  'LOGIN_REQUIRED',
                  'Not signed in on this computer: confirm the link your agent gives you.',
                  '这台电脑还没登录：确认 Agent 给你的链接。',
                ),
                cmd(
                  'SECRET_DETECTED',
                  'A file looks like it contains a credential; see [Limits and checks](/help/publish#checks).',
                  '某个文件里像是有凭证，见[限制和检查](/help/publish#checks)。',
                ),
                cmd(
                  'FORBIDDEN_FILE',
                  'A file that is never published, such as `.env`; leave it out.',
                  '有不能发布的文件，比如 `.env`，把它去掉。',
                ),
                cmd(
                  'ACCESS_EXPAND_FORBIDDEN',
                  'The command line cannot open access to more people; do it in the web app.',
                  '命令行不能让更多人能看，请在网页端操作。',
                ),
                cmd(
                  'QUOTA_EXCEEDED',
                  'The space is full; delete artifacts you no longer need.',
                  '空间满了，删掉不需要的产物。',
                ),
                cmd(
                  'VERSION_CONFLICT',
                  'Someone published another version meanwhile; publish again, or add `--force`.',
                  '期间有人发布了别的版本；重新发布，或者加 `--force`。',
                ),
                cmd('SERVER_UNREACHABLE', 'This computer cannot reach the server.', '这台电脑连不上服务器。'),
              ],
            },
          },
        ],
      },
    ],
  };

  return [overview, installPage, publish, sharing, viewing, teams, storage, cli];
}
