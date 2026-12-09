// User-facing text in English (the default) and Chinese. Every key must exist in both; a unit test checks this.

const en = {
  'account.menu': 'Account menu',
  cancel: 'Cancel',
  close: 'Close',
  copy: 'Copy',
  copied: 'Copied',
  'copy.manual': 'Copy this text',
  save: 'Save',
  saved: 'Saved',
  loading: 'Loading…',
  'error.generic': 'Something went wrong. Try again.',
  'error.network': 'Could not reach the server. Check your connection and try again.',

  'nav.label': 'Main',
  'nav.mine': 'My artifacts',
  'nav.shared': 'Shared with me',
  'nav.settings': 'Settings',
  'nav.admin': 'Administration',
  'nav.signIn': 'Sign in',
  'nav.signOut': 'Sign out',

  'notFound.title': 'Page not found',
  'notFound.body': 'There is nothing at this address.',
  'notFound.home': 'Go to my artifacts',

  'landing.title': 'Share what your agent builds',
  'landing.lede':
    'Artifact Center gives HTML reports, prototypes, static sites and files from your AI coding agent a link you can share and update. Artifacts are private until you share them.',
  'landing.step1': 'Install the skill for your agents',
  'landing.step2': 'Ask your agent to publish something',
  'landing.prompt': '“Make a Hello World HTML page and publish it to Artifact Center.”',
  'landing.step3': 'Open the link',
  'landing.step3Body':
    'Your agent replies with a link. The first time, it also asks you to confirm the sign-in in your browser.',

  'kind.site': 'SITE',
  'kind.file': 'FILE',
  'visibility.private': 'Private',
  'visibility.link': 'Anyone with the link',
  'visibility.blocked': 'Taken down',

  'list.search': 'Search by title or ID',
  'list.current': 'Current',
  'list.deleted': 'Deleted',
  'list.more': 'Show more',
  'list.noMatch': 'Nothing matches your search.',
  'list.by': 'by {name}',

  'empty.mine.title': 'Nothing published yet',
  'empty.mine.body': 'Install the skill, then ask your agent to publish something:',
  'empty.shared.title': 'Nothing shared with you yet',
  'empty.shared.body': 'Artifacts that other people share with your email address show up here.',
  'empty.deleted.title': 'No deleted artifacts',

  'detail.label': 'Artifact details',
  'detail.title': 'Title',
  'detail.open': 'Open',
  'detail.copyView': 'Copy link',
  'detail.copyDirect': 'Copy direct link',
  'detail.visibility': 'Who can open it',
  'detail.privateHint': 'Only you and the people below, after signing in.',
  'detail.linkHint':
    'Anyone with the link can open the latest version without signing in. Older versions stay private.',
  'detail.widenTitle': 'Let anyone with the link open it?',
  'detail.widenBody':
    'Anyone who has the link will be able to open the latest version without signing in. You can make it private again later, but copies people already saved cannot be taken back.',
  'detail.widenConfirm': 'Allow',
  'detail.shares': 'Shared with',
  'detail.sharesHint': 'These people can open every version after signing in with this email address.',
  'detail.shareAdd': 'Add',
  'detail.shareRemove': 'Remove {email}',
  'detail.shareInvalid': 'Not an email address: {emails}',
  'detail.shared': 'Shared',
  'detail.versions': 'Versions',
  'detail.files': '{count} file(s)',
  'detail.restoredFrom': 'copy of v{number}',
  'detail.latest': 'Latest',
  'detail.rollback': 'Make latest',
  'detail.rolledBack': 'Published a copy of that version as the latest',
  'detail.copyVersion': 'Copy link to this version',
  'detail.delete': 'Delete',
  'detail.deleted': 'Deleted. You can restore it from the Deleted tab.',
  'detail.deletedNotice': 'This artifact is deleted. Nobody can open it until you restore it.',
  'detail.blockedNotice': 'An administrator has taken this artifact down. Nobody can open it.',
  'detail.restore': 'Restore',
  'detail.restored': 'Restored',
  'detail.purge': 'Delete permanently',
  'detail.purgeTitle': 'Delete permanently?',
  'detail.purgeBody': 'The artifact, all its versions and its links are removed for good. This cannot be undone.',
  'detail.purgeType': 'Type {id} to confirm',
  'detail.purged': 'Deleted permanently',

  'viewer.back': 'Back to the list',
  'viewer.version': 'Version',
  'viewer.latestVersion': 'v{number} (latest)',
  'viewer.copyLink': 'Copy link',
  'viewer.openDirect': 'Open directly',
  'viewer.manage': 'Manage',
  'viewer.download': 'Download',
  'viewer.noPreview': 'This kind of file has no preview.',
  'viewer.signIn.title': 'Sign in to view',
  'viewer.signIn.body':
    'This artifact is private, or it does not exist. Sign in to see whether it was shared with you.',
  'viewer.missing.title': 'Not available',
  'viewer.missing.body': 'This artifact does not exist, or it was not shared with you.',

  'preview.truncated': 'Showing the first {size} of {total}.',
  'preview.encoding': 'Decoded as {encoding}.',
  'preview.binary': 'This file is not text. Download it to open it.',
  'preview.empty': 'The file is empty.',
  'preview.items': '{count} items',
  'preview.keys': '{count} keys',
  'preview.jsonInvalid': 'This is not valid JSON: {message}',
  'preview.rowsTruncated': 'Showing the first {count} rows.',
  'preview.columnsTruncated': 'Showing the first {count} columns.',
  'preview.zipName': 'Name',
  'preview.zipSize': 'Size',
  'preview.zipModified': 'Modified',
  'preview.zipTruncated': 'Showing {shown} of {total} entries.',

  'login.title': 'Sign in to Artifact Center',
  'login.subtitle': 'Use the account your team uses for this instance.',
  'login.github': 'Continue with GitHub',
  'login.google': 'Continue with Google',
  'login.oidc': 'Continue with {name}',
  'login.or': 'or',
  'login.emailLabel': 'Email a sign-in link',
  'login.emailSend': 'Send link',
  'login.emailSent': 'If {email} may sign in, a link is on its way. It works once and expires in 10 minutes.',
  'login.invited': 'This instance is open to invited people and to people someone shared an artifact with.',
  'login.noMethods': 'No sign-in method is configured on this instance. Ask its administrator.',
  'login.error.notAllowed':
    'This instance is open to invited people only. Ask an administrator to add your email address.',
  'login.error.unverified':
    'Your email address is not verified with that provider. Verify it there, or use another sign-in method.',
  'login.error.linkExpired': 'That sign-in link has expired or was already used. Request a new one.',
  'login.error.generic': 'Sign-in failed. Try again.',

  'device.title': 'Sign in the command-line tool?',
  'device.intro':
    'A command-line tool asked to sign in to Artifact Center as {email}. Confirm only if you started this yourself.',
  'device.code': 'Code',
  'device.host': 'Computer',
  'device.ip': 'IP address',
  'device.client': 'Program',
  'device.time': 'Requested',
  'device.unknown': 'Unknown',
  'device.warning':
    'If you did not run this, click Deny. Confirming lets that program publish and manage artifacts as you.',
  'device.confirm': 'Confirm',
  'device.deny': 'Deny',
  'device.approved.title': 'Signed in',
  'device.approved.body': 'You can close this page and go back to your agent.',
  'device.denied.title': 'Sign-in denied',
  'device.denied.body': 'The command-line tool was not signed in.',
  'device.missing.title': 'No sign-in code',
  'device.missing.body': 'Open the full link the command-line tool gave you.',
  'device.expired.title': 'This sign-in request has expired',
  'device.expired.body': 'Run the command again to get a new link.',
  'device.used.title': 'Already handled',
  'device.used.body': 'This sign-in request was already confirmed or denied.',

  'settings.appearance': 'Appearance',
  'settings.language': 'Language',
  'settings.followBrowser': 'Browser',
  'settings.theme': 'Theme',
  'settings.system': 'System',
  'settings.light': 'Light',
  'settings.dark': 'Dark',
  'settings.tokens': 'Access tokens',
  'settings.tokensHint':
    'For CI and scripts: set ARTIFACT_CENTER_TOKEN and the command-line tool publishes as you without signing in.',
  'settings.tokensEmpty': 'No access tokens.',
  'settings.tokensViewer': 'Your account cannot publish, so it cannot create access tokens.',
  'settings.tokenNew': 'New token',
  'settings.tokenName': 'Name',
  'settings.tokenExpiry': 'Expires after',
  'settings.tokenCreate': 'Create',
  'settings.tokenCreated': 'Token created',
  'settings.tokenOnce': 'Copy it now. It is shown only once.',
  'settings.tokenUse': 'Set it as the ARTIFACT_CENTER_TOKEN secret in your CI.',
  'settings.days': '{count} days',
  'settings.unnamed': 'Unnamed',
  'settings.expires': 'Expires {date}',
  'settings.lastUsed': 'Used {time}',
  'settings.neverUsed': 'Never used',
  'settings.revoke': 'Revoke',
  'settings.revoked': 'Token revoked',
  'settings.sessions': 'Signed-in devices',
  'settings.browser': 'Browser',
  'settings.cliOn': 'Command-line tool on {host}',
  'settings.current': 'This browser',
  'settings.signedIn': 'Signed in {time}',
  'settings.signOutDevice': 'Sign out',
  'settings.signedOutDevice': 'Signed out',

  'admin.only': 'Only administrators can open this page.',
  'admin.rules': 'Who can sign in',
  'admin.rulesHint':
    'People whose email or domain is listed can sign in and publish. Anyone else can sign in only to open artifacts shared with them. Grey entries come from the server configuration.',
  'admin.fromEnv': 'Set in the server configuration',
  'admin.rulePlaceholder': 'name@example.com or example.com',
  'admin.ruleAdd': 'Add',
  'admin.ruleRemove': 'Remove {value}',
  'admin.ruleRemovedUsers': 'Removed. {count} signed-in account(s) lost publish access.',
  'admin.users': 'People',
  'admin.userSearch': 'Search by name or email',
  'admin.user': 'Person',
  'admin.role': 'Role',
  'admin.joined': 'Joined',
  'admin.roleAuto': 'Automatic ({role})',
  'admin.roleAdmin': 'Administrator',
  'admin.roleMember': 'Member',
  'admin.roleViewer': 'Viewer',
  'admin.role.admin': 'administrator',
  'admin.role.member': 'member',
  'admin.role.viewer': 'viewer',
  'admin.disable': 'Disable',
  'admin.enable': 'Enable',
  'admin.takedown': 'Take down an artifact',
  'admin.takedownHint':
    'Administrators cannot open private artifacts. When an artifact must not be served, take it down by its ID; nobody, including its owner, can open it until you restore it.',
  'admin.blockTitle': 'Take down or restore',
  'admin.blockHint': 'Paste the artifact link or ID.',
  'admin.blockId': 'Artifact link or ID',
  'admin.blockReason': 'Reason (shown to the owner)',
  'admin.block': 'Take down',
  'admin.unblock': 'Restore',
  'admin.blocked': 'Taken down',
  'admin.unblocked': 'Restored',
};

