// The built-in privacy policy at /privacy. It is generated from the configuration and the instance settings, so it
// describes the instance as it runs: its sign-in methods, providers and retention. Operators with a policy of their
// own set PRIVACY_POLICY_URL, and /privacy redirects there.
import type { Locale, Messages } from '@artifact-center/core';
import type { Context } from 'hono';
import type { Config } from '../config';
import type { AppContext } from '../context';
import { escapeHtml } from '../gateway/pages';
import type { Env } from '../lib/http';
import { getInstanceSettings } from '../services/quotas';

const REPOSITORY = 'https://github.com/FreeJolan/artifact-center';
const GOOGLE_POLICY = 'https://developers.google.com/terms/api-services-user-data-policy';
/** Days a session lasts after it was last used (Better Auth `session.expiresIn`, see auth/auth.ts). */
const SESSION_DAYS = 30;

type Block = { p: Messages } | { list: Messages[] };
interface Section {
  title: Messages;
  blocks: Block[];
}

const both = (en: string, zh: string): Messages => ({ en, zh });

function joinList(items: string[], locale: Locale): string {
  if (locale === 'zh') return items.join('、');
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** Escapes text, then turns `**bold**` and `[label](href)` into markup. Hrefs are http(s), mailto or same-site. */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:|\/)[^)\s]*)\)/g, (_, label: string, href: string) => {
      const external = /^https?:/.test(href);
      return `<a href="${href}"${external ? ' rel="noopener"' : ''}>${label}</a>`;
    });
}

function signInMethods(config: Config): Messages[] {
  const methods: Messages[] = [];
  if (config.github) methods.push(both('GitHub', 'GitHub'));
  if (config.google) methods.push(both('Google', 'Google'));
  if (config.oidc) methods.push(both(config.oidc.name, config.oidc.name));
  if (config.email) methods.push(both('a link sent to your email address', '发到你邮箱的登录链接'));
  return methods;
}

function providers(config: Config): Messages[] {
  const list: Messages[] = [];
  if (config.privacy.hosting) {
    const name = config.privacy.hosting;
    list.push(
      both(
        `**${name}**: hosting, and the request logs that come with it.`,
        `**${name}**：托管服务，以及随之产生的请求日志。`,
      ),
    );
  }
  let database: string | null = null;
  try {
    if (new URL(config.databaseUrl).hostname.endsWith('.neon.tech')) database = 'Neon';
  } catch {
    // Not a URL (tests); described generically below.
  }
  list.push(
    database
      ? both(
          `**${database}**: the database (accounts, settings, comments, records of who opened what).`,
          `**${database}**：数据库（账号、设置、评论、访问记录）。`,
        )
      : both(
          '**A PostgreSQL database** run by the administrators or a provider they chose: accounts, settings, comments, records of who opened what.',
          '**PostgreSQL 数据库**，由管理员自己运行或选择的服务商提供：账号、设置、评论、访问记录。',
        ),
  );
  const { storage } = config;
  if (storage.kind === 'local') {
    list.push(both('**The server’s own disk**: the files you publish.', '**服务器自己的磁盘**：你发布的文件。'));
  } else {
    const host = storage.endpoint ? new URL(storage.endpoint).hostname : 'amazonaws.com';
    const name = host.endsWith('.r2.cloudflarestorage.com')
      ? 'Cloudflare R2'
      : host.endsWith('amazonaws.com')
        ? 'Amazon S3'
        : null;
    list.push(
      name
        ? both(`**${name}**: the files you publish.`, `**${name}**：你发布的文件。`)
        : both('**S3-compatible object storage**: the files you publish.', '**兼容 S3 的对象存储**：你发布的文件。'),
    );
  }
  if (config.email)
    list.push(both('**Resend**: sign-in links and notification emails.', '**Resend**：登录链接和通知邮件。'));
  const signIn = [config.github ? 'GitHub' : null, config.google ? 'Google' : null, config.oidc?.name ?? null].filter(
    (name): name is string => Boolean(name),
  );
  if (signIn.length > 0) {
    list.push(
      both(
        `**${joinList(signIn, 'en')}**: signing you in, when you choose ${signIn.length > 1 ? 'one of them' : 'it'}.`,
        `**${joinList(signIn, 'zh')}**：你选择用它登录时，负责验证你的身份。`,
      ),
    );
  }
  return list;
}

