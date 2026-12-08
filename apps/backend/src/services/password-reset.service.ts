import crypto from 'node:crypto';
import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { db } from '../db/index';
import { users, passwordResetTokens } from '../db/schema/index';
import { env } from '../config/env';
import { hashPassword } from '../utils/password';
import { EmailSender, emailSender as defaultEmailSender } from './email/email.service';

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
/** Minimum gap between reset emails for one account, to prevent email flooding. */
export const RESET_EMAIL_COOLDOWN_MS = 60 * 1000;

export class PasswordResetError extends Error {
  constructor(message: string, public statusCode: number, public code: string) {
    super(message);
    this.name = 'PasswordResetError';
  }
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildResetEmail(displayName: string, resetUrl: string) {
  const name = escapeHtml(displayName);
  const url = escapeHtml(resetUrl);
  const minutes = RESET_TOKEN_TTL_MS / 60_000;
  return {
    subject: 'Reset your QuizForge password',
    text:
      `Hi ${displayName},\n\n` +
      `Someone asked to reset the password for your QuizForge account. ` +
      `Open this link to choose a new password (it expires in ${minutes} minutes and works once):\n\n` +
      `${resetUrl}\n\n` +
      `If you didn't ask for this, you can ignore this email; your password won't change.`,
    html:
      `<p>Hi ${name},</p>` +
      `<p>Someone asked to reset the password for your QuizForge account. ` +
      `Use the button below to choose a new password. The link expires in ${minutes} minutes and works once.</p>` +
      `<p><a href="${url}" style="display:inline-block;padding:10px 18px;background:#1935CA;color:#ffffff;` +
      `border-radius:8px;text-decoration:none;font-weight:600">Reset password</a></p>` +
      `<p style="font-size:13px;color:#475569">Or paste this link into your browser:<br>${url}</p>` +
      `<p style="font-size:13px;color:#475569">If you didn't ask for this, you can ignore this email; ` +
      `your password won't change.</p>`,
  };
}

export class PasswordResetService {
  constructor(private readonly sender: EmailSender | null = defaultEmailSender) {}

  get isEnabled(): boolean {
    return this.sender !== null;
  }

  /**
   * Starts a reset for `email`. Resolves the same way, and after the same
   * database-only work, whether or not the account exists, so callers cannot
   * discover accounts from the response or its timing. The returned
   * `delivery` promise (if any) settles when the email has been handed to
   * the provider; callers should not make the HTTP response wait for it.
   */
  async requestReset(
    email: string,
    database = db,
    now = Date.now()
  ): Promise<{ delivery: Promise<void> | null }> {
    if (!this.sender) {
      throw new PasswordResetError(
        'Password reset by email is not configured on this server.',
        503,
        'PASSWORD_RESET_UNAVAILABLE'
      );
    }

    const user = database
      .select({ id: users.id, email: users.email, displayName: users.displayName })
      .from(users)
      .where(eq(users.email, email.trim().toLowerCase()))
      .get();
    if (!user) return { delivery: null };

    const recent = database
      .select({ id: passwordResetTokens.id })
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.userId, user.id),
          gt(passwordResetTokens.createdAt, now - RESET_EMAIL_COOLDOWN_MS)
        )
      )
      .get();
    if (recent) return { delivery: null };

    const token = crypto.randomBytes(32).toString('base64url');

    database.transaction((tx) => {
      // Only the newest link works; also prune used and expired tokens.
      tx.delete(passwordResetTokens)
        .where(
          or(
            eq(passwordResetTokens.userId, user.id),
            lt(passwordResetTokens.expiresAt, now)
          )
        )
        .run();
      tx.insert(passwordResetTokens)
        .values({
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: now + RESET_TOKEN_TTL_MS,
          createdAt: now,
        })
        .run();
    });

    const baseUrl = (env.APP_BASE_URL || env.CORS_ORIGIN).replace(/\/+$/, '');
    const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
    const content = buildResetEmail(user.displayName, resetUrl);

    const delivery = this.sender.send({
      to: { email: user.email, name: user.displayName.slice(0, 70) },
      ...content,
    });
    return { delivery };
  }

  /** Sets a new password from a valid, unused, unexpired reset token. */
  async resetPassword(
    token: string,
    newPassword: string,
    database = db,
    now = Date.now()
  ): Promise<void> {
    const record = database
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, hashToken(token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, now)
        )
      )
      .get();

    if (!record) {
      throw new PasswordResetError(
        'This reset link is invalid or has expired. Request a new one.',
        400,
        'INVALID_RESET_TOKEN'
      );
    }

    const passwordHash = await hashPassword(newPassword);

    database.transaction((tx) => {
      // Mark used atomically: a concurrent request with the same token loses.
      const claimed = tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(and(eq(passwordResetTokens.id, record.id), isNull(passwordResetTokens.usedAt)))
        .run();
      if (claimed.changes === 0) {
        throw new PasswordResetError(
          'This reset link has already been used.',
          400,
          'INVALID_RESET_TOKEN'
        );
      }

      tx.update(users)
        .set({
          passwordHash,
          updatedAt: new Date(now).toISOString(),
          // Sign out every existing session, including any an attacker holds.
          sessionsValidAfter: now,
        })
        .where(eq(users.id, record.userId))
        .run();
    });
  }
}

export const passwordResetService = new PasswordResetService();
