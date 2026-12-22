import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { createCardActivityDatabase, expect, mockDrive, SAMPLE_BANK, SAMPLE_CARD, SAMPLE_OTHER_CARD, seedFakeSession, test } from './fixtures';

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const KNOWN_PAYMENT = 'Axis Credit Card Payment **1234';
const CORRECTED_PAYMENT = 'Axis Credit Card Payment **5678';
const MANUAL_PAYMENT = 'Payment to a saved payee';
const UTILITY_BILL = 'Utility bill';

function paymentStatement() {
  const header = ['Date', 'Time', 'Transaction Details', 'Other Transaction Details (UPI ID or A/c No)', 'Your Account', 'Amount', 'UPI Ref No.'];
  const rows = [
    `Paid to ${KNOWN_PAYMENT}`,
    `Paid to ${CORRECTED_PAYMENT}`,
    `Paid to ${MANUAL_PAYMENT}`,
    `Bill Payment of ${UTILITY_BILL}`,
  ].map((text, index) => ['24/11/2026', `10:0${index}:00`, text, '', SAMPLE_BANK, '-3,300.00', String(700000000000 + index)]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Passbook Payment History');
  return { name: 'payments.xlsx', mimeType: MIME, buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer };
}

function transaction(page: Page, name: string) {
  return page.locator('.tbl tbody tr.t-row').getByText(name, { exact: true });
}

async function selectAccount(page: Page, current: string, next: string) {
  await page.getByRole('button', { name: current, exact: true }).click();
  await page.getByRole('option', { name: next, exact: true }).click();
}

async function exportActivity(page: Page, count: number) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export to Excel' });
  await expect(dialog.getByRole('combobox', { name: 'Include' })).toHaveValue('filters');
  await expect(dialog.getByRole('option', { name: `Current filters · ${count}`, exact: true })).toBeAttached();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const book = XLSX.read(await readFile(await (await download).path()), { type: 'buffer' });
  return book.SheetNames.filter((name) => name !== 'Summary')
    .flatMap((name) => XLSX.utils.sheet_to_json<{ Details?: string; Type?: string }>(book.Sheets[name]))
    .filter((row) => row.Details)
    .map((row) => [row.Details, row.Type]);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedFakeSession(page);
});

