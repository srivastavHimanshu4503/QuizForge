import { test, expect } from 'playwright/test';
import { loginAsDemo, waitForProviderReady } from './helpers';

// Minimal one-page PDF with an extractable text line (same fixture the
// backend ingestion tests use).
const VALID_PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n' +
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n' +
    '4 0 obj << /Length 85 >> stream\n' +
    'BT /F1 12 Tf 50 700 Td (Software Engineering and Distributed Systems Architecture Design Principles in Practice) Tj ET\n' +
    'endstream endobj\n' +
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n' +
    'xref\n' +
    '0 6\n' +
    '0000000000 65535 f \n' +
    '0000000010 00000 n \n' +
    '0000000059 00000 n \n' +
    '0000000116 00000 n \n' +
    '0000000251 00000 n \n' +
    '0000000385 00000 n \n' +
    'trailer << /Size 6 /Root 1 0 R >>\n' +
    'startxref\n' +
    '463\n' +
    '%%EOF\n'
);

test.describe('Content ingestion', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsDemo(page, 'student');
  });

  test('URL ingestion refuses internal and loopback addresses', async ({ page }) => {
    await page.getByRole('button', { name: /URL Article/ }).click();
    const urlInput = page.getByPlaceholder('https://example.com/engineering/microservices-guide');
    const submit = page.getByRole('button', { name: 'Ingest URL & Generate Assessment' });

    // Points at this test backend's own health endpoint.
    await urlInput.fill('http://127.0.0.1:4100/api/health');
    await submit.click();
    await expect(page.getByText(/private or reserved IP address '127\.0\.0\.1' is strictly blocked/)).toBeVisible();

    await urlInput.fill('http://localhost:4100/api/health');
    await submit.click();
    await expect(page.getByText(/internal or loopback host 'localhost' is prohibited/)).toBeVisible();

    // Cloud metadata endpoints are a classic SSRF target.
    await urlInput.fill('http://169.254.169.254/latest/meta-data/');
    await submit.click();
    await expect(page.getByText(/'169\.254\.169\.254' is strictly blocked/)).toBeVisible();
  });

  test('PDF upload rejects a file with a forged PDF type', async ({ page }) => {
    await page.getByRole('button', { name: /PDF Document/ }).click();

    // The browser reports application/pdf, but the bytes are plain text.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'forged.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('This is a plain text file pretending to be a PDF.'),
    });
    await waitForProviderReady(page);
    await page.getByRole('button', { name: 'Generate Assessment from PDF' }).click();

    await expect(page.getByText(/'forged\.pdf' failed binary signature verification/)).toBeVisible();
  });

  test('a genuine PDF becomes a playable quiz', async ({ page }) => {
    await page.getByRole('button', { name: /PDF Document/ }).click();

    await page.locator('input[type="file"]').setInputFiles({
      name: 'architecture-notes.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    await waitForProviderReady(page);
    await page.getByRole('button', { name: 'Generate Assessment from PDF' }).click();

    // The upload is processed as a background job; the modal polls it and
    // redirects to the new attempt when it completes.
    await expect(page.getByText('Processing PDF Document...')).toBeVisible();
    await expect(page).toHaveURL(/\/quiz\/[^/]+$/, { timeout: 30_000 });
    await expect(page.getByText(/^Question 1 of \d+$/)).toBeVisible();
    await expect(page.getByText('architecture-notes').first()).toBeVisible();
  });
});
