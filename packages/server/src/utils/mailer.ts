import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { config } from '../config.js';

/**
 * Outgoing mail (docs/systems/auth.md, "Email and password recovery").
 *
 * One transport per process, built on first use from `config.mail`. Tests
 * install their own with `setMailTransportForTests` and read what was sent.
 */

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** The subset of Fastify's logger the mailer writes to. */
export interface MailLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface MailSender {
  send(mail: OutgoingMail, log: MailLogger): Promise<void>;
}

class SmtpSender implements MailSender {
  private transporter: Transporter | null = null;

  private getTransporter(): Transporter {
    if (!this.transporter) {
      const { host, port, secure, user, pass } = config.mail.smtp;
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        // Refuse to send credentials over a connection that did not upgrade.
        requireTLS: !secure,
        auth: user ? { user, pass: pass ?? '' } : undefined,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      });
    }
    return this.transporter;
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.getTransporter().sendMail({
      from: config.mail.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  }
}

/**
 * `MAIL_TRANSPORT=log`: the message goes to the server log instead of a mail
 * server. The text part is logged whole, links included, which is the point:
 * it lets the flow run end to end without an SMTP account.
 */
class LogSender implements MailSender {
  async send(mail: OutgoingMail, log: MailLogger): Promise<void> {
    log.info({ mailTo: mail.to, mailSubject: mail.subject, mailText: mail.text }, '[mail] MAIL_TRANSPORT=log, message not sent');
  }
}

let configuredSender: MailSender | null = null;
let testSender: MailSender | null = null;

function getSender(): MailSender | null {
  if (testSender) return testSender;
  if (configuredSender) return configuredSender;
  switch (config.mail.transport) {
    case 'smtp': configuredSender = new SmtpSender(); break;
    case 'log': configuredSender = new LogSender(); break;
    case 'none': return null;
  }
  return configuredSender;
}

/** Tests only: route every message to `replacement` (null restores the configured transport). */
export function setMailTransportForTests(replacement: MailSender | null): void {
  testSender = replacement;
}

/**
 * Where links in account emails point: `APP_URL`, `PUBLIC_ORIGIN` or
 * `https://DOMAIN`, never the request's host. Undefined when none is set.
 */
export function mailLinkOrigin(): string | undefined {
  return config.mail.appUrl;
}

/** Whether account emails can be sent: a transport, and an origin for their links. */
export function isMailEnabled(): boolean {
  return (testSender !== null || config.mail.transport !== 'none') && config.mail.appUrl !== undefined;
}

/**
 * Sends one message. Resolves to whether it was handed to the transport;
 * never throws, because every caller sends after the state change it reports
 * has already been committed, and a mail server being down must not turn
 * that into a 500.
 */
export async function sendMail(mail: OutgoingMail, log: MailLogger): Promise<boolean> {
  const s = getSender();
  if (!s) return false;
  try {
    await s.send(mail, log);
    return true;
  } catch (err) {
    log.error({ err, mailSubject: mail.subject }, '[mail] sending failed');
    return false;
  }
}
