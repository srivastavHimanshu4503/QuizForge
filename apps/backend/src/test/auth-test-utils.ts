import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { UserProfile } from '@quiz-forge/shared';
import { db } from '../db';
import { users } from '../db/schema';
import { AUTH_COOKIE_NAME } from '../plugins/auth.plugin';
import { signToken } from '../utils/token';

interface TestUserInput {
  email: string;
  password: string;
  displayName: string;
  role?: UserProfile['role'];
}

export function getCookiePair(
  response: { cookies: Array<{ name: string; value: string }> },
  name: string
): string {
  const cookie = response.cookies.find((entry) => entry.name === name);
  if (!cookie) {
    throw new Error(`Expected response cookie '${name}' was not set`);
  }
  return `${cookie.name}=${cookie.value}`;
}

/**
 * Registers through the public learner-only endpoint. Privileged roles are
 * provisioned directly in the test database, never through public input.
 */
export async function registerTestUser(
  app: FastifyInstance,
  input: TestUserInput
): Promise<{ user: UserProfile; cookie: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      email: input.email,
      password: input.password,
      displayName: input.displayName,
    },
  });

  if (response.statusCode !== 201) {
    throw new Error(
      `Test user registration failed (${response.statusCode}): ${response.payload}`
    );
  }

  const body = JSON.parse(response.payload);
  let user = body.data.user as UserProfile;
  const role = input.role ?? 'student';

  const setCookie = response.headers['set-cookie'];
  let cookie = Array.isArray(setCookie) ? setCookie[0]! : (setCookie as string);

  if (role !== 'student') {
    db.update(users).set({ role }).where(eq(users.id, user.id)).run();

    const token = await signToken({
      sub: user.id,
      email: user.email,
      displayName: user.displayName,
      role,
    });
    cookie = `${AUTH_COOKIE_NAME}=${token}`;
    user = { ...user, role };
  }

  return { user, cookie };
}
