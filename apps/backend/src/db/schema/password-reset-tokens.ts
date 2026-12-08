import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { users } from './users';

/**
 * Single-use password reset tokens. Only a SHA-256 hash of the token is
 * stored, so a database leak does not expose usable reset links.
 */
export const passwordResetTokens = sqliteTable(
  'password_reset_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: integer('expires_at').notNull(), // epoch milliseconds
    usedAt: integer('used_at'), // epoch milliseconds
    createdAt: integer('created_at').notNull(), // epoch milliseconds
  },
  (table) => [
    uniqueIndex('password_reset_tokens_hash_idx').on(table.tokenHash),
    index('password_reset_tokens_user_id_idx').on(table.userId),
  ]
);

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
