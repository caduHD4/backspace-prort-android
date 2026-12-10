/**
 * The words of the account emails, in the languages the web client ships.
 *
 * The server never localizes error text (docs/systems/localization.md), but an
 * email has no client to do it: the message is read in a mail program. The
 * requesting client sends its UI language, and `mailLanguage` maps it onto
 * one of these catalogs, falling back to English.
 */

export type MailLanguage = 'en' | 'pt' | 'de' | 'ru' | 'zh';

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

interface ActionMailWords {
  subject: string;
  greeting: string;
  body: string;
  button: string;
  expiry: string;
  ignore: string;
}

interface Catalog {
  reset: ActionMailWords;
  verify: ActionMailWords;
  /** Placed under the button for mail programs that hide or break it. */
  fallbackLink: string;
}

/**
 * `{{name}}` placeholders: `instance`, `username`, `minutes`, `hours`.
 * Substitution happens before HTML escaping, so a value can never inject markup.
 */
const CATALOGS: Record<MailLanguage, Catalog> = {
  en: {
    reset: {
      subject: 'Reset your {{instance}} password',
      greeting: 'Hi {{username}},',
      body: 'Someone asked to reset the password of your account on {{instance}}. If it was you, choose a new password with the button below.',
      button: 'Choose a new password',
      expiry: 'The link works once and expires in {{minutes}} minutes.',
      ignore: 'If you did not ask for this, ignore this email: your password stays as it is.',
    },
    verify: {
      subject: 'Confirm your email for {{instance}}',
      greeting: 'Hi {{username}},',
      body: 'Confirm that this address belongs to your account on {{instance}}. Once it is confirmed you can use it to reset a forgotten password.',
      button: 'Confirm email address',
      expiry: 'The link expires in {{hours}} hours.',
      ignore: 'If you did not add this address, ignore this email and it will not be linked to any account.',
    },
    fallbackLink: 'If the button does not work, open this link:',
  },
  pt: {
    reset: {
      subject: 'Redefina sua senha do {{instance}}',
      greeting: 'Olá, {{username}},',
      body: 'Alguém pediu para redefinir a senha da sua conta em {{instance}}. Se foi você, escolha uma nova senha pelo botão abaixo.',
      button: 'Escolher nova senha',
      expiry: 'O link funciona uma única vez e expira em {{minutes}} minutos.',
      ignore: 'Se não foi você, ignore este e-mail: sua senha continua a mesma.',
    },
    verify: {
      subject: 'Confirme seu e-mail no {{instance}}',
      greeting: 'Olá, {{username}},',
      body: 'Confirme que este endereço pertence à sua conta em {{instance}}. Depois de confirmado, você pode usá-lo para redefinir uma senha esquecida.',
      button: 'Confirmar endereço de e-mail',
      expiry: 'O link expira em {{hours}} horas.',
      ignore: 'Se você não adicionou este endereço, ignore este e-mail e ele não será vinculado a nenhuma conta.',
    },
    fallbackLink: 'Se o botão não funcionar, abra este link:',
  },
  de: {
    reset: {
      subject: 'Setze dein Passwort für {{instance}} zurück',
      greeting: 'Hallo {{username}},',
      body: 'Jemand hat angefordert, das Passwort deines Kontos auf {{instance}} zurückzusetzen. Wenn du das warst, wähle über die Schaltfläche unten ein neues Passwort.',
      button: 'Neues Passwort wählen',
      expiry: 'Der Link funktioniert einmal und läuft in {{minutes}} Minuten ab.',
      ignore: 'Wenn du das nicht angefordert hast, ignoriere diese E-Mail: Dein Passwort bleibt unverändert.',
    },
    verify: {
      subject: 'Bestätige deine E-Mail-Adresse für {{instance}}',
      greeting: 'Hallo {{username}},',
      body: 'Bestätige, dass diese Adresse zu deinem Konto auf {{instance}} gehört. Danach kannst du damit ein vergessenes Passwort zurücksetzen.',
      button: 'E-Mail-Adresse bestätigen',
      expiry: 'Der Link läuft in {{hours}} Stunden ab.',
      ignore: 'Wenn du diese Adresse nicht hinzugefügt hast, ignoriere diese E-Mail. Sie wird dann mit keinem Konto verknüpft.',
    },
    fallbackLink: 'Falls die Schaltfläche nicht funktioniert, öffne diesen Link:',
  },
  ru: {
    reset: {
      subject: 'Сброс пароля на {{instance}}',
      greeting: 'Здравствуйте, {{username}}!',
      body: 'Кто-то запросил сброс пароля вашей учётной записи на {{instance}}. Если это были вы, задайте новый пароль с помощью кнопки ниже.',
      button: 'Задать новый пароль',
      expiry: 'Ссылка одноразовая и действует {{minutes}} минут.',
      ignore: 'Если вы этого не запрашивали, просто проигнорируйте письмо: пароль останется прежним.',
    },
    verify: {
      subject: 'Подтвердите адрес почты на {{instance}}',
      greeting: 'Здравствуйте, {{username}}!',
      body: 'Подтвердите, что этот адрес принадлежит вашей учётной записи на {{instance}}. После подтверждения через него можно будет сбросить забытый пароль.',
      button: 'Подтвердить адрес',
      expiry: 'Ссылка действует {{hours}} часа.',
      ignore: 'Если вы не добавляли этот адрес, проигнорируйте письмо, и он не будет привязан ни к одной учётной записи.',
    },
    fallbackLink: 'Если кнопка не работает, откройте эту ссылку:',
  },
  zh: {
    reset: {
      subject: '重置你在 {{instance}} 的密码',
      greeting: '{{username}}，你好：',
      body: '有人请求重置你在 {{instance}} 上的账户密码。如果是你本人，请点击下方按钮设置新密码。',
      button: '设置新密码',
      expiry: '该链接仅可使用一次，{{minutes}} 分钟后失效。',
      ignore: '如果这不是你的请求，请忽略此邮件，你的密码不会改变。',
    },
    verify: {
      subject: '确认你在 {{instance}} 的电子邮件地址',
      greeting: '{{username}}，你好：',
      body: '请确认此地址属于你在 {{instance}} 上的账户。确认后，你可以用它来重置忘记的密码。',
      button: '确认电子邮件地址',
      expiry: '该链接将在 {{hours}} 小时后失效。',
      ignore: '如果你没有添加此地址，请忽略此邮件，它不会被关联到任何账户。',
    },
    fallbackLink: '如果按钮无法使用，请打开此链接：',
  },
};