function contactLink(config: Config): Messages {
  const contact = config.privacy.contact;
  if (!contact) return both('the administrators of this instance', '这个实例的管理员');
  const href = contact.kind === 'email' ? `mailto:${contact.value}` : contact.value;
  return both(`[${contact.value}](${href})`, `[${contact.value}](${href})`);
}

async function sections(ctx: AppContext): Promise<Section[]> {
  const { config } = ctx;
  const { trashDays } = await getInstanceSettings(ctx);
  const contact = contactLink(config);
  const methods = signInMethods(config);
  const methodList = (locale: Locale) =>
    joinList(
      methods.map((m) => m[locale]),
      locale,
    );
  const days = config.accessLogDays;

  const result: Section[] = [
    {
      title: both('Who runs this instance', '谁在运行这个实例'),
      blocks: [
        {
          p: both(
            `This instance is run by its administrators, who decide who may sign in and publish. [Artifact Center](${REPOSITORY}) is the open-source software it runs; the software sends nothing to its authors.`,
            `这个实例由它的管理员运行，管理员决定谁可以登录和发布。它运行的是开源软件 [Artifact Center](${REPOSITORY})，软件本身不会向作者发送任何数据。`,
          ),
        },
        {
          p: config.privacy.contact
            ? both(
                `For privacy questions and requests, contact ${contact.en}.`,
                `有关隐私的问题和请求，请联系 ${contact.zh}。`,
              )
            : both(
                'For privacy questions and requests, contact the administrators of this instance, for example the person or team who invited you.',
                '有关隐私的问题和请求，请联系这个实例的管理员，比如邀请你使用它的人或团队。',
              ),
        },
      ],
    },
    {
      title: both('What this instance stores', '这个实例保存哪些数据'),
      blocks: [
        {
          list: [
            both(
              `**Your account**: your name, email address and profile picture, from the way you sign in (${methodList('en')}). It keeps the sign-in provider’s ID for your account, to recognise you next time, but not the access tokens the provider issues.`,
              `**你的账号**：你的姓名、邮箱和头像，来自你登录的方式（${methodList('zh')}）。它会保存登录服务商给你账号的 ID，以便下次认出你，但不保存服务商签发的访问令牌。`,
            ),
            both(
              '**Signed-in devices**: for each browser or command-line tool you sign in with, its IP address and user agent (browser or program name) at sign-in, and for the command-line tool the computer name it reports. You see them under Settings and can sign any of them out.',
              '**已登录的设备**：你用来登录的每个浏览器或命令行工具，在登录时的 IP 地址和 User-Agent（浏览器或程序名）；命令行工具还会有它上报的电脑名称。你可以在“设置”里看到它们，并让任何一个退出登录。',
            ),
            both(
              '**What you create**: files you publish and their titles, descriptions, tags and versions; comments and replies; teams, shares and temporary links; access tokens; and your settings, such as language, theme, notifications and webhooks.',
              '**你创建的内容**：你发布的文件，以及它们的标题、描述、标签和版本；评论和回复；团队、分享和临时链接；访问令牌；以及你的设置，比如语言、主题、通知和 Webhook。',
            ),
            both(
              '**Who opened what**: when someone opens an artifact, which one, when, and how they were let in. Signed-in people are recorded by account. Anonymous visitors are counted with a code computed from their IP address and user agent with a key that changes every day; the address itself is not stored.',
              '**谁打开了什么**：有人打开产物时，记录是哪个产物、什么时间，以及凭什么权限打开。已登录的人按账号记录；匿名访客用一个由 IP 地址和 User-Agent 算出的代码计数，算法用的密钥每天更换，IP 地址本身不保存。',
            ),
            both(
              '**Server logs**: like any website, the servers and the hosting provider log requests (IP address, time, address requested) to run and protect the service.',
              '**服务器日志**：和所有网站一样，服务器和托管服务商会记录请求（IP 地址、时间、请求的地址），用于运行和保护服务。',
            ),
          ],
        },
      ],
    },
    {
      title: both('How it is used', '数据怎么使用'),
      blocks: [
        {
          p: both(
            'Only to provide this service: to sign you in, store what you publish and serve it to the people you choose, show the people who manage an artifact who opened it, send the sign-in links and notifications you ask for, enforce storage limits, and keep the service secure, for example by refusing uploads that contain credentials.',
            '只用于提供这个服务：让你登录；保存你发布的内容，并提供给你选择的人；让管理产物的人看到谁打开过它；发送你需要的登录链接和通知；执行存储限额；以及保障服务安全，比如拒绝包含凭证的上传。',
          ),
        },
        {
          p: both(
            'This instance shows no ads, sells no data, and uses no third-party analytics or tracking. Your data is not used to train AI models.',
            '这个实例不展示广告，不出售数据，也不使用第三方统计或追踪。你的数据不会用于训练 AI 模型。',
          ),
        },
      ],
    },
  ];

  if (config.google) {
    result.push({
      title: both('Signing in with Google', '用 Google 登录'),
      blocks: [
        {
          p: both(
            'When you sign in with Google, this instance asks Google only for your basic profile: your name, email address and profile picture (the openid, email and profile scopes). It uses them to create and recognise your account and to show your name and picture with what you publish and comment on. It does not request any other Google data, does not keep Google’s access tokens, and shares this information only as described on this page.',
            '用 Google 登录时，这个实例只向 Google 获取你的基本资料：姓名、邮箱和头像（openid、email 和 profile 这三个权限范围）。它用这些信息创建和识别你的账号，并在你发布的内容和评论旁显示你的姓名和头像。它不申请任何其他 Google 数据，不保存 Google 的访问令牌，也只按本页说明的方式共享这些信息。',
          ),
        },
        {
          p: both(
            `Its use of information received from Google APIs adheres to the [Google API Services User Data Policy](${GOOGLE_POLICY}), including the Limited Use requirements.`,
            `它对从 Google API 获得的信息的使用，遵守 [Google API 服务用户数据政策](${GOOGLE_POLICY})，包括其中的“有限使用”要求。`,
          ),
        },
        {
          p: both(
            'You can remove its access at any time under [Third-party apps & services](https://myaccount.google.com/connections) in your Google Account. That stops sign-ins with Google; it does not delete your account here.',
            '你随时可以在 Google 账号的[第三方应用和服务](https://myaccount.google.com/connections)里移除它的访问权限。这样以后就不能再用 Google 登录，但不会删除你在这里的账号。',
          ),
        },
      ],
    });
  }

  result.push(
    {
      title: both('Who can see your data', '谁能看到你的数据'),
      blocks: [
        {
          list: [
            both(
              'Artifacts are private when published: only you can open them, until you share them with specific people, publish them in a team, or turn on a link anyone can open.',
              '产物发布时是私密的，只有你能打开；除非你把它分享给指定的人、发布到团队，或者打开任何人都能访问的链接。',
            ),
            both(
              'People who can open an artifact see your name and picture as its publisher and as the author of your comments.',
              '能打开产物的人，会看到你作为发布者和评论作者的姓名和头像。',
            ),
            both(
              'The people who manage an artifact see who opened it and when.',
              '管理产物的人能看到谁在什么时候打开过它。',
            ),
            both(
              'Notifications go where you or your team asked: by email, or to a webhook address you set up (for example a chat app). They include titles, names and comment excerpts. When you share with an email address or invite someone to a team, that address receives an email.',
              '通知会发到你或你的团队指定的地方：邮件，或者你们设置的 Webhook 地址（比如聊天应用）。通知里有标题、姓名和评论摘录。你把产物分享给某个邮箱，或者邀请某人加入团队时，那个邮箱会收到一封邮件。',
            ),
            both(
              'The administrators manage accounts, roles, storage and content on this instance and can take artifacts down. They, and the people who operate its servers, can access stored data when needed to run and protect the service. Beyond that, data is disclosed only when the law requires it.',
              '管理员管理这个实例上的账号、角色、存储和内容，可以下架产物。在运行和保护服务需要时，管理员和运维服务器的人可以访问保存的数据。除此之外，只有法律要求时才会披露数据。',
            ),
          ],
        },
      ],
    },
    {
      title: both('Service providers', '服务商'),
      blocks: [
        {
          p: both(
            'This instance relies on these providers, which process data on its behalf:',
            '这个实例依赖下面这些服务商，它们代表实例处理数据：',
          ),
        },
        { list: providers(config) },
        ...(config.privacy.hosting
          ? []
          : [
              {
                p: both(
                  'Its servers are run by the administrators or a hosting provider they chose.',
                  '服务器由管理员自己运行，或者由他们选择的托管服务商运行。',
                ),
              },
            ]),
      ],
    },
    {
      title: both('Cookies and browser storage', 'Cookie 和浏览器存储'),
      blocks: [
        {
          p: both(
            `Only what the service needs to work: a sign-in cookie on ${config.appHost}, which keeps you signed in for up to ${SESSION_DAYS} days after you last use it; short-lived cookies while you sign in; cookies on the subdomains of ${config.filesDomain} that let you open private artifacts, valid for up to ${config.contentCookieTtl / 3600} hours; and your language and theme choices, kept in your browser. There are no advertising or analytics cookies.`,
            `只有服务运行所需的：${config.appHost} 上的登录 Cookie，最后一次使用后最多保持登录 ${SESSION_DAYS} 天；登录过程中的短期 Cookie；${config.filesDomain} 子域名上让你打开私密产物的 Cookie，最长 ${config.contentCookieTtl / 3600} 小时有效；以及保存在你浏览器里的语言和主题选择。没有广告或统计类 Cookie。`,
          ),
        },
        {
          p: both(
            `Artifacts are made by the people who publish them and may run their own scripts or load content from other sites. Each one runs on its own domain under ${config.filesDomain}, apart from your account; what an artifact itself does is up to its publisher and is not covered by this page.`,
            `产物由发布它的人制作，可能运行自己的脚本，或者加载其他网站的内容。每个产物都运行在 ${config.filesDomain} 下自己的域名上，和你的账号隔离；产物本身做什么由发布者决定，不在本页说明的范围内。`,
          ),
        },
      ],
    },
    {
      title: both('How long it is kept', '保存多久'),
      blocks: [
        {
          list: [
            both(
              'Your account and what you publish: until they are deleted.',
              '你的账号和你发布的内容：保存到被删除为止。',
            ),
            trashDays === null
              ? both(
                  'Deleted artifacts stay in the trash, where they can be restored, until you or an administrator empties it. Their files are then erased from storage within a few days.',
                  '删除的产物会留在回收站里，可以恢复，直到你或管理员清空回收站。之后它们的文件会在几天内从存储中抹除。',
                )
              : both(
                  `Deleted artifacts stay in the trash for ${trashDays} days, where they can be restored, then are removed for good. Their files are erased from storage within a few days after that.`,
                  `删除的产物会在回收站里保留 ${trashDays} 天，期间可以恢复，之后被彻底删除。它们的文件会在随后几天内从存储中抹除。`,
                ),
            both(`Records of who opened what: ${days} days.`, `谁打开了什么的记录：${days} 天。`),
            both(
              `Signed-in devices: until you sign out, or ${SESSION_DAYS} days after last use. A command-line tool’s computer name and address are kept as long as its sign-in lasts.`,
              `已登录的设备：保存到你退出登录，或者最后一次使用后 ${SESSION_DAYS} 天。命令行工具的电脑名称和地址，在它的登录有效期间一直保存。`,
            ),
            both(
              'Sign-in links expire after 10 minutes and command-line sign-in requests after 15; both are deleted within an hour after that.',
              '登录链接 10 分钟后失效，命令行登录请求 15 分钟后失效；失效后一小时内都会被删除。',
            ),
            both(
              'Notifications stay in your inbox until the artifact they are about, or your account, is deleted.',
              '通知会留在你的收件箱里，直到相关的产物或你的账号被删除。',
            ),
            both(
              'Backups kept by the database provider expire on its own schedule.',
              '数据库服务商保留的备份，按它自己的周期过期。',
            ),
          ],
        },
      ],
    },
    {
      title: both('Your choices', '你可以做什么'),
      blocks: [
        {
          list: [
            both(
              'Delete your artifacts, comments, temporary links and access tokens at any time, and sign other devices out under Settings.',
              '随时删除你的产物、评论、临时链接和访问令牌，并在“设置”里让其他设备退出登录。',
            ),
            both(
              `To get a copy of your data, correct it, or delete your account, contact ${contact.en}.`,
              `如果想获取你的数据副本、更正数据或删除账号，请联系 ${contact.zh}。`,
            ),
            both(
              'Removing this instance’s access in your account with a sign-in provider (such as Google or GitHub) stops sign-ins through that provider; it does not delete your data here.',
              '在登录服务商（比如 Google 或 GitHub）的账号里移除这个实例的访问权限，会让你不能再通过它登录，但不会删除你在这里的数据。',
            ),
          ],
        },
      ],
    },
    {
      title: both('Changes', '变更'),
      blocks: [
        {
          p: both(
            `This page is generated from the software and this instance’s settings, and changes with them. Changes to the software are listed in its [release notes](${REPOSITORY}/releases).`,
            `本页根据软件和这个实例的设置生成，会随它们一起变化。软件的变更记录在它的[发布说明](${REPOSITORY}/releases)里。`,
          ),
        },
      ],
    },
  );
  return result;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f5;--fg:#1c2320;--muted:#5a6560;--accent:#0e6a5a;--line:#dde2de}
@media (prefers-color-scheme:dark){:root{--bg:#121614;--fg:#e4e9e6;--muted:#9ba7a1;--accent:#55c2a8;--line:#2b322e}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
padding:32px max(16px,env(safe-area-inset-right)) 48px max(16px,env(safe-area-inset-left))}
header,main,footer{max-width:42rem;margin:0 auto}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:28px;font-size:14px}
header .brand{font-weight:600;color:var(--fg);text-decoration:none}
header nav{display:flex;gap:12px}
a{color:var(--accent)}
h1{font-size:28px;line-height:1.25;margin:0 0 12px}
h2{font-size:19px;margin:32px 0 8px}
p,li{margin:0 0 10px}
ul{padding-left:1.2em;margin:0}
.lead{font-size:17px}
.meta,footer{color:var(--muted);font-size:14px}
footer{margin-top:40px;padding-top:16px;border-top:1px solid var(--line)}
[aria-current]{color:var(--fg);text-decoration:none;font-weight:600}`;

export async function privacyPage(ctx: AppContext, locale: Locale): Promise<string> {
  const { config } = ctx;
  const title = both('Privacy policy', '隐私政策')[locale];
  const lead = both(
    `This policy covers ${config.appHost}, an instance of Artifact Center: software for publishing pages and files and sharing them with links. It describes what this instance stores about you, why, who can see it, and how long it is kept.`,
    `本政策适用于 ${config.appHost}。它是 Artifact Center 的一个实例：一个发布页面和文件、并用链接分享它们的软件。本页说明这个实例保存你的哪些数据、为什么保存、谁能看到，以及保存多久。`,
  )[locale];
  const body = (await sections(ctx))
    .map((section) => {
      const blocks = section.blocks
        .map((block) =>
          'p' in block
            ? `<p>${inline(block.p[locale])}</p>`
            : `<ul>${block.list.map((item) => `<li>${inline(item[locale])}</li>`).join('')}</ul>`,
        )
        .join('\n');
      return `<h2>${escapeHtml(section.title[locale])}</h2>\n${blocks}`;
    })
    .join('\n');
  const languages = (['en', 'zh'] as const)
    .map((code) => {
      const label = code === 'en' ? 'English' : '中文';
      return code === locale
        ? `<a href="?lang=${code}" lang="${code}" aria-current="page">${label}</a>`
        : `<a href="?lang=${code}" lang="${code}" hreflang="${code}">${label}</a>`;
    })
    .join('');
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)} · Artifact Center</title>
<link rel="icon" href="/_artc/favicon.svg" type="image/svg+xml">
<style>${STYLE}</style>
</head>
<body>
<header><a class="brand" href="/">Artifact Center</a><nav aria-label="${locale === 'zh' ? '语言' : 'Language'}">${languages}</nav></header>
<main>
<h1>${escapeHtml(title)}</h1>
<p class="lead">${escapeHtml(lead)}</p>
${body}
</main>
<footer>Artifact Center ${escapeHtml(ctx.version)}</footer>
</body>
</html>`;
}

/** GET /privacy: the operator's policy when PRIVACY_POLICY_URL is set, otherwise the built-in one. */
export async function servePrivacy(ctx: AppContext, c: Context<Env>): Promise<Response> {
  if (ctx.config.privacy.policyUrl) return c.redirect(ctx.config.privacy.policyUrl, 302);
  const asked = c.req.query('lang');
  const locale: Locale = asked === 'en' || asked === 'zh' ? asked : c.get('locale');
  return c.html(await privacyPage(ctx, locale), 200, {
    'Cache-Control': 'no-cache',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    Vary: 'Accept-Language, Cookie',
  });
}
