import { env } from '../../config/env';

export interface EmailMessage {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  text: string;
}

export interface EmailSender {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_TIMEOUT_MS = 10_000;

/** Sends transactional email through Brevo's v3 API. */
export class BrevoEmailSender implements EmailSender {
  readonly name = 'brevo';

  constructor(
    private readonly apiKey: string,
    private readonly sender: { email: string; name: string },
    private readonly fetchFn: typeof fetch = globalThis.fetch
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), BREVO_TIMEOUT_MS);

    let response: Response;
    try {
      response = await this.fetchFn(BREVO_SEND_URL, {
        method: 'POST',
        headers: {
          'api-key': this.apiKey,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sender: this.sender,
          to: [message.to],
          subject: message.subject,
          htmlContent: message.html,
          textContent: message.text,
          tags: ['password-reset'],
        }),
        signal: controller.signal,
      });
    } catch (err: unknown) {
      throw new EmailDeliveryError(
        `Brevo request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      // Brevo error bodies contain a code and message, never our API key.
      const detail = await response.text().catch(() => '');
      throw new EmailDeliveryError(
        `Brevo rejected the email (HTTP ${response.status}): ${detail.slice(0, 300)}`,
        response.status
      );
    }
  }
}

/** Keeps sent messages in memory. Used by automated tests; never sends email. */
export class InMemoryEmailSender implements EmailSender {
  readonly name = 'memory';
  readonly outbox: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.outbox.push(message);
    // Bounded so a long-running test server cannot grow without limit.
    if (this.outbox.length > 200) this.outbox.shift();
  }

  latestFor(email: string): EmailMessage | undefined {
    const target = email.trim().toLowerCase();
    return [...this.outbox].reverse().find((m) => m.to.email.toLowerCase() === target);
  }
}

/**
 * Development fallback when Brevo is not configured: prints the email so the
 * reset link can be used locally. Never selected in production.
 */
export class ConsoleEmailSender implements EmailSender {
  readonly name = 'console';

  async send(message: EmailMessage): Promise<void> {
    console.log(
      `[Email:dev] To: ${message.to.email}\n[Email:dev] Subject: ${message.subject}\n${message.text}`
    );
  }
}

export function createEmailSender(config = env): EmailSender | null {
  if (config.NODE_ENV === 'test') {
    return new InMemoryEmailSender();
  }
  if (config.BREVO_API_KEY && config.EMAIL_FROM_ADDRESS) {
    return new BrevoEmailSender(config.BREVO_API_KEY, {
      email: config.EMAIL_FROM_ADDRESS,
      name: config.EMAIL_FROM_NAME,
    });
  }
  if (config.NODE_ENV === 'development') {
    return new ConsoleEmailSender();
  }
  // Production without Brevo: email-dependent features are disabled.
  return null;
}

export const emailSender = createEmailSender();
