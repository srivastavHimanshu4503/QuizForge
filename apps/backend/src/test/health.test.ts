import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { registerTestUser } from './auth-test-utils';
import { sqlite } from '../db/index';

describe('Health Check API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health returns 200 with only the overall status', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
    });

    expect(response.statusCode).toBe(200);

    const body = JSON.parse(response.payload);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('ok');
    expect(typeof body.data.timestamp).toBe('string');
    // Diagnostics are not public.
    expect(Object.keys(body.data).sort()).toEqual(['status', 'timestamp']);
  });

  it('GET /api/health returns 503 without the error text when the database check fails', async () => {
    const spy = vi.spyOn(sqlite, 'prepare').mockImplementationOnce(() => {
      throw new Error('SQLITE_IOERR: disk I/O error at /data/quizforge.db');
    });
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    spy.mockRestore();

    expect(response.statusCode).toBe(503);
    const body = JSON.parse(response.payload);
    expect(body.success).toBe(false);
    expect(body.data.status).toBe('error');
    expect(response.payload).not.toContain('SQLITE_IOERR');
    expect(response.payload).not.toContain('/data/');
  });
  it('GET /api/health/details is admin-only and returns diagnostics', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/api/health/details' });
    expect(anonymous.statusCode).toBe(401);

    const runId = Date.now();
    const student = await registerTestUser(app, {
      email: `health.student.${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Health Student',
    });
    const asStudent = await app.inject({
      method: 'GET',
      url: '/api/health/details',
      headers: { cookie: student.cookie },
    });
    expect(asStudent.statusCode).toBe(403);

    const admin = await registerTestUser(app, {
      email: `health.admin.${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Health Admin',
      role: 'admin',
    });
    const asAdmin = await app.inject({
      method: 'GET',
      url: '/api/health/details',
      headers: { cookie: admin.cookie },
    });
    expect(asAdmin.statusCode).toBe(200);
    const body = JSON.parse(asAdmin.payload);
    expect(body.data.status).toBe('ok');
    expect(body.data.database.status).toBe('healthy');
    expect(body.data.database.driver).toBe('better-sqlite3');
    expect(body.data.database.wal).toBe(true);
    expect(typeof body.data.uptime).toBe('number');
    expect(body.data.environment).toBe('test');
  });
});
