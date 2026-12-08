import { eq } from 'drizzle-orm';
import { db } from '../db/index';
import { users } from '../db/schema/index';

/**
 * Admins may view any classroom, its roster, assignments and results.
 * Changing a classroom stays with its own teacher.
 */
export function isAdminUser(userId: string, database = db): boolean {
  const user = database.select({ role: users.role }).from(users).where(eq(users.id, userId)).get();
  return user?.role === 'admin';
}
