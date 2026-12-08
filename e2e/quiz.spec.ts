import { test, expect } from 'playwright/test';
import { loginAsDemo, waitForProviderReady } from './helpers';

test('learner generates, answers, and submits a multi-question quiz', async ({ page }) => {
  await loginAsDemo(page, 'student');

  await page.getByRole('heading', { name: 'Topic MCQ Quiz' }).click();
  await expect(page.getByRole('heading', { name: 'Create AI Topic Quiz' })).toBeVisible();

  await page.getByPlaceholder(/Distributed Consensus/).fill('SQLite Internals');
  await page.getByRole('button', { name: '3 MCQs' }).click();
  await waitForProviderReady(page);

  // The learner-facing attempt payload must not include answer keys.
  const attemptResponse = page.waitForResponse(
    (res) =>
      /\/api\/attempts\/[^/]+$/.test(new URL(res.url()).pathname) &&
      res.request().method() === 'GET'
  );
  await page.getByRole('button', { name: 'Generate & Start Quiz' }).click();

  await expect(page).toHaveURL(/\/quiz\/[^/]+$/);
  const attemptBody = await (await attemptResponse).text();
  expect(attemptBody).not.toContain('correct_choice_id');
  expect(attemptBody).not.toContain('correctChoiceId');
  expect(attemptBody).not.toContain('explanation');

  const questions: Array<{
    question: string;
    choices: Array<{ choice_id: string; option_text: string }>;
  }> = JSON.parse(attemptBody).data.questions;
  expect(questions).toHaveLength(3);

  // Answer every question with choice A (the mock provider's correct answer),
  // moving forward with the Next button and reviewing on the last question.
  for (const [index, question] of questions.entries()) {
    await expect(page.getByText(`Question ${index + 1} of 3`)).toBeVisible();
    await expect(page.getByText(question.question)).toBeVisible();

    const choiceA = question.choices.find((c) => c.choice_id === 'A')!;
    await page.getByRole('button', { name: new RegExp(choiceA.option_text) }).click();
    await expect(page.getByText('Choice A', { exact: true })).toBeVisible();

    if (index < questions.length - 1) {
      await page.getByRole('button', { name: 'Next Question' }).click();
    }
  }

  await page.getByRole('button', { name: 'Review & Submit' }).click();
  // The submit dialog reflects autosaved answers for all three questions.
  await expect(page.getByText('Answered Questions:', { exact: true })).toBeVisible();

  const submitResponse = page.waitForResponse(
    (res) => /\/api\/attempts\/[^/]+\/submit$/.test(new URL(res.url()).pathname)
  );
  await page.getByRole('button', { name: 'Confirm & Submit' }).click();

  const submitted = (await (await submitResponse).json()).data;
  expect(submitted.score).toBe(3);
  expect(submitted.unansweredCount).toBe(0);

  await expect(page).toHaveURL(/\/quiz\/[^/]+\/results$/);
  await expect(page.getByText('Final Score')).toBeVisible();
  await expect(page.getByText('Accuracy').first()).toBeVisible();
});
