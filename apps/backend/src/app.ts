import Fastify, { FastifyInstance, FastifyError, FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { env, parseTrustProxy } from './config/env';
import { sqlite } from './db/index';
import { authPlugin } from './plugins/auth.plugin';
import { authRoutes } from './routes/auth.routes';
import { quizRoutes } from './routes/quiz.routes';
import { pdfQuizRoutes } from './routes/pdf-quiz.routes';
import { urlQuizRoutes } from './routes/url-quiz.routes';
import { imageQuizRoutes } from './routes/image-quiz.routes';
import { attemptRoutes } from './routes/attempt.routes';
import { historyRoutes } from './routes/history.routes';
import { llmRoutes } from './routes/llm.routes';
import { codeQuizRoutes } from './routes/code-quiz.routes';
import { classroomRoutes } from './routes/classroom.routes';
import { jobRoutes } from './routes/job.routes';
import { certificateRoutes } from './routes/certificate.routes';
import { arenaRoutes } from './routes/arena.routes';
import { flashcardsRoutes } from './routes/flashcards.routes';
import { analyticsRoutes } from './routes/analytics.routes';
import { lmsRoutes } from './routes/lms.routes';
import { studyRoomRoutes } from './routes/study-room.routes';
import { passkeyRoutes } from './routes/passkey.routes';
import { testSupportRoutes } from './routes/test-support.routes';

export function getAllowedCorsOrigins(
  nodeEnv: 'development' | 'production' | 'test',
  corsOrigin: string
): string[] {
  if (nodeEnv === 'production') {
    return [corsOrigin];
  }
  return [corsOrigin, 'http://localhost:5173', 'http://127.0.0.1:5173'];
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: env.NODE_ENV !== 'test',
    // Lets request.ip be the real client behind nginx/Caddy (see TRUST_PROXY).
    trustProxy: parseTrustProxy(env.TRUST_PROXY) as FastifyServerOptions['trustProxy'],
  });

  // Security Headers (OWASP recommendations)
  await app.register(helmet, {
    contentSecurityPolicy: env.NODE_ENV === 'production',
    crossOriginEmbedderPolicy: false,
  });

  // Rate Limiting (Abuse prevention)
  await app.register(rateLimit, {
    max: env.NODE_ENV === 'test' ? 1000 : 120,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/api/health',
  });

  // CORS Configuration
  await app.register(cors, {
    origin: getAllowedCorsOrigins(env.NODE_ENV, env.CORS_ORIGIN),
    credentials: true,
    // @fastify/cors 11 allows only GET, HEAD and POST unless told otherwise; the API
    // also uses PUT, PATCH and DELETE (needed when the frontend is on another origin).
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });

  // Cookie Parser
  await app.register(cookie, {
    secret: env.JWT_SECRET,
  });

  // Multipart Parser (15 MB file cap)
  await app.register(multipart, {
    limits: {
      fileSize: 15 * 1024 * 1024,
      files: 1,
    },
  });

  // WebSocket Plugin
  await app.register(websocket);

  // Gracefully handle empty JSON body without error
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body: string, done) => {
    if (!body || body.trim() === '') {
      done(null, {});
      return;
    }
    try {
      const json = JSON.parse(body);
      done(null, json);
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error('Invalid JSON');
      (error as Error & { statusCode?: number }).statusCode = 400;
      done(error, undefined);
    }
  });

  // Authentication Plugin
  await app.register(authPlugin);

  // Authentication Routes
  await app.register(authRoutes, { prefix: '/api/auth' });

  // Quiz Engine Routes
  await app.register(quizRoutes, { prefix: '/api/quizzes' });
  await app.register(pdfQuizRoutes, { prefix: '/api/quizzes' });
  await app.register(urlQuizRoutes, { prefix: '/api/quizzes' });
  await app.register(imageQuizRoutes, { prefix: '/api/quizzes' });
  await app.register(attemptRoutes, { prefix: '/api/attempts' });
  await app.register(historyRoutes, { prefix: '/api/history' });
  await app.register(llmRoutes, { prefix: '/api/llm' });
  await app.register(codeQuizRoutes, { prefix: '/api/code-quizzes' });
  await app.register(classroomRoutes, { prefix: '/api/classrooms' });
  await app.register(jobRoutes, { prefix: '/api/jobs' });
  await app.register(certificateRoutes, { prefix: '/api/certificates' });
  await app.register(arenaRoutes, { prefix: '/api/arena' });
  await app.register(flashcardsRoutes, { prefix: '/api/flashcards' });
  await app.register(analyticsRoutes, { prefix: '/api/analytics' });
  await app.register(lmsRoutes, { prefix: '/api' });
  await app.register(studyRoomRoutes, { prefix: '/api/study-rooms' });
  await app.register(passkeyRoutes, { prefix: '/api/auth/passkey' });

  // Browser-test helpers. Never registered outside the test environment.
  if (env.NODE_ENV === 'test') {
    await app.register(testSupportRoutes, { prefix: '/api/__test__' });
  }

  // Global Error Handler
  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    request.log.error(error);
    const statusCode = 'statusCode' in error && error.statusCode ? error.statusCode : 500;
    const message = statusCode === 500 && env.NODE_ENV === 'production'
      ? 'Internal server error'
      : error.message;

    reply.status(statusCode).send({
      success: false,
      error: {
        code: ('code' in error && error.code) ? String(error.code) : 'INTERNAL_ERROR',
        message,
      },
    });
  });

  // Health checks. The public endpoint only says whether the API and database
  // respond, with 503 when they do not, so load balancers and the Docker
  // healthcheck can act on it. Diagnostics (memory, uptime, environment and
  // database errors) are for admins only.
  const checkDatabase = () => {
    const start = performance.now();
    try {
      const result = sqlite.prepare('SELECT 1 as test').get() as { test: number };
      const latencyMs = Math.round((performance.now() - start) * 100) / 100;
      return { status: result.test === 1 ? 'healthy' : 'degraded', latencyMs, error: null as string | null };
    } catch (err) {
      return {
        status: 'unhealthy',
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Database check failed',
      };
    }
  };

  app.get('/api/health', { logLevel: 'silent' }, async (_request, reply) => {
    const ok = checkDatabase().status === 'healthy';
    return reply.status(ok ? 200 : 503).send({
      success: ok,
      data: { status: ok ? 'ok' : 'error', timestamp: new Date().toISOString() },
    });
  });

  app.get(
    '/api/health/details',
    { logLevel: 'silent', preHandler: [app.authenticate, app.requireRole(['admin'])] },
    async () => {
      const database = checkDatabase();
      const mem = process.memoryUsage();
      return {
        success: true,
        data: {
          status: database.status === 'healthy' ? 'ok' : 'error',
          version: '1.0.0',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          environment: env.NODE_ENV,
          memory: {
            heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
            heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 100) / 100,
            rssMb: Math.round((mem.rss / 1024 / 1024) * 100) / 100,
          },
          database: {
            status: database.status,
            driver: 'better-sqlite3',
            wal: true,
            latencyMs: database.latencyMs,
            ...(database.error ? { error: database.error } : {}),
          },
        },
      };
    }
  );

  return app;
}