/**
 * Maps a client language tag ('pt-BR', 'zh-Hans', 'de', ...) onto a catalog.
 * Anything unknown, missing or malformed is English.
 */
export function mailLanguage(tag: unknown): MailLanguage {
  if (typeof tag !== 'string') return 'en';
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  switch (primary) {
    case 'pt': return 'pt';
    case 'de': return 'de';
    case 'ru': return 'ru';
    case 'zh': return 'zh';
    default: return 'en';
  }
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAction(words: ActionMailWords, fallbackLink: string, link: string, values: Record<string, string>, lang: MailLanguage): RenderedMail {
  const subject = fill(words.subject, values);
  const paragraphs = [words.greeting, words.body].map((p) => fill(p, values));
  const after = [words.expiry, words.ignore].map((p) => fill(p, values));
  const button = fill(words.button, values);

  const text = [
    ...paragraphs,
    `${button}: ${link}`,
    ...after,
  ].join('\n\n') + '\n';

  // Inline styles only: mail programs drop <style> blocks and external CSS.
  // Colours follow the Aether Drift palette (brand lavender #7c6cf6).
  const p = (s: string) => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(s)}</p>`;
  const html = `<!DOCTYPE html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#13131a;color:#e8e6f0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px">
<div style="max-width:520px;margin:0 auto;background:#1a1a23;border-radius:8px;padding:28px">
${paragraphs.map(p).join('\n')}
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#7c6cf6;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">${escapeHtml(button)}</a></p>
${after.map(p).join('\n')}
<p style="margin:24px 0 0;font-size:12px;color:#9a97a8;line-height:1.5">${escapeHtml(fallbackLink)}<br><a href="${escapeHtml(link)}" style="color:#a99cf8;word-break:break-all">${escapeHtml(link)}</a></p>
</div>
</body></html>
`;
  return { subject, text, html };
}

export function renderPasswordResetMail(args: { lang: MailLanguage; instance: string; username: string; link: string; minutes: number }): RenderedMail {
  const c = CATALOGS[args.lang];
  return renderAction(c.reset, c.fallbackLink, args.link, {
    instance: args.instance,
    username: args.username,
    minutes: String(args.minutes),
  }, args.lang);
}

export function renderEmailVerificationMail(args: { lang: MailLanguage; instance: string; username: string; link: string; hours: number }): RenderedMail {
  const c = CATALOGS[args.lang];
  return renderAction(c.verify, c.fallbackLink, args.link, {
    instance: args.instance,
    username: args.username,
    hours: String(args.hours),
  }, args.lang);
}
