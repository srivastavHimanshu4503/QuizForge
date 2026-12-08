import { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { WebSocket } from 'ws';
import {
  createStudyRoomSchema,
  StudyRoomWsClientMessage,
  StudyRoomWsServerMessage,
  WhiteboardStroke,
  StudyRoomParticipant,
  ChatMessage,
} from '@quiz-forge/shared';
import { studyRoomService, StudyRoomError } from '../services/study-room.service';

// In-Memory Room Registries
// Map: roomId -> Map<userId, { ws: WebSocket; participant: StudyRoomParticipant }>
const roomSockets = new Map<string, Map<string, { ws: WebSocket; participant: StudyRoomParticipant }>>();
// Map: roomId -> WhiteboardStroke[]
const roomStrokes = new Map<string, WhiteboardStroke[]>();
// Map: roomId -> number (current active question index)
const roomQuestionIndex = new Map<string, number>();

export function getActiveParticipantCount(roomId: string): number {
  return roomSockets.get(roomId)?.size || 0;
}

export function broadcastToRoom(
  roomId: string,
  message: StudyRoomWsServerMessage,
  excludeUserId?: string
) {
  const participants = roomSockets.get(roomId);
  if (!participants) return;
  const payload = JSON.stringify(message);

  for (const [userId, session] of participants.entries()) {
    if (excludeUserId && userId === excludeUserId) continue;
    if (session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(payload);
    }
  }
}

export const studyRoomRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // Study-room metadata, membership, and real-time collaboration require a
  // signed-in user. WebSocket identity comes from this authenticated request.
  app.addHook('preHandler', app.authenticate);

  // WebSocket endpoint for real-time collaboration
  app.get('/ws', { websocket: true }, (socket: WebSocket, request: FastifyRequest) => {
    let currentRoomId: string | null = null;
    let currentUserId: string | null = null;
    const authenticatedUserId = request.user?.id;
    const authenticatedUserName = request.user?.displayName || 'Participant';

    const cleanup = () => {
      if (currentRoomId && currentUserId) {
        const participants = roomSockets.get(currentRoomId);
        if (participants) {
          participants.delete(currentUserId);
          if (participants.size === 0) {
            roomSockets.delete(currentRoomId);
            // keep strokes in memory for reconnection, or let them stay
          } else {
            broadcastToRoom(currentRoomId, {
              type: 'PARTICIPANT_LEFT',
              userId: currentUserId,
            });
          }
        }
      }
    };

    const requireHost = (): StudyRoomParticipant => {
      if (!currentRoomId || !currentUserId) {
        throw new Error('Join the study room first.');
      }
      const participant = roomSockets.get(currentRoomId)?.get(currentUserId)?.participant;
      if (!participant || participant.role !== 'host') {
        throw new Error('Only the room host can perform this action.');
      }
      return participant;
    };

    socket.on('close', () => {
      cleanup();
    });

    socket.on('error', () => {
      cleanup();
    });

    socket.on('message', async (rawMsg: string | Buffer) => {
      try {
        const text = rawMsg.toString();
        const msg = JSON.parse(text) as StudyRoomWsClientMessage;

        if (msg.type === 'PING') {
          socket.send(JSON.stringify({ type: 'PONG' }));
          return;
        }

        if (msg.type === 'JOIN_ROOM') {
          try {
            if (!authenticatedUserId) {
              socket.send(
                JSON.stringify({
                  type: 'ERROR',
                  message: 'Authentication required to join a study room.',
                })
              );
              socket.close();
              return;
            }

            const room = await studyRoomService.getRoom(msg.roomIdOrCode);
            if (room.status === 'ended') {
              socket.send(
                JSON.stringify({
                  type: 'ERROR',
                  message: 'This study room has already ended.',
                })
              );
              return;
            }

            cleanup();

            const roomId = room.id;
            const isHost = room.hostUserId === authenticatedUserId;
            const participant: StudyRoomParticipant = {
              userId: authenticatedUserId,
              userName: authenticatedUserName,
              role: isHost ? 'host' : 'participant',
              joinedAt: new Date().toISOString(),
              isMuted: false,
              isHandRaised: false,
            };

            if (!roomSockets.has(roomId)) {
              roomSockets.set(roomId, new Map());
            }

            const participantsMap = roomSockets.get(roomId)!;

            if (
              participantsMap.size >= room.maxParticipants &&
              !participantsMap.has(authenticatedUserId)
            ) {
              socket.send(
                JSON.stringify({
                  type: 'ERROR',
                  message: 'Study room is at full capacity.',
                })
              );
              return;
            }

            await studyRoomService.ensureRoomMembership(
              roomId,
              authenticatedUserId,
              isHost ? 'host' : 'participant'
            );

            currentRoomId = roomId;
            currentUserId = authenticatedUserId;
            participantsMap.set(authenticatedUserId, { ws: socket, participant });

            if (!roomStrokes.has(roomId)) {
              roomStrokes.set(roomId, []);
            }
            if (!roomQuestionIndex.has(roomId)) {
              roomQuestionIndex.set(roomId, 0);
            }

            // Send full room state to the newly joined peer
            const existingStrokes = roomStrokes.get(roomId) || [];
            const activeIndex = roomQuestionIndex.get(roomId) || 0;
            const allParticipants = Array.from(participantsMap.values()).map((p) => p.participant);

            socket.send(
              JSON.stringify({
                type: 'ROOM_STATE',
                room: {
                  ...room,
                  activeParticipantsCount: allParticipants.length,
                },
                strokes: existingStrokes,
                activeQuestionIndex: activeIndex,
                participants: allParticipants,
              })
            );

            // Broadcast join to all other room members
            broadcastToRoom(
              roomId,
              {
                type: 'PARTICIPANT_JOINED',
                participant,
              },
              authenticatedUserId
            );
          } catch (err) {
            socket.send(
              JSON.stringify({
                type: 'ERROR',
                message: err instanceof Error ? err.message : 'Failed to join room',
              })
            );
          }
          return;
        }

        if (msg.type === 'LEAVE_ROOM') {
          cleanup();
          currentRoomId = null;
          currentUserId = null;
          return;
        }

        if (msg.type === 'WB_STROKE') {
          if (!currentRoomId || !currentUserId) return;
          const participant = roomSockets.get(currentRoomId)?.get(currentUserId)?.participant;
          if (!participant) return;

          // Never trust identity fields supplied by a client stroke payload.
          const stroke: WhiteboardStroke = {
            ...msg.stroke,
            userId: currentUserId,
            userName: participant.userName,
          };

          const strokes = roomStrokes.get(currentRoomId) || [];
          strokes.push(stroke);
          // Keep stroke buffer bounded to 2000 strokes
          if (strokes.length > 2000) {
            strokes.shift();
          }
          roomStrokes.set(currentRoomId, strokes);

          broadcastToRoom(
            currentRoomId,
            {
              type: 'WB_STROKE_BROADCAST',
              stroke,
            },
            currentUserId
          );
          return;
        }

        if (msg.type === 'WB_CLEAR') {
          if (!currentRoomId) return;
          requireHost();
          roomStrokes.set(currentRoomId, []);
          broadcastToRoom(currentRoomId, { type: 'WB_CLEAR_BROADCAST' });
          return;
        }

        if (msg.type === 'WB_UNDO') {
          if (!currentRoomId || !currentUserId) return;
          const participant = roomSockets.get(currentRoomId)?.get(currentUserId)?.participant;
          if (!participant) return;

          const strokes = roomStrokes.get(currentRoomId) || [];
          const target = msg.strokeId
            ? strokes.find((s) => s.id === msg.strokeId)
            : strokes[strokes.length - 1];

          if (
            participant.role !== 'host' &&
            (!target || target.userId !== currentUserId)
          ) {
            throw new Error('You can only undo your own strokes.');
          }

          if (strokes.length > 0) {
            const popped = msg.strokeId
              ? strokes.filter((s) => s.id !== msg.strokeId)
              : strokes.slice(0, -1);
            roomStrokes.set(currentRoomId, popped);
            broadcastToRoom(currentRoomId, {
              type: 'WB_UNDO_BROADCAST',
              strokeId: msg.strokeId || strokes[strokes.length - 1]?.id,
            });
          }
          return;
        }

        if (msg.type === 'WB_CURSOR') {
          if (!currentRoomId || !currentUserId) return;
          const participant = roomSockets.get(currentRoomId)?.get(currentUserId)?.participant;
          broadcastToRoom(
            currentRoomId,
            {
              type: 'WB_CURSOR_BROADCAST',
              userId: currentUserId,
              userName: participant?.userName || 'Peer',
              x: msg.x,
              y: msg.y,
            },
            currentUserId
          );
          return;
        }

        if (msg.type === 'SELECT_QUESTION') {
          if (!currentRoomId) return;
          requireHost();
          if (
            !Number.isInteger(msg.questionIndex) ||
            msg.questionIndex < 0 ||
            msg.questionIndex > 500
          ) {
            throw new Error('Invalid question index.');
          }
          roomQuestionIndex.set(currentRoomId, msg.questionIndex);
          broadcastToRoom(currentRoomId, {
            type: 'QUESTION_SYNC',
            questionIndex: msg.questionIndex,
          });
          return;
        }

        if (msg.type === 'TOGGLE_HAND') {
          if (!currentRoomId || !currentUserId) return;
          const userSession = roomSockets.get(currentRoomId)?.get(currentUserId);
          if (userSession) {
            userSession.participant.isHandRaised = msg.raised;
            broadcastToRoom(currentRoomId, {
              type: 'PARTICIPANT_UPDATE',
              participant: userSession.participant,
            });
          }
          return;
        }

        if (msg.type === 'AUDIO_STATE') {
          if (!currentRoomId || !currentUserId) return;
          const userSession = roomSockets.get(currentRoomId)?.get(currentUserId);
          if (userSession) {
            userSession.participant.isMuted = msg.isMuted;
            broadcastToRoom(currentRoomId, {
              type: 'PARTICIPANT_UPDATE',
              participant: userSession.participant,
            });
          }
          return;
        }

        if (msg.type === 'CHAT_MESSAGE') {
          if (!currentRoomId || !currentUserId) return;
          const participant = roomSockets.get(currentRoomId)?.get(currentUserId)?.participant;
          const message: ChatMessage = {
            id: crypto.randomUUID(),
            userId: currentUserId,
            userName: participant?.userName || 'Peer',
            text: msg.text.slice(0, 1000),
            timestamp: new Date().toISOString(),
          };
          broadcastToRoom(currentRoomId, {
            type: 'CHAT_BROADCAST',
            message,
          });
          return;
        }

        if (msg.type === 'WEBRTC_SIGNAL') {
          if (!currentRoomId || !currentUserId) return;
          const targetSession = roomSockets.get(currentRoomId)?.get(msg.targetUserId);
          if (targetSession && targetSession.ws.readyState === WebSocket.OPEN) {
            targetSession.ws.send(
              JSON.stringify({
                type: 'WEBRTC_SIGNAL_FORWARD',
                fromUserId: currentUserId,
                signal: msg.signal,
              })
            );
          }
          return;
        }
      } catch (err) {
        socket.send(
          JSON.stringify({
            type: 'ERROR',
            message: err instanceof Error ? err.message : 'Failed to process message',
          })
        );
      }
    });
  });

  // REST Routes

  // POST /api/study-rooms (Create study room, auth required)
  app.post('/', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parseResult = createStudyRoomSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid study room data',
          details: parseResult.error.format(),
        },
      });
    }

    try {
      const room = await studyRoomService.createRoom(request.user!.id, parseResult.data);
      return reply.status(201).send({
        success: true,
        data: room,
      });
    } catch (err: unknown) {
      if (err instanceof StudyRoomError) {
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

  // GET /api/study-rooms/active (List active rooms)
  app.get('/active', async (_request, reply) => {
    try {
      const rooms = await studyRoomService.listActiveRooms();
      const enriched = rooms.map((r) => ({
        ...r,
        activeParticipantsCount: getActiveParticipantCount(r.id),
      }));
      return reply.status(200).send({
        success: true,
        data: enriched,
      });
    } catch (err: unknown) {
      if (err instanceof StudyRoomError) {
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

  // GET /api/study-rooms/:roomIdOrCode (Get room details)
  app.get('/:roomIdOrCode', async (request, reply) => {
    const { roomIdOrCode } = request.params as { roomIdOrCode: string };
    try {
      const room = await studyRoomService.getRoom(roomIdOrCode);
      const activeCount = getActiveParticipantCount(room.id);
      const participantSessions = roomSockets.get(room.id);
      const activeParticipants = participantSessions
        ? Array.from(participantSessions.values()).map((p) => p.participant)
        : [];

      return reply.status(200).send({
        success: true,
        data: {
          ...room,
          activeParticipantsCount: activeCount,
          activeParticipants,
        },
      });
    } catch (err: unknown) {
      if (err instanceof StudyRoomError) {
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

  // POST /api/study-rooms/:roomId/end (Host ends study room)
  app.post('/:roomId/end', { preHandler: [app.authenticate] }, async (request, reply) => {
    const { roomId } = request.params as { roomId: string };
    try {
      const room = await studyRoomService.endRoom(request.user!.id, roomId);
      broadcastToRoom(room.id, { type: 'ROOM_ENDED' });
      return reply.status(200).send({
        success: true,
        data: room,
      });
    } catch (err: unknown) {
      if (err instanceof StudyRoomError) {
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
};
