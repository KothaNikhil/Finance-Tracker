import type { Page } from '@playwright/test';
import { createUnsortedDatabase, expect, mockAi, mockDrive, queryScalar, seedFakeSession, test } from './fixtures';

const SAVE_TIMEOUT_MS = 15_000;
/** The app waits between requests to stay inside the free limits. */
const NEXT_BATCH_TIMEOUT_MS = 15_000;
const BATCH_SIZE = 30;
const GROQ_KEY = 'gsk_playwright_groq_1234';
const GEMINI_KEY = 'AIza_playwright_gemini_5678';
const GEMINI_WARNING = "Google may use this data to improve its products, and people at Google may read it. Don't use this for private data.";
const PROVIDERS = [
  { name: 'Groq', label: 'Groq (free)', host: 'groq', key: GROQ_KEY },
  { name: 'Gemini', label: 'Gemini (free)', host: 'gemini', key: GEMINI_KEY },
] as const;

test.beforeEach(async ({ page }) => {
  await seedFakeSession(page);
});

async function setUp(page: Page, provider: (typeof PROVIDERS)[number]) {
  await page.goto('/settings?section=ai');
  await page.getByRole('radio', { name: provider.label }).click();
  await page.getByLabel(`${provider.name} key`, { exact: true }).fill(provider.key);
  await page.getByRole('button', { name: `Save ${provider.name} key` }).click();
  await expect(page.getByText(`${provider.name} key saved.`)).toBeVisible();
}

async function openDialog(page: Page) {
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Suggest categories' }).click();
  return page.getByRole('dialog', { name: 'Suggest categories' });
}

for (const provider of PROVIDERS) {
  test(`${provider.name}: shows the exact text, sends only that, and saves guesses to review`, async ({ page }) => {
    const drive = await mockDrive(page, await createUnsortedDatabase());
    const ai = await mockAi(page);
    await setUp(page, provider);
    const dialog = await openDialog(page);

    await expect(dialog).toContainText(`This will be sent to ${provider.name}`);
    const lines = dialog.getByRole('group', { name: 'Text to send' }).getByRole('checkbox');
    await expect(lines).toHaveCount(3);
    await expect(dialog).toContainText('evening chai');
    await expect(dialog).not.toContainText(/9876543210|okaxis|Rahul|Asha/);
    await expect(dialog).toContainText('1 transaction left out');
    if (provider.host === 'gemini') await dialog.getByRole('checkbox', { name: 'I understand' }).click();
    await lines.filter({ hasText: 'court booking' }).click();
    await dialog.getByRole('button', { name: `Send to ${provider.name}` }).click();

    await expect(dialog).toContainText('2 transactions got a suggestion');
    expect(ai.requests.map((request) => request.host)).toEqual([provider.host]);
    expect(ai.requests[0].authorization).toBe(`Bearer ${provider.key}`);
    expect([...ai.requests[0].rows].sort((a, b) => a.type.localeCompare(b.type))).toEqual([
      { id: expect.any(Number), type: 'money in', payee: 'Office payroll' },
      { id: expect.any(Number), type: 'money out', note: 'evening chai', payee: 'Corner stall' },
    ]);
    expect(ai.requests[0].body).not.toMatch(/456\.78|45678|2026-11-20|HDFC/);

    await dialog.getByRole('button', { name: 'Review suggestions' }).click();
    await expect(page).toHaveURL(/review=1/);
    await expect(page.getByRole('row', { name: /Office payroll/ })).toContainText('Check: Food & Dining · Tea');

    await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
    const saved = drive.liveUploads[drive.liveUploads.length - 1];
    expect(await queryScalar(saved, 'SELECT COUNT(*) FROM transactions WHERE category_id IS NOT NULL AND needs_review = 1')).toBe(2);
    expect(Buffer.from(saved).includes(provider.key)).toBe(false);
  });

  test(`${provider.name}: a daily limit keeps finished batches and never calls the other provider`, async ({ page }) => {
    await mockDrive(page, await createUnsortedDatabase(BATCH_SIZE));
    const ai = await mockAi(page, { dailyLimitAfter: 1 });
    // The other provider is ready to use, so a silent switch would work if the app ever tried one.
    for (const other of PROVIDERS.filter((item) => item !== provider)) await setUp(page, other);
    await setUp(page, provider);
    const dialog = await openDialog(page);
    if (provider.host === 'gemini') await dialog.getByRole('checkbox', { name: 'I understand' }).click();
    await dialog.getByRole('button', { name: `Send to ${provider.name}` }).click();

    await expect(dialog.getByRole('alert')).toContainText(
      `${provider.name} daily limit reached. Try again later or switch provider in settings.`, { timeout: NEXT_BATCH_TIMEOUT_MS },
    );
    await expect(dialog).toContainText(`${BATCH_SIZE} transactions got a suggestion`);
    await expect(dialog).toContainText('3 transactions not reached');
    expect(ai.requests.map((request) => request.host)).toEqual([provider.host, provider.host]);

    await dialog.getByRole('link', { name: 'Open settings' }).click();
    await expect(page.getByRole('radio', { name: provider.label })).toBeChecked();
  });
}

