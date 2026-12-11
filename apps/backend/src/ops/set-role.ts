/**
 * Change an existing account's role: `node dist/ops/set-role.js <email> <student|teacher|admin>`
 * (inside the backend container).
 *
 * Public registration only creates students, so this is how teachers and admins
 * are set up: the person registers normally, then the operator runs this.
 * The new role applies to their next request, because the server reads the
 * role from the database every time.
 */
import Database from 'better-sqlite3';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROLES = ['student', 'teacher', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export function setUserRole(
  databasePath: string,
  email: string,
  role: string,
  now: Date = new Date()
): { email: string; previousRole: Role; role: Role } {
  if (!(ROLES as readonly string[]).includes(role)) {
    throw new Error(`Role must be one of: ${ROLES.join(', ')}.`);
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) throw new Error('An email address is required.');

  const db = new Database(databasePath, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    const user = db
      .prepare('SELECT role FROM users WHERE email = ?')
      .get(normalizedEmail) as { role: Role } | undefined;
    if (!user) {
      throw new Error(`No account with email ${normalizedEmail}. They need to register first.`);
    }
    db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE email = ?').run(
      role,
      now.toISOString(),
      normalizedEmail
    );
    return { email: normalizedEmail, previousRole: user.role, role: role as Role };
  } finally {
    db.close();
  }
}

function main() {
  const [email, role] = process.argv.slice(2);
  if (!email || !role) {
    console.error('Usage: node dist/ops/set-role.js <email> <student|teacher|admin>');
    process.exit(2);
  }
  const result = setUserRole(process.env.DATABASE_URL || 'quizforge.db', email, role);
  console.log(`${result.email}: ${result.previousRole} -> ${result.role}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
