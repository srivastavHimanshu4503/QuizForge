import { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { WebSocket } from 'ws';
import {
  createArenaSessionSchema,
  joinArenaSchema,
  submitArenaAnswerSchema,
  ArenaWsClientMessage,
  ArenaWsServerMessage,
} from '@quiz-forge/shared';
import { arenaService, ArenaError } from '../services/arena.service';
import { AUTH_COOKIE_NAME } from '../plugins/auth.plugin';
import { verifyToken } from '../utils/token';
import {
  getArenaParticipantCookieName,
  getArenaParticipantCookieOptions,
  signArenaParticipantToken,
  verifyArenaParticipantToken,
} from '../utils/arena-participant-token';

async function getOptionalUserId(request: FastifyRequest): Promise<string | undefined> {
  const token =
    request.cookies?.[AUTH_COOKIE_NAME] ||
    (typeof request.headers.authorization === 'string' &&
    request.headers.authorization.startsWith('Bearer ')
      ? request.headers.authorization.slice(7)
      : undefined);

  if (!token) return undefined;
  try {
    const payload = await verifyToken(token);
    return payload?.sub;
  } catch {
    return undefined;
  }
}

async function getRequestParticipantId(
  request: FastifyRequest,
  pin: string
): Promise<string | undefined> {
  const token = request.cookies?.[getArenaParticipantCookieName(pin)];
  const payload = await verifyArenaParticipantToken(token, pin);
  return payload?.participantId;
}

async function getRequestArenaAccess(request: FastifyRequest, pin: string) {
  const [userId, participantId] = await Promise.all([
    getOptionalUserId(request),
    getRequestParticipantId(request, pin),
  ]);

  return arenaService.getArenaAccess(pin, { userId, participantId });
}

// In-Memory Real-Time Room Registry
const roomSockets = new Map<string, Set<WebSocket>>();

export function broadcastToRoom(pin: string, message: ArenaWsServerMessage) {
  const sockets = roomSockets.get(pin.trim());
  if (!sockets) return;
  const payload = JSON.stringify(message);
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

export const arenaRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // WebSocket endpoint for real-time live events
  app.get('/ws', { websocket: true }, (socket: WebSocket, request: FastifyRequest) => {
    let currentPin: string | null = null;
    let currentParticipantId: string | null = null;

    const socketUserPromise = (async () => {
      const token = request.cookies?.[AUTH_COOKIE_NAME];
      if (!token) return undefined;
      const payload = await verifyToken(token);
      return payload?.sub;
    })();

    const removeFromCurrentRoom = () => {
      if (currentPin && roomSockets.has(currentPin)) {
        roomSockets.get(currentPin)!.delete(socket);
        if (roomSockets.get(currentPin)!.size === 0) {
          roomSockets.delete(currentPin);
        }
      }
      currentPin = null;
      currentParticipantId = null;
    };

    const requireCurrentPin = (pin: string) => {
      if (!currentPin || currentPin !== pin.trim()) {
        throw new ArenaError(
          'Join this arena before sending commands.',
          403,
          'ARENA_NOT_JOINED'
        );
      }
      return currentPin;
    };

    const requireHostUser = async () => {
      const userId = await socketUserPromise;
      if (!userId) {
        throw new ArenaError('Authentication required for host controls.', 401, 'UNAUTHORIZED');
      }
      return userId;
    };

    socket.on('message', async (rawMsg: string | Buffer) => {
      try {
        const text = rawMsg.toString();
        const msg = JSON.parse(text) as ArenaWsClientMessage;

        if (msg.type === 'PING') {
          socket.send(JSON.stringify({ type: 'PONG' }));
          return;
        }

        if (msg.type === 'JOIN') {
          const pin = msg.pin.trim();
          const userId = await socketUserPromise;
          const participantId = await getRequestParticipantId(request, pin);
          const access = await arenaService.getArenaAccess(pin, {
            userId,
            participantId,
          });

          if (!access?.participantId) {
            throw new ArenaError(
              'A valid participant session is required to join this arena.',
              401,
              'INVALID_PARTICIPANT_SESSION'
            );
          }

          removeFromCurrentRoom();
          currentPin = pin;
          currentParticipantId = access.participantId;
          if (!roomSockets.has(pin)) {
            roomSockets.set(pin, new Set());
          }
          roomSockets.get(pin)!.add(socket);

          const state = await arenaService.getArenaState(pin, userId);
          socket.send(JSON.stringify({ type: 'STATE_UPDATE', state }));
          return;
        }

        if (msg.type === 'HOST_CONNECT') {
          const userId = await requireHostUser();
          const pin = msg.pin.trim();
          const access = await arenaService.getArenaAccess(pin, { userId });

          if (!access?.isHost) {
            throw new ArenaError('Only the game host can connect as host.', 403, 'FORBIDDEN');
          }

          removeFromCurrentRoom();
          currentPin = pin;
          if (!roomSockets.has(pin)) {
            roomSockets.set(pin, new Set());
          }
          roomSockets.get(pin)!.add(socket);

          const state = await arenaService.getArenaState(pin, userId);
          socket.send(JSON.stringify({ type: 'STATE_UPDATE', state }));
          return;
        }

        if (msg.type === 'HOST_START_GAME') {
          const userId = await requireHostUser();
          const pin = requireCurrentPin(msg.pin);
          const state = await arenaService.startGame(userId, pin);
          broadcastToRoom(pin, { type: 'STATE_UPDATE', state });
          return;
        }

        if (msg.type === 'SUBMIT_ANSWER') {
          const pin = requireCurrentPin(msg.pin);
          if (!currentParticipantId) {
            throw new ArenaError(
              'Only joined participants can submit answers.',
              403,
              'PARTICIPANT_REQUIRED'
            );
          }

          const res = await arenaService.submitAnswer(
            pin,
            currentParticipantId,
            msg.questionId,
            msg.selectedChoiceId
          );

          broadcastToRoom(pin, {
            type: 'PLAYER_ANSWERED',
            participantId: currentParticipantId,
            totalAnswered: res.totalAnswers,
            totalPlayers: res.totalPlayers,
          });

          if (res.allAnswered) {
            const endState = await arenaService.endQuestionAfterAllAnswered(pin);
            broadcastToRoom(pin, { type: 'STATE_UPDATE', state: endState });
          }
          return;
        }

        if (msg.type === 'HOST_END_QUESTION') {
          const userId = await requireHostUser();
          const pin = requireCurrentPin(msg.pin);
          const state = await arenaService.endQuestion(userId, pin);
          broadcastToRoom(pin, { type: 'STATE_UPDATE', state });
          return;
        }

        if (msg.type === 'HOST_NEXT_QUESTION') {
          const userId = await requireHostUser();
          const pin = requireCurrentPin(msg.pin);
          const state = await arenaService.nextQuestionOrFinish(userId, pin);
          broadcastToRoom(pin, { type: 'STATE_UPDATE', state });
          return;
        }
      } catch (err: any) {
        socket.send(
          JSON.stringify({
            type: 'ERROR',
            message: err.message || 'Error processing arena message',
            code: err.code || 'ARENA_ERROR',
          })
        );
      }
    });

    socket.on('close', removeFromCurrentRoom);
  });

  // REST Endpoints
  // 1. Host creates a session (Authenticated)
  app.post('/sessions', { preHandler: app.authenticate }, async (request, reply) => {
    try {
      const parsed = createArenaSessionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message },
        });
      }

      const result = await arenaService.createSession(
        request.user!.id,
        parsed.data.quizId,
        parsed.data.timePerQuestionSeconds
      );

      return reply.status(201).send({
        success: true,
        data: result,
      });
    } catch (err: any) {
      if (err instanceof ArenaError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: { code: err.code, message: err.message },
        });
      }
      throw err;
    }
  });

  // 2. Player joins an arena (Public / Authenticated)
  app.post('/join', async (request, reply) => {
    try {
      const parsed = joinArenaSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message },
        });
      }

      // Check optional user auth if logged in
      const userId = await getOptionalUserId(request);

      const { session, participant } = await arenaService.joinSession(
        parsed.data.pin,
        parsed.data.nickname,
        userId
      );

      // Broadcast join event
      const state = await arenaService.getArenaState(session.pin);
      broadcastToRoom(session.pin, {
        type: 'PLAYER_JOINED',
        participant: {
          id: participant.id,
          nickname: participant.nickname,
          score: participant.score,
          streak: participant.streak,
        },
        totalPlayers: state.participants.length,
      });

      const participantToken = await signArenaParticipantToken(
        session.pin,
        participant.id
      );
      reply.setCookie(
        getArenaParticipantCookieName(session.pin),
        participantToken,
        getArenaParticipantCookieOptions()
      );

      return reply.status(200).send({
        success: true,
        data: {
          sessionId: session.id,
          pin: session.pin,
          participantId: participant.id,
          nickname: participant.nickname,
          status: session.status,
        },
      });
    } catch (err: any) {
      if (err instanceof ArenaError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: { code: err.code, message: err.message },
        });
      }
      throw err;
    }
  });

  // 3. Get arena state
  app.get<{ Params: { pin: string } }>('/:pin/state', async (request, reply) => {
    try {
      const access = await getRequestArenaAccess(request, request.params.pin);
      if (!access) {
        return reply.status(401).send({
          success: false,
          error: {
            code: 'ARENA_ACCESS_REQUIRED',
            message: 'Join the arena or sign in as its host to view this session.',
          },
        });
      }

      const userId = await getOptionalUserId(request);
      const state = await arenaService.getArenaState(request.params.pin, userId);
      return reply.status(200).send({
        success: true,
        data: state,
      });
    } catch (err: any) {
      if (err instanceof ArenaError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: { code: err.code, message: err.message },
        });
      }
      throw err;
    }
  });

  // 4. Host starts game
  app.post<{ Params: { pin: string } }>(
    '/:pin/start',
    { preHandler: app.authenticate },
    async (request, reply) => {
      try {
        const state = await arenaService.startGame(request.user!.id, request.params.pin);
        broadcastToRoom(request.params.pin, { type: 'STATE_UPDATE', state });
        return reply.status(200).send({
          success: true,
          data: state,
        });
      } catch (err: any) {
        if (err instanceof ArenaError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    }
  );

  // 5. Submit answer
  app.post<{ Params: { pin: string } }>('/:pin/answer', async (request, reply) => {
    try {
      const parsed = submitArenaAnswerSchema.safeParse({
        pin: request.params.pin,
        ...(request.body as object),
      });

      if (!parsed.success) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message },
        });
      }

      const access = await getRequestArenaAccess(request, request.params.pin);
      if (!access?.participantId) {
        return reply.status(401).send({
          success: false,
          error: {
            code: 'INVALID_PARTICIPANT_SESSION',
            message: 'A valid participant session is required to submit answers.',
          },
        });
      }

      const res = await arenaService.submitAnswer(
        parsed.data.pin,
        access.participantId,
        parsed.data.questionId,
        parsed.data.selectedChoiceId
      );

      broadcastToRoom(request.params.pin, {
        type: 'PLAYER_ANSWERED',
        participantId: access.participantId,
        totalAnswered: res.totalAnswers,
        totalPlayers: res.totalPlayers,
      });

      if (res.allAnswered) {
        const endState = await arenaService.endQuestionAfterAllAnswered(request.params.pin);
        broadcastToRoom(request.params.pin, { type: 'STATE_UPDATE', state: endState });
      }

      return reply.status(200).send({
        success: true,
        data: res,
      });
    } catch (err: any) {
      if (err instanceof ArenaError) {
        return reply.status(err.statusCode).send({
          success: false,
          error: { code: err.code, message: err.message },
        });
      }
      throw err;
    }
  });

  // 6. Host ends question countdown
  app.post<{ Params: { pin: string } }>(
    '/:pin/end-question',
    { preHandler: app.authenticate },
    async (request, reply) => {
      try {
        const state = await arenaService.endQuestion(request.user!.id, request.params.pin);
        broadcastToRoom(request.params.pin, { type: 'STATE_UPDATE', state });
        return reply.status(200).send({
          success: true,
          data: state,
        });
      } catch (err: any) {
        if (err instanceof ArenaError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    }
  );

  // 7. Host next question or finishes
  app.post<{ Params: { pin: string } }>(
    '/:pin/next',
    { preHandler: app.authenticate },
    async (request, reply) => {
      try {
        const state = await arenaService.nextQuestionOrFinish(request.user!.id, request.params.pin);
        broadcastToRoom(request.params.pin, { type: 'STATE_UPDATE', state });
        return reply.status(200).send({
          success: true,
          data: state,
        });
      } catch (err: any) {
        if (err instanceof ArenaError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    }
  );
};
