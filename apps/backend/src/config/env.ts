import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

// Try loading .env from current dir or root
const DEVELOPMENT_JWT_SECRET =
  'quizforge-super-secret-dev-jwt-key-replace-in-production-min-32-chars';
const KNOWN_PUBLIC_JWT_SECRETS = new Set([
  DEVELOPMENT_JWT_SECRET,
  'quizforge-production-super-secret-jwt-key-min-32-chars',
]);
const localEnvPath = path.resolve(process.cwd(), '.env');
const rootEnvPath = path.resolve(process.cwd(), '../../.env');

// dotenv 17+ logs a line on every load unless quiet is set.
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath, quiet: true });
} else if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, quiet: true });
} else {
  dotenv.config({ quiet: true });
}

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().default('quizforge.db'),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters for security')
    .default(DEVELOPMENT_JWT_SECRET),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  GEMINI_API_KEY: z.string().default('dev_gemini_key'),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  NVIDIA_API_KEY: z.string().optional(),
  NVIDIA_MODEL: z.string().default('meta/llama-3.3-70b-instruct'),
  GITHUB_TOKEN: z.string().optional(),
  WEBAUTHN_RP_ID: z.string().default('localhost'),
  WEBAUTHN_ORIGIN: z.string().default('http://localhost:5173'),
  // Transactional email (password reset) via Brevo. Empty strings, as
  // produced by docker-compose `${VAR:-}`, count as "not configured".
  BREVO_API_KEY: z.string().optional().transform((v) => v?.trim() || undefined),
  EMAIL_FROM_ADDRESS: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined)
    .pipe(z.string().email('EMAIL_FROM_ADDRESS must be a valid email address').optional()),
  EMAIL_FROM_NAME: z.string().default('QuizForge'),
  // Which proxies may set X-Forwarded-For. Behind nginx (and Caddy), leave this
  // unset and every request appears to come from the proxy, so per-IP rate
  // limits are shared by all users. See parseTrustProxy for accepted values.
  TRUST_PROXY: z.string().optional(),
  // Public URL of the web app, used for links in emails and certificate PDFs. Defaults to CORS_ORIGIN.
  APP_BASE_URL: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined)
    .pipe(z.string().url('APP_BASE_URL must be an absolute URL').optional()),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:', parsed.error.format());
  throw new Error('Invalid environment configuration');
}

export const env = parsed.data;
export type Env = typeof env;

/**
 * Turns TRUST_PROXY into Fastify's trustProxy option:
 * - unset, empty or "false": trust nothing (request.ip is the TCP peer)
 * - "true": trust every proxy (only safe if nothing can reach the API directly)
 * - a number: trust that many proxy hops
 * - anything else: comma-separated addresses, CIDR ranges or proxy-addr names
 *   such as "loopback,linklocal,uniquelocal" (private networks, e.g. Docker)
 */
export function parseTrustProxy(value: string | undefined): boolean | number | string {
  const v = value?.trim();
  if (!v || v.toLowerCase() === 'false') return false;
  if (v.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .join(',');
}

/** Settings that do not stop the server but will break a feature in production. */
export function getProductionConfigWarnings(config: Env): string[] {
  if (config.NODE_ENV !== 'production') return [];
  const warnings: string[] = [];
  const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1';
  if (config.WEBAUTHN_ORIGIN.startsWith('http://') && !isLocal(config.WEBAUTHN_RP_ID)) {
    warnings.push(
      'WEBAUTHN_ORIGIN is not https://, so browsers will refuse passkeys and the Secure login cookie. Serve the app over HTTPS (see DEPLOY.md).'
    );
  }
  if (!config.BREVO_API_KEY) {
    warnings.push('BREVO_API_KEY is not set, so password reset is turned off.');
  }
  if (!config.TRUST_PROXY) {
    warnings.push(
      'TRUST_PROXY is not set. Behind a reverse proxy, all users share the proxy IP for rate limits.'
    );
  }
  return warnings;
}

export function getProductionConfigErrors(
  rawEnv: NodeJS.ProcessEnv,
  config: Env
): string[] {
  if (config.NODE_ENV !== 'production') {
    return [];
  }

  const errors: string[] = [];

  if (!rawEnv.JWT_SECRET) {
    errors.push('JWT_SECRET must be explicitly set in production.');
  } else if (KNOWN_PUBLIC_JWT_SECRETS.has(config.JWT_SECRET)) {
    errors.push('JWT_SECRET must not use a publicly known QuizForge default.');
  }

  if (config.BREVO_API_KEY && !config.EMAIL_FROM_ADDRESS) {
    errors.push(
      'EMAIL_FROM_ADDRESS must be set to a Brevo-verified sender when BREVO_API_KEY is configured.'
    );
  }

  return errors;
}

const productionConfigErrors = getProductionConfigErrors(process.env, parsed.data);
if (productionConfigErrors.length > 0) {
  console.error('❌ Unsafe production configuration:');
  for (const error of productionConfigErrors) {
    console.error(`  - ${error}`);
  }
  throw new Error('Unsafe production environment configuration');
}

for (const warning of getProductionConfigWarnings(parsed.data)) {
  console.warn(`[config] Warning: ${warning}`);
}
