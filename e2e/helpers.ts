import { expect, Page } from 'playwright/test';

export const DEMO_PASSWORD = 'QuizForge2026!';

/** Reads the arithmetic CAPTCHA shown on the login page and fills in the answer. */
export async function solveLoginCaptcha(page: Page): Promise<void> {
  const challenge = page.getByText(/^What is \d+ [+\-*] \d+\?$/);
  await expect(challenge).toBeVisible();

  const text = (await challenge.textContent()) ?? '';
  const match = text.match(/^What is (\d+) ([+\-*]) (\d+)\?$/);
  if (!match) throw new Error(`Unrecognized CAPTCHA challenge: "${text}"`);

  const left = Number(match[1]);
  const right = Number(match[3]);
  const answer =
    match[2] === '+' ? left + right : match[2] === '-' ? left - right : left * right;

  await page.getByPlaceholder('Enter numerical answer').fill(String(answer));
}

/** Signs in through the real login form using a seeded demo account. */
export async function loginAsDemo(page: Page, role: 'teacher' | 'student'): Promise<void> {
  await page.goto('/login');
  await page
    .getByRole('button', { name: role === 'teacher' ? 'Teacher (Instructor)' : 'Student (Learner)' })
    .click();
  await solveLoginCaptcha(page);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Signs in through the login form with explicit credentials. */
export async function loginWithPassword(page: Page, email: string, password: string): Promise<void> {
  await expect(page).toHaveURL(/\/login$/);
  await page.getByPlaceholder('Enter email address').fill(email);
  await page.getByPlaceholder('Password', { exact: true }).fill(password);
  await solveLoginCaptcha(page);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@e2e.test`;
}

/** Logs out on both desktop (sidebar) and phone (navigation drawer) layouts. */
export async function logout(page: Page): Promise<void> {
  const logoutButton = page.getByRole('button', { name: 'Log Out' });
  const menuToggle = page.getByRole('button', { name: 'Toggle navigation menu' });

  // Wait for the app shell to render, then use whichever control this
  // layout exposes (desktop sidebar button or phone navigation drawer).
  await expect(logoutButton.or(menuToggle).first()).toBeVisible();
  if (!(await logoutButton.first().isVisible())) {
    await menuToggle.click();
  }
  await logoutButton.first().click();
  await expect(page).toHaveURL(/\/login$/);
}

/**
 * Upload and topic modals load their AI provider list asynchronously and
 * pick the first available one. Submitting before that finishes would send
 * an unconfigured default provider, so wait until one is marked Ready.
 */
export async function waitForProviderReady(page: Page): Promise<void> {
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
}
