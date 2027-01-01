import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { createSampleDatabase, expect, mockDrive, seedFakeSession, test } from './fixtures';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
/** Colour contrast is a separate design decision and is not checked here. */
const SKIPPED_RULES = ['color-contrast'];
const TAB_PRESSES = 12;
const PAGES = [
  { path: '/', heading: 'Home' },
  { path: '/transactions', heading: 'Activity' },
  { path: '/import', heading: 'Import' },
  { path: '/lending', heading: 'Lending' },
  { path: '/settings', heading: 'Settings' },
  { path: '/settings?section=ai', heading: 'Settings' },
];

async function expectNoViolations(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).disableRules(SKIPPED_RULES).analyze();
  const summary = violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  expect(summary, `${label} accessibility violations`).toEqual([]);
}

/** Tab and Shift+Tab never leave `container`. */
async function expectFocusTrapped(page: Page, container: Locator) {
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let press = 0; press < TAB_PRESSES; press += 1) {
      await page.keyboard.press(key);
      expect(await container.evaluate((element) => element.contains(document.activeElement)), `${key} #${press + 1} stays inside`).toBe(true);
    }
  }
}

async function signedIn(page: Page, options: Parameters<typeof mockDrive>[2] = {}) {
  await seedFakeSession(page);
  await mockDrive(page, await createSampleDatabase(), options);
}

test('the sign-in page has no accessibility violations', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectNoViolations(page, 'sign-in');
});

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
  test(`every page has no accessibility violations on ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signedIn(page);
    for (const { path, heading } of PAGES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      await expect(page.locator('main.w-main')).toBeVisible();
      await expectNoViolations(page, `${path} on ${name}`);
    }
  });
}

test('dialogs keep keyboard focus inside and return it on close', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signedIn(page);
  await page.goto('/transactions');

  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  await exportButton.click();
  const exportDialog = page.getByRole('dialog', { name: 'Export to Excel' });
  await expect(exportDialog.getByRole('textbox', { name: 'File name' })).toBeFocused();
  await expectNoViolations(page, 'export dialog');
  await expectFocusTrapped(page, exportDialog);
  await page.keyboard.press('Escape');
  await expect(exportDialog).toHaveCount(0);
  await expect(exportButton).toBeFocused();

  const shortcutsButton = page.getByRole('button', { name: /Shortcuts/ });
  await shortcutsButton.click();
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(shortcuts.getByRole('button', { name: 'Done' })).toBeFocused();
  await expectFocusTrapped(page, shortcuts);
  await page.keyboard.press('Escape');
  await expect(shortcuts).toHaveCount(0);
  await expect(shortcutsButton).toBeFocused();

  await page.goto('/settings?section=danger');
  await page.getByRole('textbox', { name: 'Type DELETE to confirm' }).fill('DELETE');
  const deleteButton = page.getByRole('button', { name: 'Delete all data' });
  await deleteButton.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete all data?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectFocusTrapped(page, confirm);
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(deleteButton).toBeFocused();
});

test('the suggest categories dialog keeps keyboard focus inside', async ({ page }) => {
  for (const viewport of [DESKTOP, PHONE]) {
    await page.setViewportSize(viewport);
    await signedIn(page);
    await page.goto('/transactions');
    const opener = page.getByRole('button', { name: 'Suggest categories' });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Suggest categories' });
    await expectNoViolations(page, 'suggest categories dialog');
    await expectFocusTrapped(page, dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
});

test('the take over dialog keeps keyboard focus inside', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signedIn(page, { lockHeldByPhone: true });
  await page.goto('/');
  const inUse = page.getByRole('alertdialog', { name: /In use on your phone/ });
  await expect(inUse.getByRole('button', { name: 'Take over' })).toBeFocused();
  await expectNoViolations(page, 'take over dialog');
  await expectFocusTrapped(page, inUse);
});

test('the transaction panel on phone takes focus and gives it back', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signedIn(page);
  await page.goto('/transactions');

  const row = page.locator('.mlist .mrow', { hasText: 'Zomato' }).first();
  await row.click();
  const panel = page.getByRole('dialog', { name: 'Transaction detail' });
  await expect(panel).toBeFocused();
  await expectNoViolations(page, 'phone transaction panel');
  await expectFocusTrapped(page, panel);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(row).toBeFocused();
});
