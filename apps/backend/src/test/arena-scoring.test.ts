import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app';
import { db } from '../db';
import { arenaSessions, questions } from '../db/schema';
import { arenaService, ArenaError } from '../services/arena.service';
import { registerTestUser } from './auth-test-utils';

/**
 * Arena scoring must come only from server-side facts: which question is
 * on screen, and when it started. These tests call the service with an
 * explicit clock so timing is deterministic.
 */
describe('Arena scoring integrity', () => {
  let app: FastifyInstance;
  let hostCookie: string;
  let hostId: string;
  let pin: string;
  let fastId: string;
  let slowId: string;
  let orderedQuestions: Array<{ id: string; correctChoiceId: 'A' | 'B' | 'C' | 'D' }>;

  const questionStart = () => {
    const session = db.select().from(arenaSessions).where(eq(arenaSessions.pin, pin)).get()!;
    return Date.parse(session.questionStartedAt!);
  };

  const expectArenaError = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(
      () => null,
      (err: unknown) => err
    );
    expect(error).toBeInstanceOf(ArenaError);
    expect((error as ArenaError).code).toBe(code);
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    const host = await registerTestUser(app, {
      email: `arena_scoring_host_${Date.now()}@test.com`,
      password: 'Password123!',
      displayName: 'Scoring Host',
      role: 'teacher',
    });
    hostCookie = host.cookie;
    hostId = host.user.id;

    const quizRes = await app.inject({
      method: 'POST',
      url: '/api/quizzes/generate',
      headers: { cookie: hostCookie },
      payload: { topic: 'Arena Scoring', questionCount: 2, difficulty: 'easy' },
    });
    const quizId = JSON.parse(quizRes.payload).data.quizId as string;

    orderedQuestions = db
      .select({
        id: questions.id,
        correctChoiceId: questions.correctChoiceId,
        order: questions.questionOrder,
      })
      .from(questions)
      .where(eq(questions.quizId, quizId))
      .all()
      .sort((a, b) => a.order - b.order)
      .map(({ id, correctChoiceId }) => ({ id, correctChoiceId }));

    const sessionRes = await app.inject({
      method: 'POST',
      url: '/api/arena/sessions',
      headers: { cookie: hostCookie },
      payload: { quizId, timePerQuestionSeconds: 30 },
    });
    pin = JSON.parse(sessionRes.payload).data.pin;

    for (const nickname of ['Fast', 'Slow']) {
      const joinRes = await app.inject({
        method: 'POST',
        url: '/api/arena/join',
        payload: { pin, nickname },
      });
      const participantId = JSON.parse(joinRes.payload).data.participantId as string;
      if (nickname === 'Fast') fastId = participantId;
      else slowId = participantId;
    }

    await arenaService.startGame(hostId, pin);
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects answers for a question that is not currently on screen', async () => {
    const [, second] = orderedQuestions;
    await expectArenaError(
      arenaService.submitAnswer(pin, fastId, second!.id, second!.correctChoiceId),
      'QUESTION_NOT_CURRENT'
    );
  });

  it('computes the speed bonus from server time, not client-reported time', async () => {
    const [first] = orderedQuestions;
    // Answered 3 seconds into a 30-second question: 1000 base + 450 speed bonus.
    const result = await arenaService.submitAnswer(
      pin,
      fastId,
      first!.id,
      first!.correctChoiceId,
      db,
      questionStart() + 3000
    );

    expect(result.isCorrect).toBe(true);
    expect(result.pointsAwarded).toBe(1450);
  });

  it('rejects answers submitted after the question deadline', async () => {
    const [first] = orderedQuestions;
    await expectArenaError(
      arenaService.submitAnswer(
        pin,
        slowId,
        first!.id,
        first!.correctChoiceId,
        db,
        questionStart() + 30_000 + 2_001
      ),
      'QUESTION_TIME_EXPIRED'
    );
  });

  it('does not let a player answer a revealed question after the game moves on', async () => {
    const [first] = orderedQuestions;

    // Question 1 ends and its correct answer is revealed, then question 2 starts.
    await arenaService.endQuestion(hostId, pin);
    const revealed = await arenaService.getArenaState(pin, hostId);
    expect(revealed.questionEnd?.correctChoiceId).toBe(first!.correctChoiceId);
    await arenaService.nextQuestionOrFinish(hostId, pin);

    // The slow player never scored on question 1 and now knows its answer.
    await expectArenaError(
      arenaService.submitAnswer(pin, slowId, first!.id, first!.correctChoiceId),
      'QUESTION_NOT_CURRENT'
    );
  });

  it('ignores a client-supplied responseTimeMs on the HTTP endpoint', async () => {
    const [, second] = orderedQuestions;
    const joinRes = await app.inject({
      method: 'POST',
      url: '/api/arena/join',
      payload: { pin, nickname: 'Cheater' },
    });
    const cookie = joinRes.cookies.find((c) => c.name === `arena_participant_${pin}`)!;

    // Push the question start 20s into the past, then claim a 0ms response.
    db.update(arenaSessions)
      .set({ questionStartedAt: new Date(Date.now() - 20_000).toISOString() })
      .where(eq(arenaSessions.pin, pin))
      .run();

    const res = await app.inject({
      method: 'POST',
      url: `/api/arena/${pin}/answer`,
      headers: { cookie: `${cookie.name}=${cookie.value}` },
      payload: {
        questionId: second!.id,
        selectedChoiceId: second!.correctChoiceId,
        responseTimeMs: 0,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    // ~20s of 30s elapsed leaves roughly a third of the 500-point speed bonus,
    // far below the 500 a 0ms claim would have earned.
    expect(body.data.pointsAwarded).toBeLessThan(1000 + 200);
    expect(body.data.pointsAwarded).toBeGreaterThanOrEqual(1000);
  });
});