test('card views and Excel use the same rows, labels and direction', async ({ page }) => {
  await mockDrive(page, await createCardActivityDatabase());
  await page.goto('/transactions');

  const spent = page.locator('.sumstrip .stat-col').filter({ hasText: 'Spent' }).filter({ hasNotText: 'Net spent' });
  const received = page.locator('.sumstrip .stat-col').filter({ hasText: 'Received' });
  await expect(received).toContainText('₹900.00');
  await expect(spent).toContainText('₹3,300.00');
  await expect(page.locator('.sumstrip .stat-col').filter({ hasText: 'Net spent' })).toContainText('₹2,800.00');
  await expect(page.locator('.tbl .t-group').filter({ hasText: 'November 2026' })).toContainText('Spent ₹2,600.00');
  await expect(transaction(page, 'Unknown card payment')).toBeVisible();
  await selectAccount(page, 'Account', SAMPLE_CARD);
  await expect(page.getByRole('button', { name: 'All related activity' })).toHaveAttribute('aria-pressed', 'true');
  await expect(spent).toContainText('₹2,700.00');
  await expect(received).toContainText('₹500.00');
  await expect(transaction(page, 'Unknown card payment')).toHaveCount(0);
  await expect(transaction(page, 'Other card purchase')).toHaveCount(0);
  await expect(transaction(page, 'October purchase')).toBeVisible();

  await transaction(page, 'Card reward').click();
  const panel = page.locator('.w-panel.is-open');
  await expect(panel.getByRole('radio', { name: /^Received/ })).toBeChecked();
  await expect(panel.getByText('ORIGINAL CARD REWARD ADJUSTMENT')).toBeVisible();
  await panel.getByRole('radio', { name: /^Cashback/ }).check();
  await panel.getByRole('button', { name: 'Save label' }).click();
  await page.keyboard.press('Escape');
  await expect(received).toContainText('₹500.00');

  const statementRows = [
    ['October purchase', 'Spent'],
    ['Payment received', 'Self-transfer'],
    ['November purchase', 'Spent'],
    ['Card reward', 'Cashback'],
  ];
  expect(await exportActivity(page, 6)).toEqual([
    statementRows[0], ['Legacy payment', 'Self-transfer'], ['Known card payment', 'Self-transfer'], ...statementRows.slice(1),
  ]);
  await page.getByRole('button', { name: 'Card statement only' }).click();
  await expect(transaction(page, 'Known card payment')).toHaveCount(0);
  expect(await exportActivity(page, 4)).toEqual(statementRows);

  await page.getByRole('button', { name: 'Money in & out' }).click();
  await page.getByRole('option', { name: 'Self-transfers' }).click();
  await expect(transaction(page, 'Payment received')).toBeVisible();
  await expect(transaction(page, 'Card reward')).toHaveCount(0);
  expect(await exportActivity(page, 1)).toEqual([['Payment received', 'Self-transfer']]);
  await transaction(page, 'Payment received').click();
  await expect(panel.getByRole('radio', { name: /^Received/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Self-transfer', exact: true })).toBeDisabled();
});

test('import preview lets users keep, undo, or add a card payment without matching amounts', async ({ page }) => {
  await mockDrive(page, await createCardActivityDatabase());
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(paymentStatement());
  const panel = page.locator('.w-panel.is-open');
  const checkbox = panel.getByRole('checkbox', { name: 'Mark as self-transfer' });

  await transaction(page, KNOWN_PAYMENT).click();
  await expect(checkbox).toBeChecked();
  await expect(panel.getByText(/Axis Credit Card ••1234/)).toBeVisible();
  await page.keyboard.press('Escape');
  await transaction(page, CORRECTED_PAYMENT).click();
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await page.keyboard.press('Escape');
  await transaction(page, MANUAL_PAYMENT).click();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(panel.getByText('Unknown card')).toBeVisible();
  await page.keyboard.press('Escape');
  await transaction(page, UTILITY_BILL).click();
  await expect(checkbox).not.toBeChecked();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Save 4 transactions' }).click();
  await expect(page.getByText(/Saved 4 transactions/)).toBeVisible();
  await expect(transaction(page, KNOWN_PAYMENT).locator('..')).toContainText('Self-transfer');
  await expect(transaction(page, CORRECTED_PAYMENT).locator('..')).not.toContainText('Self-transfer');
  await expect(transaction(page, MANUAL_PAYMENT).locator('..')).toContainText('Self-transfer');
  await expect(transaction(page, UTILITY_BILL).locator('..')).not.toContainText('Self-transfer');

  await transaction(page, MANUAL_PAYMENT).click();
  await panel.getByRole('combobox', { name: 'Destination card' }).selectOption({ label: SAMPLE_OTHER_CARD });
  await expect(panel.locator('.dl__v').getByText(SAMPLE_OTHER_CARD, { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Link statement|Unlink card bill/ })).toHaveCount(0);
});

test('card credit, destination and import preview controls respect view only', async ({ page }) => {
  await mockDrive(page, await createCardActivityDatabase(), { lockHeldByPhone: true });
  await page.goto('/transactions');
  await page.getByRole('alertdialog', { name: /In use on your phone/ }).getByRole('button', { name: 'View only' }).click();
  const panel = page.locator('.w-panel.is-open');
  await transaction(page, 'Card reward').click();
  await expect(panel.getByRole('radio', { name: /^Cashback/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await transaction(page, 'Known card payment').click();
  await expect(panel.getByRole('combobox', { name: 'Destination card' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.locator('.w-side').getByRole('link', { name: 'Import', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(paymentStatement());
  await transaction(page, KNOWN_PAYMENT).click();
  await expect(panel.getByRole('checkbox', { name: 'Mark as self-transfer' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save 4 transactions' })).toBeDisabled();
});
