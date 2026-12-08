import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { users } from './users';

/**
 * Session tokens that were explicitly revoked (for example on logout) before
 * their natural expiry. Rows can be deleted once `expiresAt` has passed,
 * because the token would be rejected as expired anyway.
 */
export const revokedSessions = sqliteTable(
  'revoked_sessions',
  {
    jti: text('jti').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(), // epoch milliseconds
    revokedAt: integer('revoked_at').notNull(), // epoch milliseconds
  },
  (table) => [index('revoked_sessions_expires_at_idx').on(table.expiresAt)]
);

export type RevokedSession = typeof revokedSessions.$inferSelect;
