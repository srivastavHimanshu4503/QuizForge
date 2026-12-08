import { test, expect, Browser, Page } from 'playwright/test';
import { loginAsDemo, uniqueEmail } from './helpers';

function newContext(browser: Browser) {
  return browser.newContext({ baseURL: test.info().project.use.baseURL });
}

async function newTeacherPage(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await loginAsDemo(page, 'teacher');
  return page;
}

test('teacher replaces the join code and removes a student from the roster', async ({ browser }) => {
  const teacher = await newTeacherPage(browser);
  const className = `E2E Roster ${Date.now()}`;
  const createRes = await teacher.request.post('/api/classrooms', { data: { name: className } });
  expect(createRes.status()).toBe(201);
  const { code: oldCode } = (await createRes.json()).data;

  // A student signs up and joins with the current code.
  const student = await (await newContext(browser)).newPage();
  const email = uniqueEmail('roster');
  const reg = await student.request.post('/api/auth/register', {
    data: { email, password: 'Password123!', displayName: 'Roster Student' },
  });
  expect(reg.status()).toBe(201); // registering signs the student in
  const join = await student.request.post('/api/classrooms/join', { data: { code: oldCode } });
  expect(join.status()).toBe(200);

  await teacher.goto('/classrooms');
  // The page may auto-select the newest classroom, which also shows its name as the
  // detail heading (h2), so click the card in the list (h3).
  await teacher.getByRole('heading', { level: 3, name: className }).click();
  await expect(teacher.getByText(oldCode, { exact: true }).first()).toBeVisible();

  // New join code: confirm the dialog, then the old code disappears.
  teacher.once('dialog', (d) => d.accept());
  await teacher.getByRole('button', { name: 'Create a new join code' }).click();
  await expect(teacher.getByText(oldCode, { exact: true })).toHaveCount(0);

  // Remove the student from the roster.
  await teacher.getByRole('button', { name: /Student Roster/ }).click();
  await expect(teacher.getByText('Roster Student')).toBeVisible();
  teacher.once('dialog', (d) => d.accept());
  await teacher.getByRole('button', { name: 'Remove Roster Student from the classroom' }).click();
  await expect(teacher.getByText('No students have joined yet.', { exact: false })).toBeVisible();

  // The removed student can no longer open the classroom.
  const classroomId = (await createRes.json()).data.id;
  const view = await student.request.get(`/api/classrooms/${classroomId}`);
  expect(view.status()).toBe(403);
});
