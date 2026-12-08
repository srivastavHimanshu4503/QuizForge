import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { eq, lt } from 'drizzle-orm';
import { env } from '../config/env';
import { db } from '../db/index';
import { users, revokedSessions } from '../db/schema/index';

export interface TokenPayload {
  sub: string;
  email: string;
  displayName: string;
  role: 'student' | 'teacher' | 'admin';
}

const SECRET = new TextEncoder().encode(env.JWT_SECRET);
const TOKEN_EXPIRY = '7d';

export async function signToken(payload: TokenPayload): Promise<string> {
  return new SignJWT({
    email: payload.email,
    displayName: payload.displayName,
    role: payload.role,
    // Millisecond issue time (standard `iat` has 1-second resolution), so a
    // password reset can invalidate every session issued before it.
    iatMs: Date.now(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    // Unique session ID so an individual session can be revoked on logout.
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(TOKEN_EXPIRY)
    .sign(SECRET);
}

/**
 * Verifies a session token and returns the user's *current* identity.
 *
 * Besides the signature and expiry, this rejects revoked sessions and
 * deleted accounts, and reads role/name/email from the database so role
 * changes take effect immediately instead of after the token expires.
 */
export async function verifyToken(token: string, database = db): Promise<TokenPayload | null> {
  let sub: string;
  let jti: string;
  let issuedAtMs: number;
  try {
    const { payload } = await jwtVerify(token, SECRET);
    if (!payload.sub || !payload.jti) {
      return null;
    }
    sub = payload.sub;
    jti = payload.jti;
    issuedAtMs =
      typeof payload.iatMs === 'number' ? payload.iatMs : (payload.iat ?? 0) * 1000;
  } catch {
    return null;
  }

  const revoked = database
    .select({ jti: revokedSessions.jti })
    .from(revokedSessions)
    .where(eq(revokedSessions.jti, jti))
    .get();
  if (revoked) {
    return null;
  }

  const user = database
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      sessionsValidAfter: users.sessionsValidAfter,
    })
    .from(users)
    .where(eq(users.id, sub))
    .get();
  if (!user) {
    return null;
  }

  // Sessions issued before a password reset are no longer valid.
  if (user.sessionsValidAfter && issuedAtMs < user.sessionsValidAfter) {
    return null;
  }

  return {
    sub: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
  };
}

/**
 * Revokes the session represented by `token` so it can no longer be used,
 * even if a copy of the cookie was captured. Invalid or already-expired
 * tokens need no revocation and are ignored.
 */
export async function revokeToken(token: string, database = db): Promise<void> {
  let jti: string | undefined;
  let sub: string | undefined;
  let expiresAt: number;
  try {
    const { payload } = await jwtVerify(token, SECRET);
    jti = payload.jti;
    sub = payload.sub;
    expiresAt = (payload.exp ?? 0) * 1000;
  } catch {
    return;
  }
  if (!jti) return;

  const now = Date.now();
  // Expired revocations can be pruned: those tokens fail expiry checks anyway.
  database.delete(revokedSessions).where(lt(revokedSessions.expiresAt, now)).run();

  const userExists = sub
    ? database.select({ id: users.id }).from(users).where(eq(users.id, sub)).get()
    : undefined;

  database
    .insert(revokedSessions)
    .values({ jti, userId: userExists ? sub : null, expiresAt, revokedAt: now })
    .onConflictDoNothing()
    .run();
}
