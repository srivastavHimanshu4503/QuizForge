import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { loginSchema, registerSchema, AuthConfig } from '@quiz-forge/shared';
import { authService, AuthError } from '../services/auth.service';
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from '../plugins/auth.plugin';
import { generateCaptcha, verifyCaptcha } from '../utils/captcha';
import { revokeToken } from '../utils/token';
import { env } from '../config/env';
import { shouldSeedDemoUsers } from '../db/seed';

// Per-IP limit for password login attempts, stricter than the global API
// limit. Relaxed in tests, which log in many times from one address.
const LOGIN_RATE_LIMIT = {
  max: env.NODE_ENV === 'test' ? 1000 : 10,
  timeWindow: '1 minute',
};

export const authRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /api/auth/config (public): lets the login page show demo shortcuts
  // only when the demo accounts actually exist on this server.
  app.get('/config', async (_request, reply) => {
    const config: AuthConfig = {
      demoAccountsEnabled: shouldSeedDemoUsers(env.NODE_ENV),
    };
    return reply.status(200).send({ success: true, data: config });
  });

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