test('Gemini cannot run until the box is ticked, and asks again after a provider change', async ({ page }) => {
  await mockDrive(page, await createUnsortedDatabase());
  const ai = await mockAi(page);
  const gemini = PROVIDERS[1];
  await setUp(page, gemini);
  await expect(page.getByText(GEMINI_WARNING)).toBeVisible();

  let dialog = await openDialog(page);
  await expect(dialog).toContainText(GEMINI_WARNING);
  const send = () => dialog.getByRole('button', { name: 'Send to Gemini' });
  await expect(send()).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'I understand' }).click();
  await expect(send()).toBeEnabled();

  dialog = await openDialog(page);
  await expect(dialog.getByRole('checkbox', { name: 'I understand' })).toBeChecked();

  await page.goto('/settings?section=ai');
  await page.getByRole('radio', { name: 'Groq (free)' }).click();
  await page.getByRole('radio', { name: gemini.label }).click();
  dialog = await openDialog(page);
  await expect(dialog.getByRole('checkbox', { name: 'I understand' })).not.toBeChecked();
  await expect(send()).toBeDisabled();
  expect(ai.requests).toHaveLength(0);
});

test('stopping keeps finished suggestions', async ({ page }) => {
  await mockDrive(page, await createUnsortedDatabase(BATCH_SIZE));
  const ai = await mockAi(page);
  await setUp(page, PROVIDERS[0]);
  const dialog = await openDialog(page);
  await dialog.getByRole('button', { name: 'Send to Groq' }).click();
  await expect(dialog.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(BATCH_SIZE));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Stop' }).click();
  await expect(dialog).toContainText('Stopped.');
  await expect(dialog).toContainText(`${BATCH_SIZE} transactions got a suggestion`);
  expect(ai.requests).toHaveLength(1);
});

test('Groq is the default, needs a key, and explains Zero Data Retention', async ({ page }) => {
  await mockDrive(page, await createUnsortedDatabase());
  const dialog = await openDialog(page);
  await expect(dialog).toContainText('Add your Groq key in settings first.');
  await expect(dialog.getByRole('button', { name: 'Send to Groq' })).toBeDisabled();
  await dialog.getByRole('link', { name: 'Open settings' }).click();
  await expect(page.getByRole('radio', { name: 'Groq (free)' })).toBeChecked();
  await expect(page.getByRole('link', { name: /Data Controls settings/ })).toHaveAttribute('href', 'https://console.groq.com/settings/data-controls');
});

test('each key can be deleted, and signing out deletes the rest', async ({ page }) => {
  await mockDrive(page, await createUnsortedDatabase());
  for (const provider of PROVIDERS) await setUp(page, provider);
  await expect(page.locator('main')).not.toContainText(GROQ_KEY);
  const storedKeys = () => page.evaluate(() => Object.values({ ...localStorage }).filter((value) => value.includes('playwright_g')));
  expect(await storedKeys()).toHaveLength(2);

  await page.getByRole('button', { name: 'Delete Groq key' }).click();
  await expect(page.getByText('Groq key deleted.')).toBeVisible();
  expect(await storedKeys()).toEqual([GEMINI_KEY]);

  await page.goto('/settings?section=account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(await storedKeys()).toEqual([]);
});

test('view only turns the button off', async ({ page }) => {
  await mockDrive(page, await createUnsortedDatabase(), { lockHeldByPhone: true });
  await page.goto('/transactions');
  await page.getByRole('alertdialog', { name: /In use on your phone/ }).getByRole('button', { name: 'View only' }).click();
  await expect(page.getByRole('button', { name: 'Suggest categories' })).toBeDisabled();
});
