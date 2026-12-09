import type { Config } from '../config';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type EmailSender = (message: EmailMessage) => Promise<void>;

/** Sends email through the Resend HTTP API. */
export function resendSender(config: NonNullable<Config['email']>, fetchImpl: typeof fetch = fetch): EmailSender {
  return async (message) => {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Resend returned ${response.status}: ${detail.slice(0, 200)}`);
    }
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** The sign-in link email, in English and Chinese in one message (the recipient may not have chosen a language yet). */
export function signInEmail(to: string, url: string, host: string): EmailMessage {
  const subject = 'Sign in to Artifact Center · 登录 Artifact Center';
  const text = [
    `Use this link to sign in to Artifact Center at ${host}. It expires in 10 minutes and works once.`,
    '',
    url,
    '',
    `点击这个链接登录 ${host} 上的 Artifact Center。链接 10 分钟内有效，只能用一次。`,
    '',
    "If you didn't ask to sign in, ignore this email. 如果不是你本人操作，忽略这封邮件即可。",
  ].join('\n');
  const link = escapeHtml(url);
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;line-height:1.6;color:#1c2320">
<p>Use this link to sign in to Artifact Center at ${escapeHtml(host)}. It expires in 10 minutes and works once.</p>
<p>点击这个链接登录 ${escapeHtml(host)} 上的 Artifact Center。链接 10 分钟内有效，只能用一次。</p>
<p><a href="${link}" style="display:inline-block;padding:10px 16px;background:#0e6a5a;color:#fff;border-radius:6px;text-decoration:none">Sign in · 登录</a></p>
<p style="color:#5a6560;font-size:13px">If you didn't ask to sign in, ignore this email. 如果不是你本人操作，忽略这封邮件即可。</p>
</body></html>`;
  return { to, subject, text, html };
}
