import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/index';
import { runMigrations } from '../db/migrate';
import { backupDatabase } from '../ops/backup';
import { setUserRole } from '../ops/set-role';
import { parseTrustProxy, getProductionConfigWarnings, env } from '../config/env';
import Fastify from 'fastify';

let dir: string;
let dbPath: string;

function addUser(email: string, role = 'student') {
  const db = new Database(dbPath);
  db.prepare(
    'INSERT INTO users (id, email, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(crypto.randomUUID(), email, 'x', 'Ops User', role, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  db.close();
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quizforge-ops-'));
  dbPath = path.join(dir, 'quizforge.db');
  // A real database in WAL mode with the full schema, like production.
  const { sqlite, db } = createDatabase(dbPath);
  runMigrations(db);
  sqlite.close();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('backupDatabase', () => {
  it('writes one self-contained, readable copy while the source is open in WAL mode', async () => {
    addUser('backup.user@example.com');
    // Keep a writer connection open so recent data sits in the WAL, as on a live server.
    const live = new Database(dbPath);
    live.pragma('journal_mode = WAL');
    live.prepare("UPDATE users SET display_name = 'Changed while live'").run();

    const backupDir = path.join(dir, 'backups');
    const result = await backupDatabase({ source: dbPath, dir: backupDir, keep: 5 });
    live.close();

    expect(fs.readdirSync(backupDir)).toEqual([path.basename(result.file)]); // no -wal/-shm
    const copy = new Database(result.file, { readonly: true });
    expect(copy.pragma('journal_mode', { simple: true })).toBe('delete');
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    const row = copy.prepare('SELECT display_name FROM users WHERE email = ?').get('backup.user@example.com') as {
      display_name: string;
    };
    expect(row.display_name).toBe('Changed while live');
    copy.close();
  });

  it('keeps only the newest backups and removes their side files', async () => {
    const backupDir = path.join(dir, 'backups');
    fs.mkdirSync(backupDir);
    fs.writeFileSync(path.join(backupDir, 'quizforge-20200101-000000.db-wal'), '');
    fs.writeFileSync(path.join(backupDir, 'unrelated.txt'), 'keep me');

    const times = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z'];
    fs.copyFileSync(dbPath, path.join(backupDir, 'quizforge-20200101-000000.db'));
    for (const t of times) {
      await backupDatabase({ source: dbPath, dir: backupDir, keep: 2, now: new Date(t) });
    }

    expect(fs.readdirSync(backupDir).sort()).toEqual([
      'quizforge-20260102-000000.db',
      'quizforge-20260103-000000.db',
      'unrelated.txt',
    ]);
  });

  it('rejects a bad keep value and a missing database', async () => {
    await expect(backupDatabase({ source: dbPath, dir, keep: 0 })).rejects.toThrow('BACKUP_KEEP');
    await expect(
      backupDatabase({ source: path.join(dir, 'missing.db'), dir, keep: 1 })
    ).rejects.toThrow('Database not found');
  });
});

describe('setUserRole', () => {
  it('changes the role of an existing account, matching email case-insensitively', () => {
    addUser('teacher.to.be@example.com');
    const result = setUserRole(dbPath, '  Teacher.To.Be@Example.COM ', 'teacher', new Date('2026-05-05T00:00:00Z'));
    expect(result).toEqual({ email: 'teacher.to.be@example.com', previousRole: 'student', role: 'teacher' });

    const db = new Database(dbPath, { readonly: true });
    const row = db.prepare('SELECT role, updated_at FROM users WHERE email = ?').get('teacher.to.be@example.com') as {
      role: string;
      updated_at: string;
    };
    db.close();
    expect(row).toEqual({ role: 'teacher', updated_at: '2026-05-05T00:00:00.000Z' });
  });

  it('refuses unknown roles and unknown accounts', () => {
    addUser('someone@example.com');
    expect(() => setUserRole(dbPath, 'someone@example.com', 'owner')).toThrow('Role must be one of');
    expect(() => setUserRole(dbPath, 'nobody@example.com', 'admin')).toThrow('register first');
  });
});

describe('production proxy and warnings config', () => {
  it('parses TRUST_PROXY into Fastify trustProxy values', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy(' loopback, uniquelocal ')).toBe('loopback,uniquelocal');
  });

  it('uses the forwarded client IP only when the request comes from a private-network proxy', async () => {
    const app = Fastify({ trustProxy: parseTrustProxy('uniquelocal') as never });
    app.get('/ip', async (request) => ({ ip: request.ip }));
    await app.ready();
    const ipFrom = async (remoteAddress: string, forwardedFor: string) =>
      (await app.inject({ method: 'GET', url: '/ip', remoteAddress, headers: { 'x-forwarded-for': forwardedFor } })).json()
        .ip as string;

    // nginx on the Docker network forwarding a real visitor (a spoofed first entry is ignored).
    expect(await ipFrom('172.18.0.3', '198.51.100.1, 203.0.113.9')).toBe('203.0.113.9');
    // Caddy -> nginx -> API: both hops are private.
    expect(await ipFrom('172.18.0.3', '203.0.113.9, 172.18.0.4')).toBe('203.0.113.9');
    // A client reaching the API directly cannot choose its IP with the header.
    expect(await ipFrom('203.0.113.50', '10.0.0.1')).toBe('203.0.113.50');
    await app.close();
  });

  it('warns about production settings that break passkeys, password reset or rate limits', () => {
    const production = { ...env, NODE_ENV: 'production' as const };
    const warnings = getProductionConfigWarnings({
      ...production,
      WEBAUTHN_RP_ID: 'quiz.example.com',
      WEBAUTHN_ORIGIN: 'http://quiz.example.com',
      BREVO_API_KEY: undefined,
      TRUST_PROXY: undefined,
    });
    expect(warnings.join('\n')).toMatch(/passkeys/);
    expect(warnings.join('\n')).toMatch(/password reset/);
    expect(warnings.join('\n')).toMatch(/TRUST_PROXY/);

    expect(
      getProductionConfigWarnings({
        ...production,
        WEBAUTHN_RP_ID: 'quiz.example.com',
        WEBAUTHN_ORIGIN: 'https://quiz.example.com',
        BREVO_API_KEY: 'key',
        EMAIL_FROM_ADDRESS: 'noreply@example.com',
        TRUST_PROXY: 'uniquelocal',
      })
    ).toEqual([]);
    expect(getProductionConfigWarnings({ ...env, NODE_ENV: 'development' })).toEqual([]);
  });
});
