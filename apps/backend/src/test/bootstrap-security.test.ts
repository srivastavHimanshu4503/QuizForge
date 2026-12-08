import { describe, expect, it, vi } from 'vitest';
import { env, getProductionConfigErrors } from '../config/env';
import { seedDemoUsers, shouldSeedDemoUsers } from '../db/seed';
import { getAllowedCorsOrigins } from '../app';

describe('Production Bootstrap Security', () => {
  it('allows ordinary non-production configuration', () => {
    const config = {
      ...env,
      NODE_ENV: 'development' as const,
      JWT_SECRET: 'a'.repeat(32),
    };

    expect(getProductionConfigErrors({}, config)).toEqual([]);
  });

  it('requires an explicitly configured production JWT secret', () => {
    const config = {
      ...env,
      NODE_ENV: 'production' as const,
      JWT_SECRET: 'a'.repeat(32),
    };

    expect(getProductionConfigErrors({}, config)).toContain(
      'JWT_SECRET must be explicitly set in production.'
    );
    expect(
      getProductionConfigErrors({ JWT_SECRET: config.JWT_SECRET }, config)
    ).toEqual([]);
  });

  it('rejects publicly known default production JWT secrets', () => {
    const knownSecrets = [
      'quizforge-super-secret-dev-jwt-key-replace-in-production-min-32-chars',
      'quizforge-production-super-secret-jwt-key-min-32-chars',
    ];

    for (const secret of knownSecrets) {
      const config = { ...env, NODE_ENV: 'production' as const, JWT_SECRET: secret };
      expect(
        getProductionConfigErrors({ JWT_SECRET: secret }, config)
      ).toContain('JWT_SECRET must not use a publicly known QuizForge default.');
    }
  });

  it('does not seed demo accounts in production', async () => {
    expect(shouldSeedDemoUsers('production')).toBe(false);
    expect(shouldSeedDemoUsers('development')).toBe(true);
    expect(shouldSeedDemoUsers('test')).toBe(true);

    const database = {
      select: vi.fn(() => {
        throw new Error('Production seeding must stop before database access');
      }),
    };

    await seedDemoUsers(database as any, 'production');
    expect(database.select).not.toHaveBeenCalled();
  });

  it('removes development CORS origins in production', () => {
    expect(getAllowedCorsOrigins('production', 'https://learn.example.com')).toEqual([
      'https://learn.example.com',
    ]);
    expect(getAllowedCorsOrigins('development', 'https://learn.example.com')).toContain(
      'http://localhost:5173'
    );
  });
});
