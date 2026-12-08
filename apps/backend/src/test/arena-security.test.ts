import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app';
import { db } from '../db';
import { questions } from '../db/schema';
import { registerTestUser } from './auth-test-utils';
import { getCookiePair } from './auth-test-utils';
import { getArenaParticipantCookieName } from '../utils/arena-participant-token';

function waitForMessage(
  ws: WebSocket,
  predicate: (message: any) => boolean,
  timeoutMs = 3000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      const message = JSON.parse(raw.toString());
      if (predicate(message)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(message);
      }
    };

    ws.on('message', onMessage);
  });
}

describe('Arena WebSocket Authorization', () => {
  let app: FastifyInstance;
  let serverPort: number;
  let hostCookie: string;
  let intruderCookie: string;
  let guestCookie: string;
  let pin: string;
  let participantId: string;
  let questionId: string;
  let correctChoiceId: string;

  const openSocket = async (cookie?: string): Promise<WebSocket> => {
    const url = `ws://127.0.0.1:${serverPort}/api/arena/ws`;
    const ws = cookie
      ? new WebSocket(url, { headers: { Cookie: cookie } })
      : new WebSocket(url);

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return ws;
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    await app.listen({ port: 0, host: '127.0.0.1' });
    serverPort = (app.server.address() as { port: number }).port;

    const runId = Date.now();
    const host = await registerTestUser(app, {
      email: `arena_ws_host_${runId}@test.com`,
      password: 'Password123!',
      displayName: 'Arena Host',
      role: 'teacher',
    });
    hostCookie = host.cookie;

    const intruder = await registerTestUser(app, {
      email: `arena_ws_intruder_${runId}@test.com`,
      password: 'Password123!',
      displayName: 'Arena Intruder',
    });
    intruderCookie = intruder.cookie;

    const quizRes = await app.inject({
      method: 'POST',
      url: '/api/quizzes/generate',
      headers: { cookie: hostCookie },
      payload: {
        topic: 'WebSocket Authorization',
        questionCount: 1,
        difficulty: 'medium',
      },
    });
    expect(quizRes.statusCode).toBe(201);
    const quizId = JSON.parse(quizRes.payload).data.quizId as string;

    const sessionRes = await app.inject({
      method: 'POST',
      url: '/api/arena/sessions',
      headers: { cookie: hostCookie },
      payload: { quizId, timePerQuestionSeconds: 30 },
    });
    expect(sessionRes.statusCode).toBe(201);
    pin = JSON.parse(sessionRes.payload).data.pin;

    const joinRes = await app.inject({
      method: 'POST',
      url: '/api/arena/join',
      payload: { pin, nickname: 'Guest Player' },
    });
    expect(joinRes.statusCode).toBe(200);
    participantId = JSON.parse(joinRes.payload).data.participantId;
    guestCookie = getCookiePair(
      joinRes,
      getArenaParticipantCookieName(pin)
    );

    const question = db
      .select()
      .from(questions)
      .where(eq(questions.quizId, quizId))
      .get()!;
    questionId = question.id;
    correctChoiceId = question.correctChoiceId;
  });

  afterAll(async () => {
    await app.close();
  });

  it('does not let a non-host use WebSocket host commands', async () => {
    const ws = await openSocket(intruderCookie);

    const connectErrorPromise = waitForMessage(ws, (m) => m.type === 'ERROR');
    ws.send(JSON.stringify({ type: 'HOST_CONNECT', pin }));
    const connectError = await connectErrorPromise;
    expect(connectError.code).toBe('FORBIDDEN');

    const startErrorPromise = waitForMessage(ws, (m) => m.type === 'ERROR');
    ws.send(JSON.stringify({ type: 'HOST_START_GAME', pin }));
    const startError = await startErrorPromise;
    expect(startError.code).toBe('ARENA_NOT_JOINED');

    const stateRes = await app.inject({
      method: 'GET',
      url: `/api/arena/${pin}/state`,
      headers: { cookie: hostCookie },
    });
    expect(JSON.parse(stateRes.payload).data.status).toBe('lobby');
    ws.close();
  });

  it('does not let an unauthenticated socket claim a participant identity', async () => {
    const ws = await openSocket();

    const joinErrorPromise = waitForMessage(ws, (m) => m.type === 'ERROR');
    ws.send(
      JSON.stringify({
        type: 'JOIN',
        pin,
        participantId,
      })
    );
    const joinError = await joinErrorPromise;
    expect(joinError.code).toBe('INVALID_PARTICIPANT_SESSION');

    const answerErrorPromise = waitForMessage(ws, (m) => m.type === 'ERROR');
    ws.send(
      JSON.stringify({
        type: 'SUBMIT_ANSWER',
        pin,
        participantId,
        questionId,
        selectedChoiceId: correctChoiceId,
        responseTimeMs: 10,
      })
    );
    const answerError = await answerErrorPromise;
    expect(answerError.code).toBe('ARENA_NOT_JOINED');
    ws.close();
  });

  it('binds host and participant actions to their authenticated identities', async () => {
    const hostWs = await openSocket(hostCookie);
    const guestWs = await openSocket(guestCookie);

    const hostConnected = waitForMessage(
      hostWs,
      (m) => m.type === 'STATE_UPDATE' && m.state.isHost === true
    );
    hostWs.send(JSON.stringify({ type: 'HOST_CONNECT', pin }));
    await hostConnected;

    const guestJoined = waitForMessage(
      guestWs,
      (m) => m.type === 'STATE_UPDATE'
    );
    guestWs.send(JSON.stringify({ type: 'JOIN', pin }));
    await guestJoined;

    const questionStarted = waitForMessage(
      hostWs,
      (m) => m.type === 'STATE_UPDATE' && m.state.status === 'question'
    );
    hostWs.send(JSON.stringify({ type: 'HOST_START_GAME', pin }));
    await questionStarted;

    const answerBroadcast = waitForMessage(
      hostWs,
      (m) => m.type === 'PLAYER_ANSWERED'
    );
    guestWs.send(
      JSON.stringify({
        type: 'SUBMIT_ANSWER',
        pin,
        // This spoofed field must be ignored; the cookie-backed participant
        // identity above is the only identity the server should use.
        participantId: '00000000-0000-0000-0000-000000000000',
        questionId,
        selectedChoiceId: correctChoiceId,
        responseTimeMs: 100,
      })
    );
    const answered = await answerBroadcast;
    expect(answered.participantId).toBe(participantId);

    hostWs.close();
    guestWs.close();
  });
});
