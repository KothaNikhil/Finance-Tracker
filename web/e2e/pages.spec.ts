import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { createSampleDatabase, expect, mockDrive, queryScalar, seedFakeSession, test } from './fixtures';

const SAVE_TIMEOUT_MS = 15_000;
/** Several save steps (IMPORT_STEP_ROWS each), so the progress bar shows. */
const LARGE_IMPORT_ROWS = 1_200;
const SLOW_IMPORT_ROWS = 2_000;
const SLOW_CPU_RATE = 6;
const SLOW_IMPORT_TIMEOUT_MS = 120_000;
/** The test statements' UPI references all start with 9100. */
const IMPORTED_ROWS_SQL = "SELECT COUNT(*) FROM transactions WHERE source_ref LIKE '9100%'";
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
  expect(await queryScalar(uploaded, IMPORTED_ROWS_SQL)).toBe(LARGE_IMPORT_ROWS);
});

test('a PhonePe CSV imports next to a Paytm file and skips the payment both contain', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  const csv = [
    'Transaction Statement for 9000000000', 'Duration,"01 Dec, 2026 - 31 Dec, 2026"', '',
    'Date,Time,Transaction Details,Transaction ID,UTR,Transaction Type,Credit/debit instrument,Amount',
    // The same UTR as the first Paytm row.
    '"Dec 01, 2026","10:00 am","Paid to Zomato","T2612010000000000000001","910000000000","DEBIT","Paid by XXXXXX1234","100"',
    '"Dec 02, 2026","09:05 pm","Paid to Corner Store","T2612020000000000000002","910000009999","DEBIT","Paid by XXXXXX1234","250"',
    '', 'This is an automatically generated statement.',
  ].join('\n');
  await page.goto('/import');
  await expect(page.getByText('PhonePe UPI')).toBeVisible();
  await page.locator('input[type=file]').setInputFiles([
    { name: 'paytm.xlsx', mimeType: XLSX_MIME, buffer: paytmStatement(1) },
    { name: 'phonepe.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
  ]);
  await page.getByRole('button', { name: 'Save 2 transactions' }).click();
  await expect(page.getByText('Saved 2 transactions')).toBeVisible({ timeout: SAVE_TIMEOUT_MS });

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const uploaded = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(uploaded, `${IMPORTED_ROWS_SQL} AND source = 'phonepe' AND iso_date = '2026-12-02' AND time = '21:05:00' AND paise = 25000 AND account_name = 'Account ••1234'`)).toBe(1);
});

test('autosave never uploads part of an import that is still saving', async ({ page }) => {
  test.setTimeout(SLOW_IMPORT_TIMEOUT_MS);
  // Without scheduler.yield the steps resume on timers, so the autosave timer can fire between them.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'scheduler', { value: undefined, configurable: true });
  });
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles({ name: 'paytm-slow.xlsx', mimeType: XLSX_MIME, buffer: paytmStatement(SLOW_IMPORT_ROWS) });
  const save = page.getByRole('button', { name: `Save ${SLOW_IMPORT_ROWS} transactions` });
  await expect(save).toBeEnabled({ timeout: SLOW_IMPORT_TIMEOUT_MS });

  // A pending change starts the autosave timer; the slowed CPU makes the import outlast it.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOW_CPU_RATE });
  await page.evaluate(() => window.dispatchEvent(new Event('finance-db-change')));
  await save.click();
  await expect(page.getByText(`Saved ${SLOW_IMPORT_ROWS} transactions`)).toBeVisible({ timeout: SLOW_IMPORT_TIMEOUT_MS });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  await expect.poll(async () => {
    const last = drive.liveUploads[drive.liveUploads.length - 1];
    return last ? queryScalar(last, IMPORTED_ROWS_SQL) : null;
  }, { timeout: SAVE_TIMEOUT_MS }).toBe(SLOW_IMPORT_ROWS);
  for (const upload of drive.liveUploads) {
    expect([0, SLOW_IMPORT_ROWS]).toContain(await queryScalar(upload, IMPORTED_ROWS_SQL));
  }
});

test('Settings adds a category and saves it to Drive', async ({ page }) => {
  const drive = await mockDrive(page, await createSampleDatabase());
  await page.goto('/settings?section=categories');

  await page.getByRole('button', { name: 'New category' }).click();
  await page.getByRole('textbox', { name: 'New category name' }).fill('Hobbies');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('section[aria-label="Categories"] .lrow', { hasText: 'Hobbies' })).toBeVisible();

  await expect.poll(() => drive.liveUploads.length, { timeout: SAVE_TIMEOUT_MS }).toBeGreaterThan(0);
  const saved = drive.liveUploads[drive.liveUploads.length - 1];
  expect(await queryScalar(saved, 'SELECT COUNT(*) FROM categories WHERE name = ?', ['Hobbies'])).toBe(1);
});
