import { test as base, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import { migrateSchema } from '@finance-tracker/core/db/migrations';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import * as schema from '@finance-tracker/core/db/schema';
import { LOCK_FILE_NAME, lockJson, parseLockJson, type EditLock } from '@finance-tracker/core/sync/lock';
import { FOLDER_NAME, LIVE_FILE_NAME } from '../src/drive';

const GOOGLE_FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const ICON_FONT_CSS = /^https:\/\/fonts\.googleapis\.com\/css2\?family=Material\+Symbols\+Outlined/;
const LOCAL_ICON_FONT_URL = 'https://fonts.gstatic.com/playwright/material-symbols-outlined.woff2';
const LOCAL_ICON_FONT_FILE = resolve(process.cwd(), '..', 'node_modules', 'material-symbols', 'material-symbols-outlined.woff2');
const LOCAL_ICON_FONT_CSS = `@font-face {
  font-family: 'Material Symbols Outlined';
  font-style: normal;
  font-weight: 100 700;
  font-display: block;
  src: url(${LOCAL_ICON_FONT_URL}) format('woff2');
}`;
let localIconFont: Promise<Buffer> | null = null;

/** Material Symbols from the `material-symbols` package instead of Google; other web fonts are blocked. */
async function serveFontsLocally(page: Page) {
  await page.route(GOOGLE_FONTS, async (route) => {
    const url = route.request().url();
    if (ICON_FONT_CSS.test(url)) return route.fulfill({ body: LOCAL_ICON_FONT_CSS, contentType: 'text/css' });
    if (url === LOCAL_ICON_FONT_URL) {
      localIconFont ??= readFile(LOCAL_ICON_FONT_FILE);
      return route.fulfill({ body: await localIconFont, contentType: 'font/woff2' });
    }
    return route.abort();
  });
}

/**
 * Playwright `test` for this suite. Fonts come from local files, so no test needs the network and
 * icons still draw as glyphs; a test that checks Google's own font response sets
 * `test.use({ googleFonts: true })`.
 */
export const test = base.extend<{ googleFonts: boolean }>({
  googleFonts: [false, { option: true }],
  page: async ({ page, googleFonts }, use) => {
    if (!googleFonts) await serveFontsLocally(page);
    await use(page);
  },
});
export { expect } from '@playwright/test';

function loadSqlJs() {
  return initSqlJs({
    locateFile: (file) => resolve(process.cwd(), '..', 'node_modules', 'sql.js', 'dist', file),
    useOldExtensionFunctions: false,
  });
}

/** Runs one scalar query against database bytes, e.g. a live file the app uploaded to the fake Drive. */
export async function queryScalar(bytes: Uint8Array, sql: string, params: (string | number | null)[] = []): Promise<number | null> {
  const raw = new (await loadSqlJs()).Database(bytes);
  try {
    return scalar(raw, sql, params);
  } finally {
    raw.close();
  }
}

async function createEmptyDatabase(): Promise<Database> {
  const SQL = await loadSqlJs();
  const raw = new SQL.Database();
  migrateSchema({
    execute: (sql) => raw.run(sql),
    all: <T>(sql: string) => {
      const [result] = raw.exec(sql);
      if (!result) return [];
      return result.values.map((values) => Object.fromEntries(
        result.columns.map((column, index) => [column, values[index]]),
      )) as T[];
    },
  });
  seedDatabase(drizzle(raw, { schema }));
  return raw;
}

function finish(raw: Database): Uint8Array {
  const bytes = raw.export();
  raw.close();
  return bytes;
}

export async function createDatabaseWithTransactions(count: number): Promise<Uint8Array> {
  const raw = await createEmptyDatabase();
  const statement = raw.prepare(
    'INSERT INTO transactions (iso_date, paise, direction, kind, source, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  raw.run('BEGIN TRANSACTION');
  try {
    for (let index = 0; index < count; index += 1) {
      statement.bind(['2026-01-02', 12500 + index, 'out', 'paid', 'manual', `perf-${index}`, '2026-01-02T10:00:00.000Z']);
      statement.step();
      statement.reset();
    }
    raw.run('COMMIT');
  } catch (error) {
    raw.run('ROLLBACK');
    throw error;
  } finally {
    statement.free();
  }
  return finish(raw);
}

function scalar(raw: Database, sql: string, params: (string | number | null)[] = []): number | null {
  const statement = raw.prepare(sql);
  try {
    statement.bind(params);
    return statement.step() ? Number(statement.get()[0]) : null;
  } finally {
    statement.free();
  }
}

export const SAMPLE_CARD = 'Axis Credit Card ••1234';
export const SAMPLE_OTHER_CARD = 'Axis Credit Card ••5678';
export const SAMPLE_BANK = 'HDFC Bank - 09';

export async function createCardActivityDatabase(): Promise<Uint8Array> {
  const raw = await createEmptyDatabase();
  const createdAt = '2026-11-25T10:00:00.000Z';
  raw.run(`INSERT INTO imports (id, source_label, imported_at, card_last4, statement_month, total_due_paise)
    VALUES (1, 'November Axis statement.pdf', ?, '1234', '2026-11', 330000),
           (2, 'October Axis statement.pdf', ?, '1234', '2026-10', 100000),
           (3, 'November other Axis card.pdf', ?, '5678', '2026-11', 50000)`, [createdAt, createdAt, createdAt]);
  function insert(row: {
    name: string; paise: number; date: string; direction: 'in' | 'out' | 'self';
    card?: string; statement?: number; refund?: boolean; rawDetails?: string;
    destination?: string; legacyLink?: number; role?: string;
  }) {
    raw.run(`INSERT INTO transactions (iso_date, counterparty_name, account_name, raw_details, paise, direction, original_direction,
      source, kind, is_refund, import_id, linked_import_id, card_payment_destination, transfer_role, dedupe_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      row.date, row.name, row.card ?? SAMPLE_BANK, row.rawDetails ?? row.name, row.paise, row.direction, row.direction === 'self' ? 'out' : null,
      row.card ? 'cc' : 'bank', row.refund ? 'refund' : 'paid', Number(row.refund ?? false),
      row.statement ?? null, row.legacyLink ?? null, row.destination ?? null, row.role ?? null, row.name, createdAt,
    ]);
  }
  insert({ name: 'November purchase', date: '2026-11-12', paise: 200000, direction: 'out', card: SAMPLE_CARD, statement: 1 });
  insert({ name: 'Card reward', rawDetails: 'ORIGINAL CARD REWARD ADJUSTMENT', date: '2026-11-15', paise: 50000, direction: 'in', card: SAMPLE_CARD, statement: 1, refund: true });
  insert({ name: 'Payment received', date: '2026-11-05', paise: 330000, direction: 'in', card: SAMPLE_CARD, statement: 1, role: 'cc_payment_received' });
  insert({ name: 'October purchase', date: '2026-10-12', paise: 70000, direction: 'out', card: SAMPLE_CARD, statement: 2 });
  insert({ name: 'Other card purchase', date: '2026-11-14', paise: 50000, direction: 'out', card: SAMPLE_OTHER_CARD, statement: 3 });
  insert({ name: 'Known card payment', date: '2026-11-04', paise: 330000, direction: 'self', destination: 'axis:1234' });
  insert({ name: 'Unknown card payment', date: '2026-11-03', paise: 330000, direction: 'self' });
  insert({ name: 'Legacy payment', date: '2026-11-02', paise: 100000, direction: 'out', legacyLink: 2, role: 'cc_payment' });
  insert({ name: 'Ordinary income', date: '2026-11-01', paise: 90000, direction: 'in' });
  insert({ name: 'Money borrowed', date: '2026-11-01', paise: 30000, direction: 'in', role: 'borrowed' });
  insert({ name: 'Loan payment with interest', date: '2026-11-01', paise: 410000, direction: 'out', role: 'repaid_by_me' });
  raw.run("INSERT INTO people (id, name) VALUES (1, 'Asha')");
  raw.run(`INSERT INTO loans (id, name, person_id, kind, created_at, updated_at)
    VALUES (1, 'Test loan', 1, 'borrowed', ?, ?)`, [createdAt, createdAt]);
  const loanPayment = scalar(raw, 'SELECT id FROM transactions WHERE dedupe_key = ?', ['Loan payment with interest']);
  raw.run(`INSERT INTO loan_allocations (txn_id, loan_id, part, paise, created_at)
    VALUES (?, 1, 'repayment', 400000, ?), (?, 1, 'interest', 10000, ?)`, [loanPayment, createdAt, loanPayment, createdAt]);
  return finish(raw);
}

/**
 * A year of realistic data shaped like the approved website mocks (ui-mocks/web/assets/web.js),
 * so app screenshots can be compared with the mock screenshots.
 */
export async function createSampleDatabase(): Promise<Uint8Array> {
  const raw = await createEmptyDatabase();
  const categoryId = (name: string) => scalar(raw, 'SELECT id FROM categories WHERE name = ?', [name]);
  const subcategoryId = (category: string, name: string) => scalar(
    raw,
    'SELECT s.id FROM subcategories s JOIN categories c ON c.id = s.category_id WHERE c.name = ? AND s.name = ?',
    [category, name],
  );
  const personId = (name: string) => {
    const existing = scalar(raw, 'SELECT id FROM people WHERE name = ?', [name]);
    if (existing) return existing;
    raw.run('INSERT INTO people (name, sort_order) VALUES (?, 99)', [name]);
    return scalar(raw, 'SELECT last_insert_rowid()');
  };
  const modeId = (name: string) => {
    const existing = scalar(raw, 'SELECT id FROM payment_modes WHERE name = ?', [name]);
    if (existing) return existing;
    raw.run('INSERT INTO payment_modes (name, sort_order) VALUES (?, 99)', [name]);
    return scalar(raw, 'SELECT last_insert_rowid()');
  };

  let key = 0;
  const insert = (row: {
    date: string; time?: string; payee: string; rupees: number; category?: string; sub?: string;
    account: string; person?: string; mode?: string; review?: boolean; refund?: boolean; self?: boolean; note?: string;
  }) => {
    const direction = row.self ? 'self' : row.rupees > 0 ? 'in' : 'out';
    const kind = row.self ? 'self' : row.refund ? 'refund' : row.rupees > 0 ? 'received' : 'paid';
    raw.run(
      `INSERT INTO transactions (iso_date, time, paise, direction, kind, category_id, subcategory_id, payment_mode_id, person_id,
        counterparty_name, account_name, raw_details, note, is_refund, source, dedupe_key, auto_categorized, needs_review, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.date, row.time ? `${row.time}:00` : null, Math.round(Math.abs(row.rupees) * 100), direction, kind,
        row.category ? categoryId(row.category) : null,
        row.category && row.sub ? subcategoryId(row.category, row.sub) : null,
        row.mode ? modeId(row.mode) : null,
        row.person ? personId(row.person) : null,
        row.payee, row.account, `UPI/${row.payee}`, row.note ?? null, row.refund ? 1 : 0, 'paytm', `sample-${key += 1}`,
        row.review ? 0 : 1, row.review ? 1 : 0, `${row.date}T${row.time ?? '10:00'}:00.000Z`,
      ],
    );
  };

  const HDFC = 'HDFC Bank - 09';
  const AXIS = 'Axis Credit Card';
  const SBI = 'SBI Savings';
  // Recurring monthly history Jan–Oct 2026.
  for (let month = 1; month <= 10; month += 1) {
    const mm = String(month).padStart(2, '0');
    const wobble = (month * 37) % 11;
    insert({ date: `2026-${mm}-01`, time: '09:30', payee: 'Tektron Pvt Ltd', rupees: 182500, category: 'Others', sub: 'Others', account: HDFC, person: 'Self', mode: 'Bank transfer' });
    insert({ date: `2026-${mm}-05`, time: '08:00', payee: 'Landlord · S. Iyer', rupees: -32000, category: 'Rent & Utilities', sub: 'Rent', account: HDFC, person: 'Family', mode: 'UPI' });
    insert({ date: `2026-${mm}-12`, time: '07:58', payee: 'Kotak Prime · Car EMI', rupees: -27000, category: 'Car', sub: 'Car EMI', account: HDFC, person: 'Self', mode: 'Auto-debit' });
    insert({ date: `2026-${mm}-15`, time: '09:00', payee: 'Zerodha', rupees: -10000, category: 'Investments & Mutual Funds', sub: 'Mutual funds', account: HDFC, person: 'Self', mode: 'Auto-debit' });
    insert({ date: `2026-${mm}-08`, time: '13:02', payee: 'BigBasket', rupees: -(1800 + wobble * 90), category: 'Groceries', sub: 'Vegetables', account: HDFC, person: 'Family', mode: 'UPI' });
    insert({ date: `2026-${mm}-18`, time: '20:14', payee: 'Zomato', rupees: -(420 + wobble * 35), category: 'Food & Dining', sub: 'Restaurant', account: HDFC, person: 'Self', mode: 'UPI' });
    insert({ date: `2026-${mm}-20`, time: '11:05', payee: 'Tata Power', rupees: -(2400 + wobble * 70), category: 'Rent & Utilities', sub: 'Electricity', account: HDFC, person: 'Family', mode: 'UPI' });
    insert({ date: `2026-${mm}-22`, time: '19:12', payee: 'Amazon Pay', rupees: -(900 + wobble * 310), category: 'Shopping', sub: 'Electronics', account: AXIS, person: 'Self', mode: 'Credit card' });
    insert({ date: `2026-${mm}-24`, time: '12:45', payee: 'Indian Oil', rupees: -2000, category: 'Car', sub: 'Fuel', account: AXIS, person: 'Self', mode: 'Credit card' });
    insert({ date: `2026-${mm}-26`, time: '15:55', payee: 'IRCTC', rupees: -(700 + wobble * 60), category: 'Travel', sub: 'Cab', account: SBI, person: 'Family', mode: 'Debit card' });
  }

  // The rows shown in the mocks (Oct 25 – Nov 22 2026).
  insert({ date: '2026-11-22', time: '20:14', payee: 'Zomato', rupees: -452, category: 'Food & Dining', sub: 'Restaurant', account: HDFC, person: 'Self', mode: 'UPI', note: 'Team dinner, split later' });
  insert({ date: '2026-11-22', time: '13:02', payee: 'BigBasket', rupees: -2318.5, category: 'Groceries', sub: 'Vegetables', account: HDFC, person: 'Family', mode: 'UPI' });
  insert({ date: '2026-11-21', time: '19:40', payee: 'Rahul Verma', rupees: -1200, account: HDFC, mode: 'UPI', review: true });
  insert({ date: '2026-11-21', time: '09:15', payee: 'Uber India', rupees: -218.4, category: 'Commute', sub: 'Auto', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-11-20', time: '18:22', payee: 'Flipkart Payments', rupees: 1299, category: 'CashBack', sub: 'Refund', account: HDFC, person: 'Self', mode: 'UPI', refund: true });
  insert({ date: '2026-11-20', time: '11:05', payee: 'Tata Power', rupees: -3140, category: 'Rent & Utilities', sub: 'Electricity', account: HDFC, person: 'Family', mode: 'UPI' });
  insert({ date: '2026-11-19', time: '21:48', payee: 'BookMyShow', rupees: -640, category: 'Entertainment', sub: 'Movie', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-11-19', time: '08:31', payee: 'MedPlus Pharmacy', rupees: -386, category: 'Medicine & Health', sub: 'Tablet', account: HDFC, person: 'Family', mode: 'UPI' });
  insert({ date: '2026-11-18', time: '16:10', payee: 'Self · HDFC → SBI', rupees: -25000, account: HDFC, mode: 'Bank transfer', self: true });
  insert({ date: '2026-11-18', time: '10:00', payee: 'Swiggy Instamart', rupees: -764, account: HDFC, mode: 'UPI', review: true });
  insert({ date: '2026-11-17', time: '19:12', payee: 'Amazon Pay', rupees: -4499, category: 'Shopping', sub: 'Electronics', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-11-16', time: '12:45', payee: 'Indian Oil', rupees: -2000, category: 'Car', sub: 'Fuel', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-11-15', time: '09:00', payee: 'Zerodha', rupees: -10000, category: 'Investments & Mutual Funds', sub: 'Mutual funds', account: HDFC, person: 'Self', mode: 'Auto-debit' });
  insert({ date: '2026-11-12', time: '07:58', payee: 'Kotak Prime · Car EMI', rupees: -27000, category: 'Car', sub: 'Car EMI', account: HDFC, person: 'Self', mode: 'Auto-debit' });
  insert({ date: '2026-11-05', time: '08:00', payee: 'Landlord · S. Iyer', rupees: -32000, category: 'Rent & Utilities', sub: 'Rent', account: HDFC, person: 'Family', mode: 'UPI' });
  insert({ date: '2026-11-01', time: '09:30', payee: 'Tektron Pvt Ltd', rupees: 182500, category: 'Others', sub: 'Others', account: HDFC, person: 'Self', mode: 'Bank transfer' });
  insert({ date: '2026-10-31', time: '20:14', payee: 'Dominos', rupees: -689, category: 'Food & Dining', sub: 'Dominos', account: HDFC, person: 'Self', mode: 'UPI' });
  insert({ date: '2026-10-30', time: '18:40', payee: 'Airtel', rupees: -599, category: 'Recharge', sub: 'Mobile', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-10-28', time: '17:05', payee: 'Axis Bank · Card bill', rupees: -18420, category: 'Credit Card Payment', sub: 'Bill payment', account: HDFC, mode: 'Bank transfer' });
  insert({ date: '2026-10-27', time: '10:11', payee: 'Cult.fit', rupees: -1999, category: 'Fitness', sub: 'Gym', account: AXIS, person: 'Self', mode: 'Credit card' });
  insert({ date: '2026-10-26', time: '21:30', payee: 'Unknown UPI · 98xxxx2210', rupees: -350, account: HDFC, mode: 'UPI', review: true });
  for (let index = 0; index < 9; index += 1) {
    insert({ date: `2026-11-${String(2 + index).padStart(2, '0')}`, time: '18:00', payee: `New payee ${index + 1}`, rupees: -(150 + index * 45), account: HDFC, mode: 'UPI', review: true });
  }

  // Lending: money lent to Arjun with a part repayment, and a loan borrowed from Meera.
  const now = '2026-11-10T22:05:00.000Z';
  const arjun = personId('Arjun Mehta');
  raw.run('INSERT INTO loans (name, person_id, kind, closed, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)', ['Bike down payment', arjun, 'lent', now, now]);
  const arjunLoan = scalar(raw, 'SELECT last_insert_rowid()');
  insert({ date: '2026-09-10', time: '22:05', payee: 'Arjun Mehta', rupees: -20000, account: HDFC, person: 'Arjun Mehta', mode: 'UPI' });
  const lentTxn = scalar(raw, 'SELECT last_insert_rowid()');
  insert({ date: '2026-11-10', time: '22:05', payee: 'Arjun Mehta', rupees: 8000, account: HDFC, person: 'Arjun Mehta', mode: 'UPI' });
  const repayTxn = scalar(raw, 'SELECT last_insert_rowid()');
  raw.run('UPDATE transactions SET loan_id = ? WHERE id IN (?, ?)', [arjunLoan, lentTxn, repayTxn]);
  raw.run('INSERT INTO loan_allocations (txn_id, loan_id, part, paise, created_at) VALUES (?, ?, ?, ?, ?)', [lentTxn, arjunLoan, 'principal', 2000000, now]);
  raw.run('INSERT INTO loan_allocations (txn_id, loan_id, part, paise, created_at) VALUES (?, ?, ?, ?, ?)', [repayTxn, arjunLoan, 'repayment', 800000, now]);

  const meera = personId('Meera Nair');
  raw.run('INSERT INTO loans (name, person_id, kind, closed, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)', ['Laptop', meera, 'borrowed', now, now]);
  const meeraLoan = scalar(raw, 'SELECT last_insert_rowid()');
  insert({ date: '2026-08-03', time: '11:00', payee: 'Meera Nair', rupees: 45000, account: HDFC, person: 'Meera Nair', mode: 'UPI' });
  const borrowedTxn = scalar(raw, 'SELECT last_insert_rowid()');
  raw.run('UPDATE transactions SET loan_id = ? WHERE id = ?', [meeraLoan, borrowedTxn]);
  raw.run('INSERT INTO loan_allocations (txn_id, loan_id, part, paise, created_at) VALUES (?, ?, ?, ?, ?)', [borrowedTxn, meeraLoan, 'principal', 4500000, now]);

  return finish(raw);
}

export async function seedFakeSession(page: Page) {
  await page.route('**/auth/v1/logout**', (route) => route.fulfill({ status: 204, body: '' }));
  await page.addInitScript(() => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const session = JSON.stringify({
      access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjk5OTk5OTk5OTl9.signature',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: 'playwright-refresh-token',
      provider_token: 'playwright-drive-token',
      user: {
        id: userId,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'priya.sharma@example.invalid',
        email_confirmed_at: new Date().toISOString(),
        confirmed_at: new Date().toISOString(),
        app_metadata: { provider: 'google', providers: ['google'] },
        user_metadata: { email: 'priya.sharma@example.invalid', full_name: 'Priya Sharma', email_verified: true, sub: userId },
        identities: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        is_anonymous: false,
      },
    });
    const originalGetItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key.startsWith('sb-') && key.endsWith('-auth-token')) return session;
      return originalGetItem.call(this, key);
    };
    window.google = {
      accounts: {
        oauth2: {
          initTokenClient: ({ callback }) => ({
            requestAccessToken: () => callback({ access_token: 'playwright-drive-token' }),
          }),
          revoke: (_token, callback) => callback(),
        },
      },
    };
  });
}

const GOOGLE_APIS = 'https://www.googleapis.com/**';
const LIVE_FILE_ID = 'playwright-live-db';
const LOCK_FILE_ID = 'playwright-edit-lock';
const FOLDER_ID = 'playwright-folder';
const FILE_CREATED_AT = '2026-01-01T00:00:00.000Z';
const LIVE_FILE_AGE_MS = 2 * 60_000;
const OTHER_DEVICE_LOCK_AGE_MS = 10 * 60_000;
const OTHER_DEVICE_REFRESH_AGE_MS = 30_000;
const OTHER_DEVICE_LOCK_LEFT_MS = 150_000;
const MULTIPART_BODY = /Content-Transfer-Encoding: binary\r\n\r\n([\s\S]*?)\r\n--/;

interface FakeDriveOptions {
  /** Start with a fresh edit lock held by the phone, so the tab opens on "Take over / View only". */
  lockHeldByPhone?: boolean;
}

/** What the fake Drive saw, for tests that check saves, snapshots and the edit lock. */
export interface FakeDrive {
  /** Every upload of the live database, oldest first. */
  readonly liveUploads: Uint8Array[];
  /** Names of snapshot files created in the Drive folder. */
  readonly snapshotNames: string[];
  /** The parsed edit lock, or null when no device holds it. */
  lock(): EditLock | null;
  /** Another device saves the live file: its revision moves on and the next upload from this tab conflicts. */
  saveFromAnotherDevice(): void;
}

function phoneLock(now: number): EditLock {
  return {
    deviceId: 'playwright-phone',
    deviceLabel: 'your phone',
    platform: 'phone',
    acquiredAt: new Date(now - OTHER_DEVICE_LOCK_AGE_MS).toISOString(),
    refreshedAt: new Date(now - OTHER_DEVICE_REFRESH_AGE_MS).toISOString(),
    expiresAt: new Date(now + OTHER_DEVICE_LOCK_LEFT_MS).toISOString(),
  };
}

/**
 * A stateful stand-in for the Drive v3 endpoints the website calls: folder, live file (download,
 * revision, upload), snapshots, and the `finance-session.json` edit lock with Drive-style versions.
 * Calling it again replaces the page's fake Drive with a fresh one.
 */
export async function mockDrive(page: Page, databaseBytes: Uint8Array | null, options: FakeDriveOptions = {}): Promise<FakeDrive> {
  let liveBytes = databaseBytes;
  let liveRevision = 412;
  let liveModifiedAt = new Date(Date.now() - LIVE_FILE_AGE_MS).toISOString();
  let lockFile: { body: string; version: number } | null = options.lockHeldByPhone
    ? { body: lockJson(phoneLock(Date.now())), version: 1 }
    : null;
  const liveUploads: Uint8Array[] = [];
  const snapshotNames: string[] = [];

  const liveFile = () => ({
    id: LIVE_FILE_ID,
    name: LIVE_FILE_NAME,
    headRevisionId: `revision-${liveRevision}`,
    createdTime: FILE_CREATED_AT,
    modifiedTime: liveModifiedAt,
    size: String(liveBytes?.byteLength ?? 0),
  });
  const liveEtag = () => ({ etag: `"revision-${liveRevision}"` });
  const lockListing = () => (lockFile ? [{ id: LOCK_FILE_ID, name: LOCK_FILE_NAME, createdTime: FILE_CREATED_AT }] : []);

  await page.unroute(GOOGLE_APIS);
  await page.route(GOOGLE_APIS, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const query = url.searchParams.get('q') ?? '';
    const isMedia = url.searchParams.get('alt') === 'media';
    const isUpload = url.pathname.includes('/upload/');

    if (method === 'GET' && query.includes(`name='${FOLDER_NAME}'`)) {
      return route.fulfill({ json: { files: [{ id: FOLDER_ID, name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }] } });
    }
    if (method === 'GET' && query.includes(`name='${LIVE_FILE_NAME}'`)) {
      return route.fulfill({ json: { files: liveBytes ? [liveFile()] : [] } });
    }
    if (method === 'GET' && query.includes(`name='${LOCK_FILE_NAME}'`)) {
      return route.fulfill({ json: { files: lockListing() } });
    }
    if (method === 'GET' && query.includes('name contains')) {
      return route.fulfill({ json: { files: snapshotNames.map((name, index) => ({ id: `playwright-snapshot-${index}`, name, modifiedTime: liveModifiedAt })) } });
    }
    if (method === 'GET' && url.pathname.endsWith(`/${LIVE_FILE_ID}`)) {
      if (isMedia && liveBytes) return route.fulfill({ body: Buffer.from(liveBytes), contentType: 'application/octet-stream' });
      return route.fulfill({ json: liveFile(), headers: liveEtag() });
    }
    if (method === 'GET' && url.pathname.endsWith(`/${LOCK_FILE_ID}`)) {
      if (!lockFile) return route.fulfill({ status: 404, json: { error: 'Lock file deleted' } });
      if (isMedia) return route.fulfill({ body: lockFile.body, contentType: 'application/json' });
      return route.fulfill({ json: { id: LOCK_FILE_ID, version: String(lockFile.version) } });
    }
    if (method === 'POST' && isUpload) {
      const body = request.postDataBuffer()?.toString('latin1') ?? '';
      const content = MULTIPART_BODY.exec(body)?.[1] ?? '';
      if (body.includes(`"${LOCK_FILE_NAME}"`)) {
        lockFile = { body: content, version: 1 };
        return route.fulfill({ json: { id: LOCK_FILE_ID, name: LOCK_FILE_NAME } });
      }
      const name = /"name":"([^"]+)"/.exec(body)?.[1] ?? 'unnamed';
      snapshotNames.push(name);
      return route.fulfill({ json: { id: `playwright-snapshot-${snapshotNames.length - 1}`, name, modifiedTime: new Date().toISOString() } });
    }
    if (method === 'PATCH' && url.pathname.endsWith(`/${LOCK_FILE_ID}`)) {
      lockFile = { body: request.postData() ?? 'null', version: (lockFile?.version ?? 0) + 1 };
      return route.fulfill({ json: { id: LOCK_FILE_ID, version: String(lockFile.version) } });
    }
    if (method === 'PATCH' && url.pathname.endsWith(`/${LIVE_FILE_ID}`)) {
      // Like Drive v3, ignore If-Match: the app's own revision check is what must catch a newer file.
      const uploaded = new Uint8Array(request.postDataBuffer() ?? Buffer.alloc(0));
      liveBytes = uploaded;
      liveUploads.push(uploaded);
      liveRevision += 1;
      liveModifiedAt = new Date().toISOString();
      return route.fulfill({ json: liveFile(), headers: liveEtag() });
    }
    if (method === 'DELETE') return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ status: 404, json: { error: `Unexpected mocked Drive request: ${method} ${url.pathname}` } });
  });

  return {
    liveUploads,
    snapshotNames,
    lock: () => (lockFile ? parseLockJson(lockFile.body) : null),
    saveFromAnotherDevice: () => {
      liveRevision += 1;
      liveModifiedAt = new Date().toISOString();
    },
  };
}

