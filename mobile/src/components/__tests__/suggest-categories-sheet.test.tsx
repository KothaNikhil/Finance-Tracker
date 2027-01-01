import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { drizzle } from 'drizzle-orm/sql-js';
import type { ReactNode } from 'react';
import initSqlJs from 'sql.js';

import { AI_PROVIDERS } from '@/core/ai/providers';
import { migrateSchema } from '@/core/db/migrations';
import { configureDatabaseProvider, setReadOnly, type FinanceDatabase } from '@/core/db/runtime';
import * as schema from '@/core/db/schema';
import { seedDatabase } from '@/core/db/seed-database';
import { clearAiSecrets, saveAiKey, setAiProvider } from '@/services/ai-settings';

import { SuggestCategoriesSheet } from '../suggest-categories-sheet';

let mockViewOnly = false;

jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-keep-awake', () => ({ useKeepAwake: jest.fn() }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/services/drive/edit-session', () => ({ useViewOnly: () => mockViewOnly }));
jest.mock('@/components/bottom-sheet', () => ({ BottomSheet: ({ children }: { children: ReactNode }) => children }));

interface SentBody { messages: { content: string }[] }

let db: FinanceDatabase;
let sent: { url: string; key: string; body: string }[];
const realFetch = global.fetch;

/** A fake AI that puts every line in Food & Dining, or fails with `failure`. */
function fakeAi(failure?: { status: number; body: string }) {
  global.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    sent.push({ url, key: init.headers.Authorization, body: init.body });
    if (failure) return { ok: false, status: failure.status, text: async () => failure.body };
    const { rows } = JSON.parse((JSON.parse(init.body) as SentBody).messages[1].content) as { rows: { id: number }[] };
    const answers = rows.map(({ id }) => ({ id, category: 'Food & Dining', subcategory: null }));
    const body = { choices: [{ message: { content: JSON.stringify({ answers }) } }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
}

function insert(key: string, counterpartyName: string, remarks: string | null) {
  db.insert(schema.transactions).values({
    isoDate: '2026-01-02', paise: 98_765, direction: 'out', originalDirection: 'out', kind: 'paid', source: 'bank',
    counterpartyName, remarks, rawDetails: '', dedupeKey: key, needsReview: true, createdAt: '2026-01-02',
  }).run();
}

const savedRows = () => db.select().from(schema.transactions).all();

async function open() {
  const actions = { onClose: jest.fn(), onReview: jest.fn(), onOpenSettings: jest.fn() };
  return { screen: await render(<SuggestCategoriesSheet {...actions} />), ...actions };
}

beforeEach(async () => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  migrateSchema({
    execute: (sql) => raw.run(sql),
    all: <T,>(sql: string) => {
      const [result] = raw.exec(sql);
      return (result?.values ?? []).map((values) =>
        Object.fromEntries(result.columns.map((column, i) => [column, values[i]]))) as T[];
    },
  });
  db = drizzle(raw, { schema });
  seedDatabase(db);
  configureDatabaseProvider(() => ({ db, getMeta: () => null, setMeta: () => {}, deleteMeta: () => {} }));
  insert('a', 'Chai Point 9876543210', 'evening tea');
  insert('b', 'Corner Stall', null);
  sent = [];
  mockViewOnly = false;
  await clearAiSecrets();
  setAiProvider('groq');
  fakeAi();
});

afterEach(() => {
  setReadOnly(false);
  global.fetch = realFetch;
});

it('shows the cleaned text, sends only ticked lines, and saves guesses to review', async () => {
  saveAiKey('groq', 'gsk_test');
  const { screen, onReview } = await open();
  expect(screen.getByText('Groq')).toBeTruthy();
  expect(screen.getByText(/Chai Point/)).toBeTruthy();
  expect(screen.queryByText(/9876543210/)).toBeNull();

  await fireEvent.press(screen.getByRole('checkbox', { name: /Corner Stall/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send to Groq' }));
  await waitFor(() => expect(screen.getByText(/^1 transaction got a suggestion/)).toBeTruthy());
  expect(screen.getByText('1 transaction not sent.')).toBeTruthy();

  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ url: expect.stringContaining('api.groq.com'), key: 'Bearer gsk_test' });
  expect(sent[0].body).not.toMatch(/Corner Stall|9876543210|98765|2026-01-02/);

  const [chai, stall] = savedRows();
  expect(chai).toMatchObject({ needsReview: true, autoCategorized: true, categoryId: expect.any(Number) });
  expect(stall.categoryId).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Review suggestions' }));
  expect(onReview).toHaveBeenCalledTimes(1);
});

it('needs a key before it can send', async () => {
  const { screen, onOpenSettings } = await open();
  expect(screen.getByRole('button', { name: 'Send to Groq' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Open settings' }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
});

it('needs the Gemini warning to be accepted before it can send', async () => {
  setAiProvider('gemini');
  saveAiKey('gemini', 'AIza_test');
  const { screen } = await open();
  expect(screen.getByText(AI_PROVIDERS.gemini.consentWarning ?? '')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send to Gemini' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('checkbox', { name: 'I understand' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send to Gemini' }));
  await waitFor(() => expect(screen.getByText(/^2 transactions got a suggestion/)).toBeTruthy());
  expect(sent[0].url).toContain('generativelanguage.googleapis.com');
});

it('stops at the daily limit without trying the other provider', async () => {
  saveAiKey('groq', 'gsk_test');
  saveAiKey('gemini', 'AIza_test');
  fakeAi({ status: 429, body: 'Rate limit reached: requests per day (RPD)' });
  const { screen } = await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Send to Groq' }));
  await waitFor(() => expect(screen.getByText(/Groq daily limit reached/)).toBeTruthy());
  expect(screen.getByText('2 transactions not reached. You can run this again later.')).toBeTruthy();
  expect(sent).toHaveLength(1);
  expect(savedRows().every((row) => row.categoryId == null)).toBe(true);
});

it('cannot send in view only', async () => {
  mockViewOnly = true;
  saveAiKey('groq', 'gsk_test');
  const { screen } = await open();
  expect(screen.getByRole('button', { name: 'Send to Groq' })).toBeDisabled();
});
