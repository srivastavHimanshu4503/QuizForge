/**
 * Online SQLite backup: `node dist/ops/backup.js` (inside the backend container).
 *
 * Uses SQLite's backup API through better-sqlite3, so the copy is consistent
 * even while the app is writing (WAL mode). Copying the .db file with cp or tar
 * while the server runs can produce a corrupt backup.
 *
 * Environment:
 *   DATABASE_URL   database to back up (same as the server)
 *   BACKUP_DIR     where to write backups (default: "backups" next to the database)
 *   BACKUP_KEEP    how many backups to keep; older ones are deleted (default: 14)
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BACKUP_NAME = /^quizforge-\d{8}-\d{6}\.db$/;

export interface BackupResult {
  file: string;
  bytes: number;
  removed: string[];
}

function timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export async function backupDatabase(options: {
  source: string;
  dir: string;
  keep: number;
  now?: Date;
}): Promise<BackupResult> {
  const { source, dir, keep } = options;
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error('BACKUP_KEEP must be a whole number of at least 1.');
  }
  if (!fs.existsSync(source)) {
    throw new Error(`Database not found: ${source}`);
  }
  fs.mkdirSync(dir, { recursive: true });

  const file = path.join(dir, `quizforge-${timestamp(options.now ?? new Date())}.db`);
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(file);
  } finally {
    db.close();
  }

  // The copy inherits WAL mode from the source. Switch it to a rollback journal
  // so the backup is one self-contained file with no -wal/-shm side files, then
  // refuse to keep it if SQLite considers it damaged.
  const check = new Database(file, { fileMustExist: true });
  try {
    check.pragma('journal_mode = DELETE');
    const result = check.pragma('integrity_check', { simple: true });
    if (result !== 'ok') {
      throw new Error(`Backup failed SQLite's integrity check: ${String(result)}`);
    }
  } catch (err) {
    check.close();
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
    throw err;
  }
  check.close();

  const backups = fs
    .readdirSync(dir)
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .reverse();
  const removed = backups.slice(keep);
  for (const name of removed) {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(path.join(dir, name + suffix), { force: true });
    }
  }

  return { file, bytes: fs.statSync(file).size, removed };
}

async function main() {
  const source = process.env.DATABASE_URL || 'quizforge.db';
  const dir = process.env.BACKUP_DIR || path.join(path.dirname(path.resolve(source)), 'backups');
  const keep = Number(process.env.BACKUP_KEEP || 14);

  const result = await backupDatabase({ source, dir, keep });
  console.log(`Backup written: ${result.file} (${(result.bytes / 1024).toFixed(1)} kB)`);
  if (result.removed.length > 0) {
    console.log(`Removed ${result.removed.length} old backup(s): ${result.removed.join(', ')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(`Backup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