/** Rows the rules could not sort: a shop with private text, a refund, a person with and without a note, and `extra` other shops. */
export async function createUnsortedDatabase(extra = 0): Promise<Uint8Array> {
  const raw = await createEmptyDatabase();
  const insert = (row: { payee: string; direction?: 'in' | 'out'; kind?: string; source?: string; note?: string }) => raw.run(
    `INSERT INTO transactions (iso_date, paise, direction, kind, counterparty_name, account_name, raw_details, remarks, source, dedupe_key, needs_review, created_at)
     VALUES ('2026-11-20', 45678, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-11-20T10:00:00.000Z')`,
    [
      row.direction ?? 'out', row.kind ?? 'other', row.payee, SAMPLE_BANK, row.payee, row.note ?? null, row.source ?? 'bank',
      `unsorted-${row.payee}-${row.note ?? ''}`, row.direction === 'in' ? 0 : 1,
    ],
  );
  insert({ payee: 'Corner stall 9876543210', note: 'evening chai corner@okaxis' });
  insert({ payee: 'Office payroll', direction: 'in', kind: 'received' });
  insert({ payee: 'Rahul Verma', kind: 'sent', source: 'paytm', note: 'court booking' });
  insert({ payee: 'Asha Rao', kind: 'sent', source: 'paytm' });
  for (let index = 0; index < extra; index += 1) {
    const letters = String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26));
    insert({ payee: `Shop ${letters}` });
  }
  return finish(raw);
}