const zh = {
  'account.menu': '账号菜单',
  cancel: '取消',
  close: '关闭',
  copy: '复制',
  copied: '已复制',
  'copy.manual': '复制这段文字',
  save: '保存',
  saved: '已保存',
  loading: '加载中…',
  'error.generic': '出错了，请重试。',
  'error.network': '连不上服务器。请检查网络后重试。',

  'nav.label': '主导航',
  'nav.mine': '我的产物',
  'nav.shared': '分享给我的',
  'nav.settings': '设置',
  'nav.admin': '管理',
  'nav.signIn': '登录',
  'nav.signOut': '退出登录',

  'notFound.title': '页面不存在',
  'notFound.body': '这个地址上没有内容。',
  'notFound.home': '回到我的产物',

  'landing.title': '分享 Agent 做出来的东西',
  'landing.lede':
    'Artifact Center 给 AI 编程 Agent 生成的 HTML 报告、原型、静态站点和文件一个可以分享、可以更新的链接。产物默认私密，分享之后别人才能看。',
  'landing.step1': '给你的 Agent 装上 skill',
  'landing.step2': '让 Agent 发布点东西',
  'landing.prompt': '“做一个 Hello World 的 HTML 页面，发布到 Artifact Center。”',
  'landing.step3': '打开链接',
  'landing.step3Body': 'Agent 会回复一个链接。第一次使用时，它还会请你在浏览器里确认登录。',

  'kind.site': '站点',
  'kind.file': '文件',
  'visibility.private': '私密',
  'visibility.link': '拿到链接就能看',
  'visibility.blocked': '已下架',

  'list.search': '按标题或 ID 搜索',
  'list.current': '当前',
  'list.deleted': '已删除',
  'list.more': '显示更多',
  'list.noMatch': '没有匹配的产物。',
  'list.by': '来自 {name}',

  'empty.mine.title': '还没有发布过东西',
  'empty.mine.body': '装好 skill 后，让 Agent 发布点东西：',
  'empty.shared.title': '还没有人分享给你',
  'empty.shared.body': '别人分享给你邮箱的产物会出现在这里。',
  'empty.deleted.title': '没有已删除的产物',

  'detail.label': '产物详情',
  'detail.title': '标题',
  'detail.open': '打开',
  'detail.copyView': '复制链接',
  'detail.copyDirect': '复制直接链接',
  'detail.visibility': '谁能打开',
  'detail.privateHint': '只有你和下面的人，登录后可以打开。',
  'detail.linkHint': '拿到链接的人不用登录就能打开最新版本。旧版本仍然私密。',
  'detail.widenTitle': '让拿到链接的人都能打开？',
  'detail.widenBody': '拿到链接的人不用登录就能打开最新版本。之后可以改回私密，但别人已经保存的副本收不回来。',
  'detail.widenConfirm': '允许',
  'detail.shares': '分享给',
  'detail.sharesHint': '这些人用这个邮箱登录后，可以打开所有版本。',
  'detail.shareAdd': '添加',
  'detail.shareRemove': '移除 {email}',
  'detail.shareInvalid': '不是邮箱地址：{emails}',
  'detail.shared': '已分享',
  'detail.versions': '版本',
  'detail.files': '{count} 个文件',
  'detail.restoredFrom': '复制自 v{number}',
  'detail.latest': '最新',
  'detail.rollback': '设为最新',
  'detail.rolledBack': '已把这个版本复制成最新版本',
  'detail.copyVersion': '复制这个版本的链接',
  'detail.delete': '删除',
  'detail.deleted': '已删除。可以在“已删除”里恢复。',
  'detail.deletedNotice': '这个产物已删除。恢复之前谁都打不开。',
  'detail.blockedNotice': '这个产物已被管理员下架，谁都打不开。',
  'detail.restore': '恢复',
  'detail.restored': '已恢复',
  'detail.purge': '彻底删除',
  'detail.purgeTitle': '彻底删除？',
  'detail.purgeBody': '产物、它的所有版本和链接都会被永久删除，无法撤销。',
  'detail.purgeType': '输入 {id} 确认',
  'detail.purged': '已彻底删除',

  'viewer.back': '回到列表',
  'viewer.version': '版本',
  'viewer.latestVersion': 'v{number}（最新）',
  'viewer.copyLink': '复制链接',
  'viewer.openDirect': '直接打开',
  'viewer.manage': '管理',
  'viewer.download': '下载',
  'viewer.noPreview': '这种文件没有预览。',
  'viewer.signIn.title': '登录后查看',
  'viewer.signIn.body': '这个产物是私密的，或者不存在。登录后看看它是否分享给了你。',
  'viewer.missing.title': '无法查看',
  'viewer.missing.body': '这个产物不存在，或者没有分享给你。',

  'preview.truncated': '只显示了前 {size}，共 {total}。',
  'preview.encoding': '按 {encoding} 解码。',
  'preview.binary': '这不是文本文件，下载后打开。',
  'preview.empty': '文件是空的。',
  'preview.items': '{count} 项',
  'preview.keys': '{count} 个键',
  'preview.jsonInvalid': '这不是合法的 JSON：{message}',
  'preview.rowsTruncated': '只显示了前 {count} 行。',
  'preview.columnsTruncated': '只显示了前 {count} 列。',
  'preview.zipName': '名称',
  'preview.zipSize': '大小',
  'preview.zipModified': '修改时间',
  'preview.zipTruncated': '显示了 {total} 项中的 {shown} 项。',

  'login.title': '登录 Artifact Center',
  'login.subtitle': '使用团队为这个实例配置的账号。',
  'login.github': '用 GitHub 登录',
  'login.google': '用 Google 登录',
  'login.oidc': '用 {name} 登录',
  'login.or': '或',
  'login.emailLabel': '通过邮件发送登录链接',
  'login.emailSend': '发送链接',
  'login.emailSent': '如果 {email} 可以登录，链接已经发出。链接只能用一次，10 分钟内有效。',
  'login.invited': '这个实例只对受邀的人、以及被分享了产物的人开放。',
  'login.noMethods': '这个实例还没有配置登录方式，请联系管理员。',
  'login.error.notAllowed': '这个实例只对受邀的人开放。请联系管理员添加你的邮箱。',
  'login.error.unverified': '你的邮箱在这个登录方式里还没有验证。请先去那里验证，或者换一种登录方式。',
  'login.error.linkExpired': '这个登录链接已过期或已使用，请重新获取。',
  'login.error.generic': '登录失败，请重试。',

  'device.title': '允许命令行工具登录？',
  'device.intro': '有一个命令行工具请求以 {email} 的身份登录 Artifact Center。只有确定是你自己刚发起的，才点确认。',
  'device.code': '验证码',
  'device.host': '电脑',
  'device.ip': 'IP 地址',
  'device.client': '程序',
  'device.time': '发起时间',
  'device.unknown': '未知',
  'device.warning': '如果不是你发起的，请点“拒绝”。确认后，那个程序就能以你的身份发布和管理产物。',
  'device.confirm': '确认',
  'device.deny': '拒绝',
  'device.approved.title': '已登录',
  'device.approved.body': '可以关掉这个页面，回到 Agent 了。',
  'device.denied.title': '已拒绝',
  'device.denied.body': '命令行工具没有登录。',
  'device.missing.title': '缺少验证码',
  'device.missing.body': '请打开命令行工具给出的完整链接。',
  'device.expired.title': '这个登录请求已过期',
  'device.expired.body': '重新运行命令，获取新的链接。',
  'device.used.title': '已经处理过了',
  'device.used.body': '这个登录请求已经被确认或拒绝。',

  'settings.appearance': '外观',
  'settings.language': '语言',
  'settings.followBrowser': '跟随浏览器',
  'settings.theme': '主题',
  'settings.system': '跟随系统',
  'settings.light': '浅色',
  'settings.dark': '深色',
  'settings.tokens': '访问令牌',
  'settings.tokensHint': '给 CI 和脚本用：设置 ARTIFACT_CENTER_TOKEN 后，命令行工具不用登录就能以你的身份发布。',
  'settings.tokensEmpty': '没有访问令牌。',
  'settings.tokensViewer': '你的账号不能发布，所以不能创建访问令牌。',
  'settings.tokenNew': '新建令牌',
  'settings.tokenName': '名称',
  'settings.tokenExpiry': '有效期',
  'settings.tokenCreate': '创建',
  'settings.tokenCreated': '令牌已创建',
  'settings.tokenOnce': '现在就复制，它只显示这一次。',
  'settings.tokenUse': '在 CI 里把它设成 ARTIFACT_CENTER_TOKEN 密钥。',
  'settings.days': '{count} 天',
  'settings.unnamed': '未命名',
  'settings.expires': '{date} 过期',
  'settings.lastUsed': '{time}用过',
  'settings.neverUsed': '从未使用',
  'settings.revoke': '撤销',
  'settings.revoked': '令牌已撤销',
  'settings.sessions': '已登录的设备',
  'settings.browser': '浏览器',
  'settings.cliOn': '{host} 上的命令行工具',
  'settings.current': '当前浏览器',
  'settings.signedIn': '{time}登录',
  'settings.signOutDevice': '退出登录',
  'settings.signedOutDevice': '已退出登录',

  'admin.only': '只有管理员能打开这个页面。',
  'admin.rules': '谁可以登录',
  'admin.rulesHint':
    '邮箱或域名在名单里的人可以登录并发布。其他人只能在别人分享给他们之后登录查看。灰色的条目来自服务端配置。',
  'admin.fromEnv': '来自服务端配置',
  'admin.rulePlaceholder': 'name@example.com 或 example.com',
  'admin.ruleAdd': '添加',
  'admin.ruleRemove': '移除 {value}',
  'admin.ruleRemovedUsers': '已移除。{count} 个已登录的账号失去了发布权限。',
  'admin.users': '用户',
  'admin.userSearch': '按名字或邮箱搜索',
  'admin.user': '用户',
  'admin.role': '角色',
  'admin.joined': '加入时间',
  'admin.roleAuto': '自动（{role}）',
  'admin.roleAdmin': '管理员',
  'admin.roleMember': '成员',
  'admin.roleViewer': '只能查看',
  'admin.role.admin': '管理员',
  'admin.role.member': '成员',
  'admin.role.viewer': '只能查看',
  'admin.disable': '停用',
  'admin.enable': '启用',
  'admin.takedown': '下架产物',
  'admin.takedownHint':
    '管理员打不开私密产物。某个产物不能再对外提供时，按 ID 下架它；在你恢复之前，包括所有者在内谁都打不开。',
  'admin.blockTitle': '下架或恢复',
  'admin.blockHint': '粘贴产物的链接或 ID。',
  'admin.blockId': '产物链接或 ID',
  'admin.blockReason': '原因（所有者能看到）',
  'admin.block': '下架',
  'admin.unblock': '恢复',
  'admin.blocked': '已下架',
  'admin.unblocked': '已恢复',
};

