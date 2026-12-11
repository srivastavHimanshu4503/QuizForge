import { defineConfig, devices } from 'playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Browser smoke tests run against an isolated stack:
 * - backend on 127.0.0.1:4100 with a throwaway SQLite file and the mock LLM
 * - Vite dev server on 127.0.0.1:5183 proxying /api (incl. WebSockets) to it
 *
 * Real LLM keys from the local .env are explicitly disabled so tests are
 * deterministic and never call external providers.
 */
const BACKEND_PORT = 4100;
const FRONTEND_PORT = 5183;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
// WebAuthn rejects IP addresses as relying-party IDs, so the browser-facing
// origin must use the `localhost` hostname for passkey tests to work.
const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

const e2eTmpDir = path.resolve(__dirname, 'e2e', '.tmp');
const e2eDatabase = path.join(e2eTmpDir, 'quizforge-e2e.db');

// Start every run from an empty database. Only the main runner process does
// this; worker processes also load this config and must not delete the
// database while the backend is using it.
if (!process.env.TEST_WORKER_INDEX) {
  fs.rmSync(e2eTmpDir, { recursive: true, force: true });
}

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  // The backend shares one SQLite file; serial workers keep runs deterministic.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: FRONTEND_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      // Phone-sized viewport for the core journeys (navigation drawer,
      // stacked layouts, touch targets).
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'] },
      testMatch: /(auth|quiz)\.spec\.ts$/,
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @quiz-forge/backend exec tsx src/server.ts',
      url: `${BACKEND_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(BACKEND_PORT),
        DATABASE_URL: e2eDatabase,
        JWT_SECRET: 'quizforge-e2e-only-jwt-secret-not-for-production-use',
        CORS_ORIGIN: FRONTEND_URL,
        WEBAUTHN_ORIGIN: FRONTEND_URL,
        WEBAUTHN_RP_ID: 'localhost',
        // Placeholder values the providers treat as "not configured".
        GROQ_API_KEY: 'gsk_your_e2e_disabled',
        NVIDIA_API_KEY: 'nvapi-your_e2e_disabled',
        GEMINI_API_KEY: 'dev_gemini_key',
        GITHUB_TOKEN: 'ghp_your_e2e_disabled',
      },
    },
    {
      // --bypass-lock: Vite 8 refuses to start while another dev server for this
      // project runs (for example `pnpm dev` on 5173). This one is isolated on its
      // own port and backend, so it is safe to run alongside.
      command: `pnpm --filter @quiz-forge/frontend exec vite --host localhost --port ${FRONTEND_PORT} --strictPort --bypass-lock`,
      url: FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        API_PROXY_TARGET: BACKEND_URL,
      },
    },
  ],
});
