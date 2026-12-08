import { SignJWT, jwtVerify } from 'jose';
import { env } from '../config/env';

const SECRET = new TextEncoder().encode(env.JWT_SECRET);
const AUDIENCE = 'quizforge-arena-participant';
const EXPIRY = '12h';

export const ARENA_PARTICIPANT_COOKIE_PREFIX = 'arena_participant_';

export interface ArenaParticipantTokenPayload {
  pin: string;
  participantId: string;
}

export function getArenaParticipantCookieName(pin: string): string {
  return `${ARENA_PARTICIPANT_COOKIE_PREFIX}${pin}`;
}

export function getArenaParticipantCookieOptions() {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    path: '/api/arena',
    maxAge: 12 * 60 * 60,
  };
}

export async function signArenaParticipantToken(
  pin: string,
  participantId: string
): Promise<string> {
  return new SignJWT({ pin })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(participantId)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(EXPIRY)
    .sign(SECRET);
}

export async function verifyArenaParticipantToken(
  token: string | undefined,
  expectedPin: string
): Promise<ArenaParticipantTokenPayload | null> {
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, SECRET, { audience: AUDIENCE });
    if (
      !payload.sub ||
      typeof payload.pin !== 'string' ||
      payload.pin !== expectedPin
    ) {
      return null;
    }

    return { pin: payload.pin, participantId: payload.sub };
  } catch {
    return null;
  }
}
