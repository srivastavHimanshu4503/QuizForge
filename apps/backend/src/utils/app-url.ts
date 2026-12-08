import { env } from '../config/env';

/** Public URL of the web app, without a trailing slash, for links in emails and PDFs. */
export function publicAppUrl(): string {
  return (env.APP_BASE_URL || env.CORS_ORIGIN).replace(/\/+$/, '');
}
