import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// config.ts reads process.env at module load, so each case sets the variables
// and re-imports a fresh copy of the module.
async function loadConfig(): Promise<typeof import('./config.js')['config']> {
  vi.resetModules();
  const mod = await import('./config.js');
  return mod.config;
}

const KEYS = ['MAIL_TRANSPORT', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'APP_URL', 'PUBLIC_ORIGIN', 'DOMAIN'] as const;
const saved = new Map<string, string | undefined>(KEYS.map((k) => [k, process.env[k]]));

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
});

afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('config.mail', () => {
  it('is off without SMTP_HOST, and recovery is then unavailable', async () => {
    process.env.DOMAIN = 'chat.example.test';
    const config = await loadConfig();
    expect(config.mail.transport).toBe('none');
    expect(config.mail.enabled).toBe(false);
  });

  it('defaults to smtp with STARTTLS on 587 and a no-reply sender on DOMAIN', async () => {
    process.env.DOMAIN = 'chat.example.test';
    process.env.SMTP_HOST = 'smtp.example.test';
    const config = await loadConfig();
    expect(config.mail).toMatchObject({
      transport: 'smtp',
      from: 'Backspace <no-reply@chat.example.test>',
      appUrl: 'https://chat.example.test',
      enabled: true,
      smtp: { host: 'smtp.example.test', port: 587, secure: false },
    });
  });

  it('uses implicit TLS on 465', async () => {
    process.env.DOMAIN = 'chat.example.test';
    process.env.SMTP_HOST = 'smtp.example.test';
    process.env.SMTP_PORT = '465';
    expect((await loadConfig()).mail.smtp.secure).toBe(true);
  });

  it('points links at APP_URL first, then PUBLIC_ORIGIN, without a trailing slash', async () => {
    process.env.MAIL_TRANSPORT = 'log';
    process.env.MAIL_FROM = 'x@example.test';
    process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:3005';
    expect((await loadConfig()).mail.appUrl).toBe('http://127.0.0.1:3005');
    process.env.APP_URL = 'http://localhost:5173/';
    expect((await loadConfig()).mail.appUrl).toBe('http://localhost:5173');
  });

  it('is not enabled when links have nowhere to point', async () => {
    process.env.MAIL_TRANSPORT = 'log';
    process.env.MAIL_FROM = 'x@example.test';
    const config = await loadConfig();
    expect(config.mail.appUrl).toBeUndefined();
    expect(config.mail.enabled).toBe(false);
  });

  it('refuses to boot on a mistyped or incomplete setting', async () => {
    process.env.MAIL_TRANSPORT = 'sendmail';
    await expect(loadConfig()).rejects.toThrow(/MAIL_TRANSPORT/);
    process.env.MAIL_TRANSPORT = 'smtp';
    await expect(loadConfig()).rejects.toThrow(/SMTP_HOST/);
    process.env.SMTP_HOST = 'smtp.example.test';
    await expect(loadConfig()).rejects.toThrow(/MAIL_FROM/);
    process.env.MAIL_FROM = 'x@example.test';
    process.env.APP_URL = 'chat.example.test';
    await expect(loadConfig()).rejects.toThrow(/APP_URL/);
  });
});
