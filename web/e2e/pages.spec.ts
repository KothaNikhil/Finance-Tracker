import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { createSampleDatabase, expect, mockDrive, queryScalar, seedFakeSession, test } from './fixtures';

const SAVE_TIMEOUT_MS = 15_000;
/** Several save steps (IMPORT_STEP_ROWS each), so the progress bar shows. */
const LARGE_IMPORT_ROWS = 1_200;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const IMPORT_PAYEES = ['Zomato', 'Swiggy', 'BigBasket', 'Uber India', 'Tata Power'];

function paytmStatement(rows: number): Buffer {
  const header = ['Date', 'Time', 'Transaction Details', 'Other Transaction Details (UPI ID or A/c No)', 'Your Account', 'Amount', 'UPI Ref No.', 'Order ID', 'Remarks', 'Tags', 'Comment'];
  const data = Array.from({ length: rows }, (_, index) => {
    const day = String((index % 28) + 1).padStart(2, '0');
    const payee = IMPORT_PAYEES[index % IMPORT_PAYEES.length];
    return [`${day}/12/2026`, `10:${String(index % 60).padStart(2, '0')}:00`, `Paid to ${payee}`, `${payee.toLowerCase().replace(/ /g, '')}@paytm`, 'HDFC Bank - 09', `-${100 + index}.00`, String(910000000000 + index), '', '', '', ''];
  });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...data]), 'Passbook Payment History');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
/** The sample data runs Jan–Nov 2026, so Home opens on a year that has rows. */
const SAMPLE_TODAY = new Date('2026-11-23T10:00:00+05:30');

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedFakeSession(page);
});

test('Home shows the year totals and drills into a month', async ({ page }) => {
  await page.clock.setFixedTime(SAMPLE_TODAY);
  await mockDrive(page, await createSampleDatabase());
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Year' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.t-title')).toHaveText('2026');
  const netSpent = page.locator('.kpi-card--hero');
  await expect(netSpent).toContainText('NET SPENT');
  await expect(netSpent.locator('.kpi__value')).not.toHaveText('₹0.00');
  await expect(netSpent).toContainText(/\d+ counted transactions/);

  const october = page.getByRole('button', { name: /^Oct 2026/ });
  await october.click();
  await expect(october).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.t-title')).toHaveText('October 2026');
});

test('Activity exports the filtered rows to an Excel workbook', async ({ page }) => {
  await mockDrive(page, await createSampleDatabase());
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Export', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Export to Excel' });
  await dialog.getByRole('textbox', { name: 'File name' }).fill('Playwright_Export');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const file = await download;

  expect(file.suggestedFilename()).toBe('Playwright_Export.xlsx');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Exported Playwright_Export.xlsx.')).toBeVisible();
  const book = XLSX.read(await readFile(await file.path()), { type: 'buffer' });
  expect(book.SheetNames.length).toBeGreaterThan(0);
  const cells = book.SheetNames.flatMap((name) => XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1 })).flat();
  expect(cells).toContain('Zomato');
});

test('a large import saves in steps with a progress bar, then reaches Drive', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles({ name: 'paytm-big.xlsx', mimeType: XLSX_MIME, buffer: paytmStatement(LARGE_IMPORT_ROWS) });
  const save = page.getByRole('button', { name: `Save ${LARGE_IMPORT_ROWS} transactions` });
  await expect(save).toBeEnabled({ timeout: SAVE_TIMEOUT_MS });

  await page.evaluate(() => {
    const seen = window as unknown as { progressShown: boolean };
    seen.progressShown = false;
    new MutationObserver(() => {
      if (document.querySelector('[role="progressbar"][aria-label="Saving transactions"]')) seen.progressShown = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await save.click();
  await expect(page.getByText(`Saved ${LARGE_IMPORT_ROWS} transactions`)).toBeVisible({ timeout: SAVE_TIMEOUT_MS });
  expect(await page.evaluate(() => (window as unknown as { progressShown: boolean }).progressShown)).toBe(true);
  await expect(page.getByRole('progressbar', { name: 'Saving transactions' })).toHaveCount(0);

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const uploaded = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(uploaded, "SELECT COUNT(*) FROM transactions WHERE source_ref LIKE '9100%'")).toBe(LARGE_IMPORT_ROWS);
});

test('Settings adds a category and saves it to Drive', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/settings?section=categories');

  await page.getByRole('button', { name: 'New category' }).click();
  await page.getByRole('textbox', { name: 'New category name' }).fill('Pets');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('section[aria-label="Categories"] .lrow', { hasText: 'Pets' })).toBeVisible();

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const saved = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(saved, 'SELECT COUNT(*) FROM categories WHERE name = ?', ['Pets'])).toBe(1);
});
