import { test, expect } from 'playwright/test';
import { loginAsDemo, logout, uniqueEmail } from './helpers';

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

  test('forgot password explains the recovery options instead of a dead end', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Forgot Password?' }).click();
    await expect(page.getByText(/Password reset by email isn't available yet/)).toBeVisible();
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
