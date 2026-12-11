import { defineConfig } from 'tsup';

export default defineConfig({
  // dist/ops/backup.js and dist/ops/set-role.js are operator commands; see DEPLOY.md.
  entry: ['src/server.ts', 'src/ops/backup.ts', 'src/ops/set-role.ts'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  sourcemap: true,
  bundle: true,
  external: [
    'better-sqlite3',
    'fastify',
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/helmet',
    '@fastify/multipart',
    '@fastify/rate-limit',
    'pdf-parse',
  ],
  onSuccess: 'node -e "import(\'node:fs\').then(f => f.cpSync(\'src/db/migrations\', \'dist/db/migrations\', { recursive: true }))"',
});
