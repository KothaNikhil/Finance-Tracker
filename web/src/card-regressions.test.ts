import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  activityDirection, cardActivityLabel, cardActivityOptions, cardPaymentDestinationLabel, cardScope,
  matchesCardActivity, type CardActivityOption,
} from '@finance-tracker/core/analytics/card-activity';
import { CURRENT_SCHEMA_VERSION, migrateSchema, sqliteFileSchemaVersion } from '@finance-tracker/core/db/migrations';
import { periodTotalsQuery } from '@finance-tracker/core/db/queries/aggregates';
import { cardAccountNamesQuery } from '@finance-tracker/core/db/queries/cards';
import { selectFilteredTxns, txnListQuery } from '@finance-tracker/core/db/queries/transactions';
import {
  acceptTransactionReview, addPerson, attachTransactionToLoan, clearTransactionCategory, countPendingCardPayments,
  createLoan, detachTransactionFromLoan, getCategoryIndex, reconcileDuplicatesFromImport, revertImport, saveImportBatch,
  saveTransactions, setCardCreditLabel, setCardPaymentDestination, setTransactionCategory,
  setTransactionSelfTransfer, splitTransactionAcrossLoans,
} from '@finance-tracker/core/db/repository';
import type { FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { imports, transactions } from '@finance-tracker/core/db/schema';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import { setImportCardPayment, shareCardPaymentEvidence } from '@finance-tracker/core/import/card-payments';
import type { NormalizedTxn } from '@finance-tracker/core/import/types';
import { buildExportBytes } from './export-workbook';
import { createDatabase, transaction, useDatabase } from './test-database';

let raw: SqlJsDatabase;
let db: FinanceDatabase;

beforeEach(async () => {
  ({ raw, db } = await createDatabase());
  useDatabase(db);
  seedDatabase(db);
});

afterEach(() => raw.close());

const PAYMENT_KEY = 'ref:100200300400';

/** One ₹500 card bill payment as the bank describes it. */
const bankRow: NormalizedTxn = {
  ...transaction(PAYMENT_KEY), source: 'bank', accountName: 'SBI Savings', paise: 50_000,
  counterpartyName: 'AXIS CARD', rawDetails: 'AXIS CREDIT CARD PAYMENT XX1234', ledgerSide: 'debit',
};
/** The same payment as Paytm describes it, which does not mention a credit card. */
const paytmRow: NormalizedTxn = {
  ...transaction(PAYMENT_KEY), source: 'paytm', paise: 50_000,
  counterpartyName: 'Axis Bank', rawDetails: 'Paid to Axis Bank',
};

const CARD = 'Axis Bank Flipkart Visa Credit Card ••1234';
const SAME_NUMBER_CARD = 'Axis Bank Rewards Credit Card ••1234';
const UNNAMED_CARD = 'Axis Credit Card ••1234';

function cardRow(key: string, over: Partial<NormalizedTxn> = {}): NormalizedTxn {
  return { ...transaction(key), source: 'cc', accountName: CARD, ...over };
}

/** Save one statement file the way both apps do: new rows first, then what duplicates add. */
function importFile(rows: NormalizedTxn[], label: string) {
  saveTransactions(rows, label);
  reconcileDuplicatesFromImport(rows);
}

const stored = (key = PAYMENT_KEY) => db.select().from(transactions).all().find((row) => row.dedupeKey === key)!;
const spent = () => periodTotalsQuery(db, {}).get()!.spentPaise;
const cardOptions = () => cardActivityOptions(cardAccountNamesQuery(db).all().map(({ accountName }) => accountName));
const optionFor = (account: string): CardActivityOption =>
  cardOptions().find((option) => option.statementAccounts.includes(account))!;

/** Keys shown in one card's view. SQL and in-memory matching must agree. */
function cardViewKeys(account: string): string[] {
  const card = cardScope(optionFor(account), true);
  const keys = txnListQuery(db, { card }, 50).all().map((row) => row.dedupeKey);
  expect(selectFilteredTxns(db, { card }).map((row) => row.dedupeKey)).toEqual(keys);
  expect(db.select().from(transactions).all().filter((row) => matchesCardActivity(row, card))
    .map((row) => row.dedupeKey).sort()).toEqual([...keys].sort());
  return keys;
}

const CARD_PAYMENT_STATE = {
  direction: 'self', originalDirection: 'out', cardPaymentDestination: 'axis:1234', needsReview: false,
};

describe('the same payment imported from two files', () => {
  it.each([
    ['bank then Paytm', [bankRow, paytmRow]],
    ['Paytm then bank', [paytmRow, bankRow]],
  ])('ends as one self-transfer: %s', (_name, [first, second]) => {
    importFile([first], 'first');
    importFile([second], 'second');

    expect(db.select().from(transactions).all()).toHaveLength(1);
    expect(stored()).toMatchObject(CARD_PAYMENT_STATE);
    expect(spent()).toBe(0);
  });

  it.each([
    ['bank first', [bankRow, paytmRow]],
    ['Paytm first', [paytmRow, bankRow]],
  ])('uses the clearer description when both files are saved together: %s', async (_name, [first, second]) => {
    await saveImportBatch([{ sourceLabel: 'one', txns: shareCardPaymentEvidence([first], [second]) }]);

    expect(stored()).toMatchObject(CARD_PAYMENT_STATE);
  });

  it('gets there again when the same files are imported twice', () => {
    for (const row of [paytmRow, bankRow, paytmRow, bankRow]) importFile([row], 'again');

    expect(db.select().from(transactions).all()).toHaveLength(1);
    expect(stored()).toMatchObject(CARD_PAYMENT_STATE);
  });

  it('fills in the card number when only the later file has it', () => {
    importFile([{ ...bankRow, rawDetails: 'Credit card payment' }], 'vague');
    expect(stored().cardPaymentDestination).toBeNull();

    importFile([bankRow], 'numbered');

    expect(stored()).toMatchObject(CARD_PAYMENT_STATE);
  });

  it('leaves a different amount with the same reference alone', () => {
    importFile([paytmRow], 'paytm');
    importFile([{ ...bankRow, paise: 60_000 }], 'bank');

    expect(stored()).toMatchObject({ direction: 'out', cardPaymentDestination: null });
  });

  it('counts the pending change so an all-duplicate import can still be saved', () => {
    importFile([paytmRow], 'paytm');
    expect(countPendingCardPayments([bankRow, bankRow])).toBe(1);

    reconcileDuplicatesFromImport([bankRow]);

    expect(countPendingCardPayments([bankRow])).toBe(0);
  });

  const category = () => getCategoryIndex().categories[0].id;
  const loan = () => createLoan({ name: 'Trip', personId: addPerson('Asha'), kind: 'lent' });

  it.each<[string, (id: number) => void]>([
    ['chose a category', (id) => setTransactionCategory(id, category(), null)],
    ['removed the category', (id) => clearTransactionCategory(id)],
    ['accepted the guess', (id) => acceptTransactionReview(id)],
    ['added it to a loan', (id) => attachTransactionToLoan(id, loan(), 'principal')],
    ['split it across loans', (id) => splitTransactionAcrossLoans(id, [{ loanId: loan(), part: 'principal', paise: 50_000 }])],
  ])('keeps the row as spending when the person already %s', (_name, decide) => {
    importFile([paytmRow], 'paytm');
    decide(stored().id);
    const before = stored();
    expect(countPendingCardPayments([bankRow])).toBe(0);

    importFile([bankRow], 'bank');

    expect(stored()).toMatchObject({
      direction: before.direction, cardPaymentDestination: null, categoryId: before.categoryId,
      loanId: before.loanId, transferRole: before.transferRole,
    });
  });

  it('keeps "this is not a card payment" after the person turns self-transfer off', () => {
    importFile([bankRow], 'bank');
    setTransactionSelfTransfer(stored().id, false);

    importFile([paytmRow], 'paytm');
    importFile([bankRow], 'bank again');

    expect(stored()).toMatchObject({ direction: 'out', cardPaymentDestination: null });
  });

  it('keeps the choice made on the import preview', () => {
    importFile([setImportCardPayment(bankRow, false)], 'bank');

    importFile([bankRow], 'bank again');

    expect(stored()).toMatchObject({ direction: 'out', cardPaymentDestination: null });
  });

  it.each([
    ['not a card payment', paytmRow, false, 'out'],
    ['not a card payment, over a saved card payment', bankRow, false, 'out'],
    ['a card payment', paytmRow, true, 'self'],
  ])('applies the preview choice "%s" when the row was saved in the meantime', (_name, alreadySaved, chosen, direction) => {
    importFile([alreadySaved], 'saved during preview');

    reconcileDuplicatesFromImport([setImportCardPayment(bankRow, chosen)]);
    importFile([bankRow], 'bank again');

    expect(stored()).toMatchObject({ direction, cardPaymentUndecided: false });
  });

  it('counts a row again, and categorises it, when the preview says it was not a card payment', () => {
    importFile([bankRow], 'saved during preview');

    const result = reconcileDuplicatesFromImport([setImportCardPayment(bankRow, false)]);

    expect(result.updated).toBe(1);
    expect(stored()).toMatchObject({ direction: 'out', originalDirection: null, cardPaymentDestination: null });
    expect(stored().categoryId != null || stored().needsReview).toBe(true);
  });

  it('keeps the self-transfer mark when the later, clearer import is reverted', () => {
    importFile([paytmRow], 'paytm');
    importFile([bankRow, { ...transaction('ref:new-bank-row'), source: 'bank' }], 'bank');
    const bankImport = db.select().from(imports).all().find((row) => row.sourceLabel === 'bank')!;

    expect(revertImport(bankImport.id)).toBe(1);

    expect(stored()).toMatchObject({ direction: 'self', originalDirection: 'out' });
    expect(spent()).toBe(0);
  });

  it('keeps an "Unknown card" choice', () => {
    importFile([bankRow], 'bank');
    setCardPaymentDestination(stored().id, null);

    importFile([bankRow], 'bank again');

    expect(stored()).toMatchObject({ direction: 'self', cardPaymentDestination: null });
  });

  it('never rewrites a row that was saved before this update', () => {
    raw.run(`INSERT INTO transactions (iso_date, paise, direction, kind, source, dedupe_key, created_at,
      auto_categorized, needs_review) VALUES ('2026-01-02', 50000, 'out', 'paid', 'paytm', ?, '2026-01-02', 1, 1)`,
    [PAYMENT_KEY]);
    const before = stored();

    importFile([bankRow], 'bank');

    expect(stored()).toMatchObject({ direction: before.direction, cardPaymentDestination: null });
  });
});

describe('two cards with the same last four digits', () => {
  const purchase = cardRow('purchase');
  const otherPurchase = cardRow('other-purchase', { accountName: SAME_NUMBER_CARD });

  it('keeps a chosen card after the second card is imported', () => {
    importFile([cardRow('first-card-row')], 'card A');
    importFile([{ ...bankRow, rawDetails: 'Credit card payment' }], 'bank');
    setCardPaymentDestination(stored().id, optionFor(CARD).key);

    importFile([otherPurchase], 'card B');

    expect(cardViewKeys(CARD)).toContain(PAYMENT_KEY);
    expect(cardViewKeys(SAME_NUMBER_CARD)).toEqual(['other-purchase']);
    expect(cardPaymentDestinationLabel(stored().cardPaymentDestination, cardOptions())).toBe(CARD);
  });

  it('does not guess which card an automatic number match meant, and lets the person choose', () => {
    importFile([purchase], 'card A');
    importFile([bankRow], 'bank');
    expect(cardViewKeys(CARD)).toContain(PAYMENT_KEY);

    importFile([otherPurchase], 'card B');

    expect(cardViewKeys(CARD)).toEqual(['purchase']);
    expect(cardViewKeys(SAME_NUMBER_CARD)).toEqual(['other-purchase']);
    expect(cardPaymentDestinationLabel('axis:1234', cardOptions())).toBe(UNNAMED_CARD);

    setCardPaymentDestination(stored().id, optionFor(SAME_NUMBER_CARD).key);
    expect(cardViewKeys(SAME_NUMBER_CARD)).toContain(PAYMENT_KEY);
  });

  it.each([
    ['unnamed statement first', UNNAMED_CARD, CARD],
    ['named statement first', CARD, UNNAMED_CARD],
  ])('keeps the choice when one card has two statement names: %s', (_name, first, later) => {
    importFile([cardRow('first', { accountName: first })], 'first');
    importFile([{ ...bankRow, rawDetails: 'Credit card payment' }], 'bank');
    setCardPaymentDestination(stored().id, optionFor(first).key);

    importFile([cardRow('later', { accountName: later })], 'later');

    expect(cardOptions()).toHaveLength(1);
    expect(cardViewKeys(CARD).sort()).toEqual(['first', 'later', PAYMENT_KEY].sort());
  });
});

describe('card view totals, Excel and loans', () => {
  const rows = [
    cardRow('purchase', { paise: 200_000 }),
    cardRow('refund', { direction: 'in', kind: 'refund', paise: 30_000 }),
    cardRow('cashback', { direction: 'in', kind: 'refund', paise: 20_000 }),
  ];

  const summaryTotal = (cardView: boolean) => {
    const filter = cardView ? { card: cardScope(optionFor(CARD), true) } : {};
    const workbook = XLSX.read(buildExportBytes(filter, 'Export').bytes, { type: 'array' });
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Summary).at(-1)!;
  };
  const monthTypes = () => {
    const workbook = XLSX.read(buildExportBytes({ card: cardScope(optionFor(CARD), true) }, 'Export').bytes, { type: 'array' });
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.January).map((row) => row.Type);
  };
  const cardTotals = () => periodTotalsQuery(db, { card: cardScope(optionFor(CARD), true) }).get();

  beforeEach(() => {
    importFile(rows, 'card');
    setCardCreditLabel(stored('cashback').id, 'Cashback');
  });

  it('puts the card view numbers from Activity into Excel', () => {
    expect(cardTotals()).toMatchObject({ spentPaise: 200_000, receivedPaise: 0, refundPaise: 50_000 });
    expect(summaryTotal(true)).toEqual({
      Month: 'Total', 'Spent (₹)': 2000, 'Received (₹)': 500, 'Net spent (₹)': 1500, Transactions: 3,
    });
    expect(monthTypes()).toEqual(expect.arrayContaining(['Received', 'Cashback']));
  });

  it('keeps the normal Excel columns outside a card view', () => {
    expect(summaryTotal(false)).toEqual({
      Month: 'Total', 'Spent (₹)': 2000, 'Received (₹)': 0, 'Refunds (₹)': 500, 'Net spent (₹)': 1500,
      Transactions: 3,
    });
  });

  it('marks a credit that was unticked as a refund as outside the card totals', () => {
    raw.run("UPDATE transactions SET is_refund = 0 WHERE dedupe_key = 'refund'");

    expect(cardTotals()).toMatchObject({ refundPaise: 20_000 });
    expect(summaryTotal(true)).toMatchObject({ 'Received (₹)': 200, 'Net spent (₹)': 1800 });
    expect(monthTypes()).toContain('Credit (not in totals)');
  });

  it('keeps a loan credit out of the totals and counts it again after removing the loan', () => {
    const loanId = createLoan({ name: 'Trip', personId: addPerson('Asha'), kind: 'lent' });
    const credit = stored('refund');

    attachTransactionToLoan(credit.id, loanId, 'repayment');

    expect(cardActivityLabel(stored('refund'))).toBe('Received');
    expect(activityDirection(stored('refund'))).toBe('in');
    expect(cardTotals()).toMatchObject({ refundPaise: 20_000 });
    expect(summaryTotal(true)).toMatchObject({ 'Received (₹)': 200, 'Net spent (₹)': 1800 });

    detachTransactionFromLoan(credit.id);
    expect(cardTotals()).toMatchObject({ refundPaise: 50_000 });
  });
});

describe('database version', () => {
  it('can be read from the bytes of a real database file', () => {
    expect(sqliteFileSchemaVersion(raw.export())).toBe(CURRENT_SCHEMA_VERSION);
    raw.run('PRAGMA user_version = 300');
    expect(sqliteFileSchemaVersion(raw.export())).toBe(300);
  });

  it('adds the undecided marker to a version 3 database and leaves its rows decided', () => {
    importFile([bankRow], 'bank');
    raw.run('ALTER TABLE transactions DROP COLUMN card_payment_undecided');
    raw.run('PRAGMA user_version = 3');

    migrateSchema({
      execute: (sql) => raw.run(sql),
      all: <T>(sql: string) => {
        const [result] = raw.exec(sql);
        return (result?.values.map((values) => Object.fromEntries(
          result.columns.map((column, index) => [column, values[index]]),
        )) ?? []) as T[];
      },
    });

    expect(stored()).toMatchObject({ ...CARD_PAYMENT_STATE, cardPaymentUndecided: false });
  });
});
