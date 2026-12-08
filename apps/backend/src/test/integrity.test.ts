import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app';
import { db } from '../db';
import { quizAttempts, users } from '../db/schema';
import { env } from '../config/env';
import { generateCaptcha, verifyCaptcha } from '../utils/captcha';
import { AUTH_COOKIE_NAME } from '../plugins/auth.plugin';
import { registerTestUser } from './auth-test-utils';

const uniqueEmail = (prefix: string) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@integrity.test`;

function solveCaptcha() {
  const { captchaId, question } = generateCaptcha();
  const [, left, op, right] = question.match(/^What is (\d+) ([+\-*]) (\d+)\?$/)!;
  const a = Number(left);
  const b = Number(right);
  const answer = op === '+' ? a + b : op === '-' ? a - b : a * b;
  return { captchaId, captchaAnswer: String(answer) };
}

describe('Assessment and session integrity', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('timed attempts', () => {
    it('rejects answer changes after the time limit and marks the attempt timed out', async () => {
      const { cookie } = await registerTestUser(app, {
        email: uniqueEmail('timed'),
        password: 'Password123!',
        displayName: 'Timed Learner',
      });

      const quizRes = await app.inject({
        method: 'POST',
        url: '/api/quizzes/generate',
        headers: { cookie },
        payload: { topic: 'Timed Quiz', questionCount: 2, difficulty: 'easy' },
      });
      const { attemptId } = JSON.parse(quizRes.payload).data;
      const attemptRes = await app.inject({
        method: 'GET',
        url: `/api/attempts/${attemptId}`,
        headers: { cookie },
      });
      const [first, second] = JSON.parse(attemptRes.payload).data.questions;

      // 1-minute limit, started 10 seconds ago: still inside the window.
      db.update(quizAttempts)
        .set({ timeLimitMinutes: 1, startedAt: new Date(Date.now() - 10_000).toISOString() })
        .where(eq(quizAttempts.id, attemptId))
        .run();

      const onTime = await app.inject({
        method: 'PATCH',
        url: `/api/attempts/${attemptId}/answers`,
        headers: { cookie },
        payload: { questionId: first.question_id, selectedChoiceId: 'A' },
      });
      expect(onTime.statusCode).toBe(200);

      // Started 2 minutes ago: past the 1-minute limit plus the grace period.
      db.update(quizAttempts)
        .set({ startedAt: new Date(Date.now() - 120_000).toISOString() })
        .where(eq(quizAttempts.id, attemptId))
        .run();

      const late = await app.inject({
        method: 'PATCH',
        url: `/api/attempts/${attemptId}/answers`,
        headers: { cookie },
        payload: { questionId: second.question_id, selectedChoiceId: 'A' },
      });
      expect(late.statusCode).toBe(400);
      expect(JSON.parse(late.payload).error.code).toBe('ATTEMPT_TIME_EXPIRED');

      // Submitting still works, scores only the on-time answer, and is flagged.
      const submit = await app.inject({
        method: 'POST',
        url: `/api/attempts/${attemptId}/submit`,
        headers: { cookie },
        payload: {},
      });
      expect(submit.statusCode).toBe(200);
      const result = JSON.parse(submit.payload).data;
      expect(result.isTimedOut).toBe(true);
      expect(result.unansweredCount).toBe(1);
    });
  });

  describe('reusing another user\'s quiz', () => {
    it('allows assignments and study rooms only for owned or explicitly shared quizzes', async () => {
      const author = await registerTestUser(app, {
        email: uniqueEmail('author'),
        password: 'Password123!',
        displayName: 'Quiz Author',
      });
      const teacher = await registerTestUser(app, {
        email: uniqueEmail('teacher'),
        password: 'Password123!',
        displayName: 'Other Teacher',
        role: 'teacher',
      });

      const quizRes = await app.inject({
        method: 'POST',
        url: '/api/quizzes/generate',
        headers: { cookie: author.cookie },
        payload: { topic: 'Private Quiz', questionCount: 1, difficulty: 'easy' },
      });
      const { quizId } = JSON.parse(quizRes.payload).data;

      const classRes = await app.inject({
        method: 'POST',
        url: '/api/classrooms',
        headers: { cookie: teacher.cookie },
        payload: { name: 'Reuse Check Class' },
      });
      const classroomId = JSON.parse(classRes.payload).data.id;

      const assign = () =>
        app.inject({
          method: 'POST',
          url: '/api/classrooms/assignments',
          headers: { cookie: teacher.cookie },
          payload: { classroomId, quizId, quizType: 'mcq', title: 'Borrowed Quiz' },
        });
      const attachToRoom = () =>
        app.inject({
          method: 'POST',
          url: '/api/study-rooms',
          headers: { cookie: teacher.cookie },
          payload: { title: 'Borrowed Room', quizId },
        });

      // Freshly generated quizzes default to status "published" but have no
      // share link, so they are still private to their author.
      expect((await assign()).statusCode).toBe(404);
      expect((await attachToRoom()).statusCode).toBe(404);

      const publish = await app.inject({
        method: 'POST',
        url: `/api/quizzes/${quizId}/publish`,
        headers: { cookie: author.cookie },
      });
      expect(publish.statusCode).toBe(200);

      expect((await assign()).statusCode).toBe(201);
      expect((await attachToRoom()).statusCode).toBe(201);
    });
  });

  describe('login CAPTCHA', () => {
    it('accepts each solved challenge only once', () => {
      const { captchaId, captchaAnswer } = solveCaptcha();
      expect(verifyCaptcha(captchaId, captchaAnswer)).toBe(true);
      expect(verifyCaptcha(captchaId, captchaAnswer)).toBe(false);
    });

    it('cannot replay a challenge for a second password guess', async () => {
      const email = uniqueEmail('captcha');
      await registerTestUser(app, { email, password: 'Password123!', displayName: 'Captcha User' });
      const captcha = solveCaptcha();

      const wrongPassword = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: 'WrongPassword!', ...captcha },
      });
      expect(wrongPassword.statusCode).toBe(401);

      const replay = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: 'Password123!', ...captcha },
      });
      expect(replay.statusCode).toBe(400);
      expect(JSON.parse(replay.payload).error.code).toBe('INVALID_CAPTCHA');
    });
  });

  describe('sessions', () => {
    it('logout revokes the session token on the server', async () => {
      const { cookie } = await registerTestUser(app, {
        email: uniqueEmail('logout'),
        password: 'Password123!',
        displayName: 'Logout User',
      });

      const before = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
      expect(before.statusCode).toBe(200);

      const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
      expect(logout.statusCode).toBe(200);

      // Replaying the old cookie, as an attacker with a stolen copy would.
      const after = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
      expect(after.statusCode).toBe(401);
    });

    it('applies role changes immediately instead of trusting the token', async () => {
      const teacher = await registerTestUser(app, {
        email: uniqueEmail('demoted'),
        password: 'Password123!',
        displayName: 'Soon Demoted',
        role: 'teacher',
      });

      db.update(users).set({ role: 'student' }).where(eq(users.id, teacher.user.id)).run();

      const res = await app.inject({
        method: 'POST',
        url: '/api/classrooms',
        headers: { cookie: teacher.cookie },
        payload: { name: 'Should Not Be Created' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('rejects tokens for deleted accounts and tokens without a session ID', async () => {
      const doomed = await registerTestUser(app, {
        email: uniqueEmail('deleted'),
        password: 'Password123!',
        displayName: 'Deleted User',
      });
      db.delete(users).where(eq(users.id, doomed.user.id)).run();
      const deleted = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: doomed.cookie },
      });
      expect(deleted.statusCode).toBe(401);

      const live = await registerTestUser(app, {
        email: uniqueEmail('nojti'),
        password: 'Password123!',
        displayName: 'No JTI',
      });
      const legacyToken = await new SignJWT({
        email: live.user.email,
        displayName: live.user.displayName,
        role: 'student',
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(live.user.id)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode(env.JWT_SECRET));

      const noJti = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: `${AUTH_COOKIE_NAME}=${legacyToken}` },
      });
      expect(noJti.statusCode).toBe(401);
    });
  });
});
