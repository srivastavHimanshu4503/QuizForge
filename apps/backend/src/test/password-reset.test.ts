import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app';
import { db } from '../db';
import { passwordResetTokens, users } from '../db/schema';
import { env, getProductionConfigErrors } from '../config/env';
import {
  BrevoEmailSender,
  ConsoleEmailSender,
  createEmailSender,
  EmailDeliveryError,
  emailSender,
  InMemoryEmailSender,
} from '../services/email/email.service';
import {
  buildResetEmail,
  passwordResetService,
  RESET_TOKEN_TTL_MS,
} from '../services/password-reset.service';
import { AUTH_COOKIE_NAME } from '../plugins/auth.plugin';

const outbox = emailSender as InMemoryEmailSender;
const uniqueEmail = (prefix: string) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@reset.test`;

function tokenFromEmail(text: string): string {
  const match = text.match(/reset-password\?token=([A-Za-z0-9_\-%]+)/);
  if (!match) throw new Error('No reset link in email');
  return decodeURIComponent(match[1]!);
}

describe('Brevo email sender', () => {
  it('sends the documented v3 request with the API key header', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{"messageId":"m1"}', { status: 201 }));
    const sender = new BrevoEmailSender(
      'test-brevo-key',
      { email: 'noreply@example.com', name: 'QuizForge' },
      fetchFn as unknown as typeof fetch
    );

    await sender.send({
      to: { email: 'learner@example.com', name: 'Learner' },
      subject: 'Subject line',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect(init.headers['api-key']).toBe('test-brevo-key');
    expect(JSON.parse(init.body)).toMatchObject({
      sender: { email: 'noreply@example.com', name: 'QuizForge' },
      to: [{ email: 'learner@example.com', name: 'Learner' }],
      subject: 'Subject line',
      htmlContent: '<p>Hello</p>',
      textContent: 'Hello',
    });
  });

  it('reports rejected requests without leaking the API key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 })
    );
    const sender = new BrevoEmailSender(
      'secret-brevo-key',
      { email: 'noreply@example.com', name: 'QuizForge' },
      fetchFn as unknown as typeof fetch
    );

    const error = await sender
      .send({ to: { email: 'a@example.com' }, subject: 's', html: 'h', text: 't' })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect((error as EmailDeliveryError).status).toBe(401);
    expect((error as Error).message).not.toContain('secret-brevo-key');
  });

  it('chooses the sender from configuration', () => {
    const base = { ...env, BREVO_API_KEY: undefined, EMAIL_FROM_ADDRESS: undefined };
    expect(createEmailSender({ ...base, NODE_ENV: 'test' })).toBeInstanceOf(InMemoryEmailSender);
    expect(createEmailSender({ ...base, NODE_ENV: 'development' })).toBeInstanceOf(ConsoleEmailSender);
    // Production never falls back to printing reset links.
    expect(createEmailSender({ ...base, NODE_ENV: 'production' })).toBeNull();
    expect(
      createEmailSender({
        ...base,
        NODE_ENV: 'production',
        BREVO_API_KEY: 'key',
        EMAIL_FROM_ADDRESS: 'noreply@example.com',
      })
    ).toBeInstanceOf(BrevoEmailSender);
  });

  it('requires a sender address when Brevo is configured in production', () => {
    const config = {
      ...env,
      NODE_ENV: 'production' as const,
      JWT_SECRET: 'a'.repeat(40),
      BREVO_API_KEY: 'key',
      EMAIL_FROM_ADDRESS: undefined,
    };
    expect(getProductionConfigErrors({ JWT_SECRET: config.JWT_SECRET }, config)).toContain(
      'EMAIL_FROM_ADDRESS must be set to a Brevo-verified sender when BREVO_API_KEY is configured.'
    );
  });

  it('escapes the display name in the HTML email body', () => {
    const email = buildResetEmail('<img src=x onerror=alert(1)>', 'https://app.example/reset-password?token=t');
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img');
  });
});

describe('Password reset flow', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const register = async (email: string, password = 'OriginalPass123!') => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password, displayName: 'Reset Tester' },
    });
    expect(res.statusCode).toBe(201);
    const cookie = res.cookies.find((c) => c.name === AUTH_COOKIE_NAME)!;
    return `${cookie.name}=${cookie.value}`;
  };

  const requestReset = (email: string) =>
    app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email } });

  it('reports that reset is available', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/config' });
    expect(JSON.parse(res.payload).data.passwordResetEnabled).toBe(true);
  });

  it('gives the same response for unknown and known accounts', async () => {
    const known = uniqueEmail('known');
    await register(known);
    const unknown = uniqueEmail('unknown');

    const knownRes = await requestReset(known);
    const unknownRes = await requestReset(unknown);

    expect(knownRes.statusCode).toBe(200);
    expect(unknownRes.statusCode).toBe(200);
    expect(JSON.parse(unknownRes.payload)).toEqual(JSON.parse(knownRes.payload));
    expect(outbox.latestFor(unknown)).toBeUndefined();
    expect(outbox.latestFor(known)).toBeDefined();
  });

  it('resets the password, signs out old sessions, and works only once', async () => {
    const email = uniqueEmail('flow');
    const oldCookie = await register(email);

    expect((await requestReset(email)).statusCode).toBe(200);
    const message = outbox.latestFor(email)!;
    expect(message.subject).toBe('Reset your QuizForge password');
    const token = tokenFromEmail(message.text);

    // Only a hash of the token is stored.
    const stored = db.select().from(passwordResetTokens).all();
    expect(stored.some((row) => row.tokenHash === token)).toBe(false);

    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token, password: 'BrandNewPass456!' },
    });
    expect(reset.statusCode).toBe(200);

    // A session that existed before the reset (possibly an attacker's) is dead.
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: oldCookie } });
    expect(me.statusCode).toBe(401);

    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'OriginalPass123!' },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'BrandNewPass456!' },
    });
    expect(newLogin.statusCode).toBe(200);
    const newCookie = newLogin.cookies.find((c) => c.name === AUTH_COOKIE_NAME)!;
    const meAfter = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `${newCookie.name}=${newCookie.value}` },
    });
    expect(meAfter.statusCode).toBe(200);

    const reuse = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token, password: 'AnotherPass789!' },
    });
    expect(reuse.statusCode).toBe(400);
    expect(JSON.parse(reuse.payload).error.code).toBe('INVALID_RESET_TOKEN');
  });

  it('limits reset emails per account and keeps only the newest link valid', async () => {
    const email = uniqueEmail('cooldown');
    await register(email);
    const user = db.select().from(users).where(eq(users.email, email)).get()!;

    const start = Date.now();
    await (await passwordResetService.requestReset(email, db, start)).delivery;
    const first = tokenFromEmail(outbox.latestFor(email)!.text);

    // Within the cooldown no new email is sent.
    const sentBefore = outbox.outbox.length;
    const repeat = await passwordResetService.requestReset(email, db, start + 5_000);
    expect(repeat.delivery).toBeNull();
    expect(outbox.outbox.length).toBe(sentBefore);

    // After the cooldown a new link replaces the old one.
    await (await passwordResetService.requestReset(email, db, start + 61_000)).delivery;
    const second = tokenFromEmail(outbox.latestFor(email)!.text);
    expect(second).not.toBe(first);
    expect(db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id)).all())
      .toHaveLength(1);

    const stale = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: first, password: 'StalePass123!' },
    });
    expect(stale.statusCode).toBe(400);
  });

  it('rejects expired links and weak passwords', async () => {
    const email = uniqueEmail('expired');
    await register(email);
    await requestReset(email);
    const token = tokenFromEmail(outbox.latestFor(email)!.text);

    const weak = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token, password: 'short' },
    });
    expect(weak.statusCode).toBe(400);
    expect(JSON.parse(weak.payload).error.code).toBe('VALIDATION_ERROR');

    const expired = await passwordResetService
      .resetPassword(token, 'LongEnough123!', db, Date.now() + RESET_TOKEN_TTL_MS + 1)
      .catch((err: { code?: string }) => err.code);
    expect(expired).toBe('INVALID_RESET_TOKEN');
  });
});
