import { test, expect } from 'playwright/test';
import { loginAsDemo, loginWithPassword, logout, uniqueEmail } from './helpers';

test.describe('Authentication', () => {
  test('redirects anonymous visitors to the login page', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Login to your Account' })).toBeVisible();
  });

  test('self-registration creates a learner account only', async ({ page }) => {
    await page.goto('/register');

    // The privileged role picker was removed from public registration.
    await expect(page.getByRole('button', { name: 'Teacher (Instructor)' })).toHaveCount(0);

    await page.getByPlaceholder('e.g. Alex Mercer').fill('E2E Learner');
    await page.getByPlaceholder('name@company.com').fill(uniqueEmail('learner'));
    await page.getByPlaceholder('Min 8 characters').fill('Password123!');
    await page.getByPlaceholder('Re-enter password').fill('Password123!');
    await page.getByRole('button', { name: 'Register', exact: true }).click();

    await expect(page).toHaveURL(/\/$/);
    const me = await page.request.get('/api/auth/me');
    expect(me.status()).toBe(200);
    expect((await me.json()).data.user.role).toBe('student');

    // A crafted request cannot self-assign a privileged role either.
    const escalation = await page.request.post('/api/auth/register', {
      data: {
        email: uniqueEmail('escalation'),
        password: 'Password123!',
        displayName: 'Escalation Attempt',
        role: 'teacher',
      },
    });
    expect(escalation.status()).toBe(400);
  });

  test('dashboard fits the screen without horizontal scrolling', async ({ page }) => {
    await loginAsDemo(page, 'student');
    await expect(page.getByRole('heading', { name: 'Topic MCQ Quiz' })).toBeVisible();

    const { contentWidth, screenWidth } = await page.evaluate(() => ({
      contentWidth: document.documentElement.scrollWidth,
      screenWidth: Math.ceil(window.visualViewport?.width ?? window.innerWidth),
    }));
    expect(contentWidth).toBeLessThanOrEqual(screenWidth);
  });

  test('a learner resets a forgotten password from the emailed link', async ({ page }) => {
    const email = uniqueEmail('reset');
    const registration = await page.request.post('/api/auth/register', {
      data: { email, password: 'OriginalPass123!', displayName: 'Forgetful Learner' },
    });
    expect(registration.status()).toBe(201);
    await page.context().clearCookies();

    await page.goto('/login');
    await page.getByRole('link', { name: 'Forgot Password?' }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);
    // The router keeps the login page visible while this lazy page loads;
    // wait for it so the email goes into the right form.
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByText(/If an account exists for that email/)).toBeVisible();

    // In the test environment emails are captured instead of sent via Brevo.
    const emailRes = await page.request.get(
      `/api/__test__/latest-email?to=${encodeURIComponent(email)}`
    );
    expect(emailRes.status()).toBe(200);
    const { text } = (await emailRes.json()).data;
    const resetLink = text.match(/https?:\/\/\S+\/reset-password\?token=\S+/)?.[0];
    expect(resetLink).toBeTruthy();

    await page.goto(resetLink!);
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    // The one-time token is removed from the address bar after loading.
    await expect(page).toHaveURL(/\/reset-password$/);
    await page.getByLabel('New password', { exact: true }).fill('BrandNewPass456!');
    await page.getByLabel('Confirm new password').fill('BrandNewPass456!');
    await page.getByRole('button', { name: 'Reset password' }).click();
    await expect(page.getByText(/Your password has been reset/)).toBeVisible();

    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Login to your Account' })).toBeVisible();
    await loginWithPassword(page, email, 'BrandNewPass456!');
    await expect(page).toHaveURL(/\/$/);
  });

  test('logout ends the session and clears private browser data', async ({ page }) => {
    await loginAsDemo(page, 'student');

    await page.evaluate(() => {
      localStorage.setItem('quizforge_attempt_e2e', '{"answers":{}}');
      localStorage.setItem('arena_part_123456', 'participant-id');
      localStorage.setItem('color-scheme', 'dark');
    });

    await logout(page);

    const storage = await page.evaluate(() => ({
      attempt: localStorage.getItem('quizforge_attempt_e2e'),
      arena: localStorage.getItem('arena_part_123456'),
      theme: localStorage.getItem('color-scheme'),
    }));
    expect(storage).toEqual({ attempt: null, arena: null, theme: 'dark' });

    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });
});