export const DICTIONARIES = { en, zh };
const SUPPORTED = ['en', 'zh'];

export function languagePreference() {
  try {
    const value = localStorage.getItem('artc.language');
    return SUPPORTED.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

let current = null;

export function locale() {
  if (current) return current;
  const preference = languagePreference();
  if (preference !== 'auto') {
    current = preference;
    return current;
  }
  const browser = (navigator.languages ?? [navigator.language]).map((tag) => String(tag).toLowerCase().split('-')[0]);
  current = browser.find((tag) => SUPPORTED.includes(tag)) ?? 'en';
  return current;
}

export function applyLanguage() {
  document.documentElement.lang = locale() === 'zh' ? 'zh-CN' : 'en';
  // Server-rendered pages (sign-in redirects, the private artifact gate) read this cookie.
  // biome-ignore lint/suspicious/noDocumentCookie: one plain preference cookie; the Cookie Store API is not in Safari or Firefox.
  document.cookie = `artc_lang=${locale()}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

export function setLanguage(value) {
  try {
    if (value === 'auto') localStorage.removeItem('artc.language');
    else localStorage.setItem('artc.language', value);
  } catch {
    // Only this page then.
  }
  current = null;
  applyLanguage();
  window.dispatchEvent(new Event('artc:language'));
}

/** Looks up a message in the current language, falling back to English, and fills `{name}` placeholders. */
export function t(key, vars) {
  const dictionary = DICTIONARIES[locale()] ?? en;
  const template = dictionary[key] ?? en[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
}
