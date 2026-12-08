import { test, expect, Browser, Page } from 'playwright/test';
import { loginAsDemo } from './helpers';

/** Manually created contexts do not inherit config `use` options such as baseURL. */
function newContext(browser: Browser) {
  return browser.newContext({ baseURL: test.info().project.use.baseURL });
}

async function newSignedInPage(browser: Browser, role: 'teacher' | 'student'): Promise<Page> {
  const context = await newContext(browser);
  const page = await context.newPage();
  await loginAsDemo(page, role);
  return page;
}

test('guest plays a live arena with a server-issued participant identity', async ({ browser }) => {
  const host = await newSignedInPage(browser, 'teacher');

  const quizRes = await host.request.post('/api/quizzes/generate', {
    data: { topic: 'E2E Arena Battle', questionCount: 1, difficulty: 'easy' },
  });
  expect(quizRes.status()).toBe(201);
  const { quizId } = (await quizRes.json()).data;

  const sessionRes = await host.request.post('/api/arena/sessions', {
    data: { quizId, timePerQuestionSeconds: 60 },
  });
  expect(sessionRes.status()).toBe(201);
  const { pin } = (await sessionRes.json()).data;

  await host.goto(`/arena/host/${pin}`);
  await expect(host.getByRole('heading', { name: new RegExp(`Enter PIN: ${pin}`) })).toBeVisible();
  // The join hint names the host players can actually reach, not a hardcoded domain.
  const joinHost = new URL(host.url()).host;
  await expect(host.getByText(`Join at ${joinHost}/arena`)).toBeVisible();

  // Guest joins in a separate, signed-out browser context.
  const guestContext = await newContext(browser);
  const guest = await guestContext.newPage();
  await guest.goto('/arena');
  await guest.getByPlaceholder('e.g. 849201').fill(pin);
  await guest.getByPlaceholder('e.g. QuantumAce').fill('E2E Guest');
  await guest.getByRole('button', { name: 'Enter Arena Battle' }).click();
  await expect(guest.getByText("You're in the Battle, E2E Guest!")).toBeVisible();

  const participantCookie = (await guestContext.cookies()).find(
    (c) => c.name === `arena_participant_${pin}`
  );
  expect(participantCookie?.httpOnly).toBe(true);

  // Arena state is not readable without a host or participant credential.
  const anonymous = await newContext(browser);
  expect((await anonymous.request.get(`/api/arena/${pin}/state`)).status()).toBe(401);
  await anonymous.close();

  await expect(host.getByText('E2E Guest')).toBeVisible();
  await host.getByRole('button', { name: /Start Battle/ }).click();

  const stateRes = await guest.request.get(`/api/arena/${pin}/state`);
  expect(stateRes.status()).toBe(200);
  const state = (await stateRes.json()).data;
  expect(state.hostId).toBeUndefined();
  const choice = state.currentQuestion.choices[0];

  await guest.getByRole('button', { name: new RegExp(choice.option_text) }).click();

  // The single participant answered, so the server ends the question itself
  // and both screens move straight to the reveal.
  await expect(host.getByText(/Correct Choice:/)).toBeVisible();
  await expect(guest.getByText(/^(CORRECT!|INCORRECT)$/)).toBeVisible();

  await guestContext.close();
  await host.context().close();
});

test('study room chat uses each user\'s authenticated identity', async ({ browser }) => {
  const host = await newSignedInPage(browser, 'teacher');
  const roomRes = await host.request.post('/api/study-rooms', {
    data: { title: 'E2E Study Room' },
  });
  expect(roomRes.status()).toBe(201);
  const { code } = (await roomRes.json()).data;

  await host.goto(`/study/${code}`);
  await expect(host.getByRole('heading', { name: 'E2E Study Room' })).toBeVisible();

  const learner = await newSignedInPage(browser, 'student');
  await learner.goto(`/study/${code}`);
  await expect(learner.getByRole('heading', { name: 'E2E Study Room' })).toBeVisible();

  const message = `hello from e2e ${Date.now()}`;
  await learner.getByPlaceholder('Send a message...').fill(message);
  await learner.getByPlaceholder('Send a message...').press('Enter');

  // The host sees the message under the learner's real display name, which
  // the server derives from the session cookie rather than the client.
  await expect(host.getByText(message)).toBeVisible();
  await expect(host.getByText('Ada Lovelace').first()).toBeVisible();

  await learner.context().close();
  await host.context().close();
});
