import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  loginSchema,
  registerSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  AuthConfig,
} from '@quiz-forge/shared';
import { authService, AuthError } from '../services/auth.service';
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from '../plugins/auth.plugin';
import { generateCaptcha, verifyCaptcha } from '../utils/captcha';
import { revokeToken } from '../utils/token';
import { env } from '../config/env';
import { shouldSeedDemoUsers } from '../db/seed';
import { passwordResetService, PasswordResetError } from '../services/password-reset.service';

// Per-IP limit for password login attempts, stricter than the global API
// limit. Relaxed in tests, which log in many times from one address.
const LOGIN_RATE_LIMIT = {
  max: env.NODE_ENV === 'test' ? 1000 : 10,
  timeWindow: '1 minute',
};

// Reset requests send email, so they get the tightest per-IP limit.
const PASSWORD_RESET_RATE_LIMIT = {
  max: env.NODE_ENV === 'test' ? 1000 : 5,
  timeWindow: '1 minute',
};

const RESET_REQUESTED_MESSAGE =
  "If an account exists for that email, we've sent a link to reset its password. The link expires in 30 minutes.";

export const authRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /api/auth/config (public): lets the login page show demo shortcuts
  // only when the demo accounts actually exist on this server.
  app.get('/config', async (_request, reply) => {
    const config: AuthConfig = {
      demoAccountsEnabled: shouldSeedDemoUsers(env.NODE_ENV),
      passwordResetEnabled: passwordResetService.isEnabled,
    };
    return reply.status(200).send({ success: true, data: config });
  });

  // POST /api/auth/forgot-password (public)
  app.post(
    '/forgot-password',
    { config: { rateLimit: PASSWORD_RESET_RATE_LIMIT } },
    async (request, reply) => {
      const parseResult = forgotPasswordSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Please enter a valid email address.',
            details: parseResult.error.format(),
          },
        });
      }

      try {
        const { delivery } = await passwordResetService.requestReset(parseResult.data.email);
        // Do not wait for the email provider: waiting only when the account
        // exists would reveal that through response time. Failures are logged
        // but never reported, since that would also confirm the account.
        delivery?.catch((err: unknown) =>
          request.log.error({ err }, 'Password reset email could not be sent')
        );
      } catch (err: unknown) {
        if (err instanceof PasswordResetError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }

      return reply.status(200).send({
        success: true,
        data: { message: RESET_REQUESTED_MESSAGE },
      });
    }
  );

  // POST /api/auth/reset-password (public)
  app.post(
    '/reset-password',
    { config: { rateLimit: PASSWORD_RESET_RATE_LIMIT } },
    async (request, reply) => {
      const parseResult = resetPasswordSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message:
              parseResult.error.issues[0]?.message ?? 'Invalid password reset request.',
            details: parseResult.error.format(),
          },
        });
      }

      try {
        await passwordResetService.resetPassword(
          parseResult.data.token,
          parseResult.data.password
        );
      } catch (err: unknown) {
        if (err instanceof PasswordResetError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }

      // Any session in this browser predates the reset and is now invalid.
      reply.clearCookie(AUTH_COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'strict' });
      return reply.status(200).send({
        success: true,
        data: { message: 'Your password has been reset. Sign in with your new password.' },
      });
    }
  );

  // GET /api/auth/captcha
  app.get('/captcha', async (_request, reply) => {
    const captcha = generateCaptcha();
    return reply.status(200).send({
      success: true,
      data: captcha,
    });
  });

  // POST /api/auth/register
  app.post('/register', async (request, reply) => {
    const parseResult = registerSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid registration input.',
          details: parseResult.error.format(),
        },
      });
    }

    try {
      const { user, token } = await authService.register(parseResult.data);
      reply.setCookie(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);
      return reply.status(201).send({
        success: true,
        data: { user },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
      }
      throw err;
    }
  });

  // POST /api/auth/login
  app.post('/login', { config: { rateLimit: LOGIN_RATE_LIMIT } }, async (request, reply) => {
    const parseResult = loginSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid login credentials format.',
          details: parseResult.error.format(),
        },
      });
    }

    const { captchaId, captchaAnswer } = parseResult.data;
    if (!verifyCaptcha(captchaId, captchaAnswer)) {
      return reply.status(400).send({
        success: false,
        error: {
          code: 'INVALID_CAPTCHA',
          message: 'Incorrect CAPTCHA answer. Please try again.',
        },
      });
    }

    try {
      const { user, token } = await authService.login(parseResult.data);
      reply.setCookie(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);
      return reply.status(200).send({
        success: true,
        data: { user },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
      }
      throw err;
    }
  });

  // POST /api/auth/logout
  app.post('/logout', async (request, reply) => {
    // Revoke the server-side session, not just the browser cookie, so a
    // captured token stops working immediately.
    const token = request.cookies[AUTH_COOKIE_NAME];
    if (token) {
      await revokeToken(token);
    }

    reply.clearCookie(AUTH_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
    });
    return reply.status(200).send({
      success: true,
      data: { message: 'Logged out successfully' },
    });
  });

  // GET /api/auth/me (Protected)
  app.get(
    '/me',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      try {
        const user = await authService.getUserProfile(request.user!.id);
        return reply.status(200).send({
          success: true,
          data: { user },
        });
      } catch (err) {
        if (err instanceof AuthError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: {
              code: err.code,
              message: err.message,
            },
          });
        }
        throw err;
      }
    }
  );
};
