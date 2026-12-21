import { expect, test, type Page } from '@playwright/test';
import { createSampleDatabase, mockDrive, queryScalar, seedFakeSession } from './fixtures';

const SAVE_TIMEOUT_MS = 15_000;
const EDITED_NOTE = 'Team dinner, paid by Ravi';

async function editZomatoNote(page: Page) {
  await page.locator('.tbl tbody tr.t-row', { hasText: 'Zomato' }).first().click();
  const panel = page.locator('.w-panel.is-open');
  await panel.getByRole('button', { name: /Edit note/ }).click();
  const note = panel.getByRole('textbox', { name: 'Note', exact: true });
  await note.fill(EDITED_NOTE);
  await note.press('Tab');
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedFakeSession(page);
});

test('an edit autosaves the live file to Drive', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/transactions');
  await editZomatoNote(page);

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const saved = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(saved, 'SELECT COUNT(*) FROM transactions WHERE note = ?', [EDITED_NOTE])).toBe(1);
  await expect(page.getByRole('button', { name: /Saved to Drive/ })).toBeVisible();
  expect(drive.lock()?.platform).toBe('web');
});

test('a tab that finds the phone editing can stay view only, then take over', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase(), { lockHeldByPhone: true });
  await page.goto('/transactions');

  const inUse = page.getByRole('alertdialog', { name: /In use on your phone/ });
  await expect(inUse).toBeVisible();
  await inUse.getByRole('button', { name: 'View only' }).click();
  await expect(inUse).toHaveCount(0);
  await expect(page.locator('.w-shell-banner').getByText('View only', { exact: true })).toBeVisible();
  await page.locator('.tbl tbody tr.t-row', { hasText: 'Rahul Verma' }).first().click();
  await expect(page.getByRole('button', { name: 'Money lent' })).toBeDisabled();
  expect(drive.lock()?.platform).toBe('phone');

  await page.locator('.w-shell-banner').getByRole('button', { name: 'Take over' }).click();
  await inUse.getByRole('button', { name: 'Take over' }).click();
  await expect(inUse).toHaveCount(0);
  await expect.poll(() => drive.lock()?.platform).toBe('web');
  await expect(page.getByRole('button', { name: 'Money lent' })).toBeEnabled();
});

test('a newer Drive version during unsaved edits asks which version to keep', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/transactions');
  await editZomatoNote(page);
  drive.saveFromAnotherDevice();

  const conflict = page.getByRole('alertdialog', { name: 'Drive has a newer version' });
  await expect(conflict).toBeVisible({ timeout: SAVE_TIMEOUT_MS });
  expect(drive.liveUploads).toHaveLength(0);
  await conflict.getByRole('button', { name: 'Keep this tab’s version' }).click();

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const saved = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(saved, 'SELECT COUNT(*) FROM transactions WHERE note = ?', [EDITED_NOTE])).toBe(1);
  expect(drive.snapshotNames.length).toBeGreaterThan(0);
});

test('signing out releases the edit lock and returns to sign in', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/settings?section=account');
  await expect.poll(() => drive.lock()?.platform).toBe('web');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(drive.lock()).toBeNull();
});
