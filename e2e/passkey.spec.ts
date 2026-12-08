import { test, expect } from 'playwright/test';
import { logout, uniqueEmail } from './helpers';

/**
 * Exercises the real WebAuthn ceremony using Chromium's virtual authenticator
 * (a software platform authenticator with user verification), so the
 * server-side origin, RP ID, challenge-cookie, and user-verification checks
 * all run against genuine browser-produced credentials.
 */
test('user registers a passkey and signs in with it', async ({ page }) => {
  const email = uniqueEmail('passkey');
  const registration = await page.request.post('/api/auth/register', {
    data: { email, password: 'Password123!', displayName: 'Passkey Tester' },
  });
  expect(registration.status()).toBe(201);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  // 1. Register a passkey from the vault while signed in with a password.
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage Biometric Passkeys' }).click();
  await page.getByPlaceholder('Device nickname (e.g. MacBook Pro, Work PC)').fill('E2E Virtual Key');
  await page.getByRole('button', { name: 'Add Passkey' }).click();
  await expect(page.getByText('Passkey "E2E Virtual Key" registered successfully!')).toBeVisible();
  await page.getByRole('button', { name: 'Close passkey settings modal' }).click();

  // 2. Sign out, then sign back in using only the passkey.
  await logout(page);

  const verifyResponse = page.waitForResponse((res) =>
    res.url().endsWith('/api/auth/passkey/login-verify')
  );
  await page.getByTestId('passkey-login-button').click();

  const verify = await verifyResponse;
  expect(verify.status()).toBe(200);
  const verifyBody = await verify.json();
  expect(verifyBody.data.user.email).toBe(email);
  // The session lives only in the HttpOnly cookie, never in the response body.
  expect(verifyBody.data.token).toBeUndefined();

  await expect(page).toHaveURL(/\/$/);
  const me = await page.request.get('/api/auth/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).data.user.email).toBe(email);

  const cookies = await page.context().cookies();
  expect(cookies.find((c) => c.name === 'quizforge_token')?.httpOnly).toBe(true);
});