/** Where each AI provider is called. */
const AI_HOSTS = { groq: 'https://api.groq.com/**', gemini: 'https://generativelanguage.googleapis.com/**' } as const;
type AiHost = keyof typeof AI_HOSTS;

interface AiRow { id: number; type: string; note?: string; payee?: string }
interface AiReply { status: number; json: unknown }

const AI_DAILY_LIMIT: Record<AiHost, AiReply> = {
  groq: { status: 429, json: { error: { message: 'Rate limit reached on tokens per day (TPD): Limit 200000', code: 'rate_limit_exceeded' } } },
  gemini: { status: 429, json: [{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }] },
};

/** What the fake AI saw, for tests that check who was called and what was sent. */
export interface FakeAi {
  readonly requests: { host: AiHost; authorization: string; body: string; rows: AiRow[] }[];
}

/** Fake Groq and Gemini. Every row is answered with "Food & Dining / Tea" until the daily limit is reached. */
export async function mockAi(page: Page, { dailyLimitAfter = Infinity }: { dailyLimitAfter?: number } = {}): Promise<FakeAi> {
  const requests: FakeAi['requests'] = [];
  for (const host of Object.keys(AI_HOSTS) as AiHost[]) {
    await page.route(AI_HOSTS[host], async (route) => {
      const body = route.request().postData() ?? '';
      const rows: AiRow[] = JSON.parse(JSON.parse(body).messages[1].content).rows;
      requests.push({ host, authorization: route.request().headers().authorization ?? '', body, rows });
      if (requests.length > dailyLimitAfter) return route.fulfill(AI_DAILY_LIMIT[host]);
      const answers = rows.map(({ id }) => ({ id, category: 'Food & Dining', subcategory: 'Tea' }));
      return route.fulfill({ json: { choices: [{ message: { content: JSON.stringify({ answers }) } }], usage: { total_tokens: 500 } } });
    });
  }
  return { requests };
}
