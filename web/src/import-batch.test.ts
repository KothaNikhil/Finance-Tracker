import { resolve } from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import * as schema from '@finance-tracker/core/db/schema';
import { configureDatabaseProvider, isBulkWriteActive, ReadOnlyError, setReadOnly } from '@finance-tracker/core/db/runtime';
import type { FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { migrateSchema } from '@finance-tracker/core/db/migrations';
import {
  DatabaseReplacedError, getCategoryIndex, IMPORT_STEP_ROWS, reconcileDuplicatesFromImport, revertImport,
  saveImportBatch, saveTransactions, setCardCreditLabel, setCardPaymentDestination, setTransactionPerson,
  setTransactionSelfTransfer,
} from '@finance-tracker/core/db/repository';
import { periodTotalsQuery } from '@finance-tracker/core/db/queries/aggregates';
import { txnCountQuery, txnListQuery, selectFilteredTxns } from '@finance-tracker/core/db/queries/transactions';
import {
  activityDirection, cardActivityLabel, cardActivityOptions, matchesCardActivity,
} from '@finance-tracker/core/analytics/card-activity';
import { cardAccountNamesQuery } from '@finance-tracker/core/db/queries/cards';
import { setImportCardPayment } from '@finance-tracker/core/import/card-payments';
import { dryRunImportPreview } from '@finance-tracker/core/import/pipeline';
import type { NormalizedTxn } from '@finance-tracker/core/import/types';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import { imports, loanAllocations, loans, people, transactions } from '@finance-tracker/core/db/schema';
import { buildExportBytes } from './export-workbook';

const NOW = '2026-01-02T10:00:00.000Z';
let raw: SqlJsDatabase;
let db: FinanceDatabase;

async function createDatabase(): Promise<{ raw: SqlJsDatabase; db: FinanceDatabase }> {
  const SQL = await initSqlJs({
    locateFile: (file) => resolve(process.cwd(), '..', 'node_modules', 'sql.js', 'dist', file),
    useOldExtensionFunctions: false,
  });
  const created = new SQL.Database();
  migrateSchema({
    execute: (sql) => created.run(sql),
    all: <T>(sql: string) => {
      const [result] = created.exec(sql);
      if (!result) return [];
      return result.values.map((values) => Object.fromEntries(
        result.columns.map((column, index) => [column, values[index]]),
      )) as T[];
    },
  });
  return { raw: created, db: drizzle(created, { schema }) };
}

function useDatabase(next: FinanceDatabase) {
  const metadata = new Map<string, string>();
  configureDatabaseProvider(() => ({
    db: next,
    getMeta: (key) => metadata.get(key) ?? null,
    setMeta: (key, value) => { metadata.set(key, value); },
    deleteMeta: (key) => { metadata.delete(key); },
  }));
}

beforeEach(async () => {
  ({ raw, db } = await createDatabase());
  useDatabase(db);
  seedDatabase(db);
});

afterEach(() => {
  setReadOnly(false);
  raw.close();
});

function transaction(dedupeKey: string) {
  return {
    isoDate: '2026-01-02',
    time: null,
    paise: 12500,
    direction: 'out' as const,
    kind: 'paid' as const,
    counterpartyName: 'Sample shop',
    counterpartyVpa: null,
    accountName: null,
    rawDetails: 'Sample purchase',
    rawTag: null,
    remarks: null,
    sourceRef: null,
    orderId: null,
    source: 'paytm' as const,
    dedupeKey,
  };
}

describe('card activity without bill linking', () => {
  const firstCard = 'Axis Bank Flipkart Visa Credit Card ••1234';
  const secondCard = 'Axis Bank Rewards Credit Card ••5678';
  const payment: NormalizedTxn = {
    ...transaction('payment'), source: 'bank', accountName: 'Bank account',
    rawDetails: 'AXIS CREDIT CARD PAYMENT XX1234', paise: 200_000, ledgerSide: 'debit',
  };
  const rowsFromCard: NormalizedTxn[] = [
    { ...transaction('purchase'), source: 'cc', accountName: firstCard, paise: 200_000 },
    { ...transaction('credit'), source: 'cc', accountName: firstCard, direction: 'in', kind: 'refund', paise: 50_000 },
    { ...transaction('mirror'), source: 'cc', accountName: firstCard, direction: 'in', kind: 'billpay', paise: 200_000, transferRole: 'cc_payment_received' },
    { ...transaction('other-card'), source: 'cc', accountName: secondCard, paise: 15_000 },
  ];

  it.each([true, false])('keeps card totals and scope consistent (bank first: %s)', (bankFirst) => {
    const bank = () => saveTransactions([
      payment,
      { ...payment, dedupeKey: 'partial', paise: 12_500 },
      { ...payment, dedupeKey: 'unknown', rawDetails: 'Credit card payment' },
    ], 'bank.xlsx');
    const card = () => saveTransactions(rowsFromCard, 'card.pdf');
    if (bankFirst) { bank(); card(); } else { card(); bank(); }
    expect(bank()).toBe(0);
    expect(card()).toBe(0);

    const option = cardActivityOptions(cardAccountNamesQuery(db).all().map(({ accountName }) => accountName))
      .find(({ label }) => label === firstCard)!;
    const allCard = { ...option, includePayments: true };
    const onlyStatement = { ...option, includePayments: false };
    const saved = db.select().from(transactions).all();
    const credit = saved.find((txn) => txn.dedupeKey === 'credit')!;
    const bankPayment = saved.find((txn) => txn.dedupeKey === 'payment')!;
    expect(bankPayment).toMatchObject({
      direction: 'self', originalDirection: 'out', linkedImportId: null, cardPaymentDestination: 'axis:1234',
    });

    for (const [scope, count] of [[allCard, 5], [onlyStatement, 3]] as const) {
      const filter = { card: scope };
      const list = txnListQuery(db, filter, 30).all();
      expect(list).toHaveLength(count);
      expect(txnCountQuery(db, filter).get()?.n).toBe(count);
      expect(list).toEqual(selectFilteredTxns(db, filter));
      expect(new Set(list.map(({ id }) => id))).toEqual(new Set(
        saved.filter((txn) => matchesCardActivity(txn, scope)).map(({ id }) => id),
      ));
      expect(periodTotalsQuery(db, filter).get()).toMatchObject({
        spentPaise: 200_000, receivedPaise: 0, refundPaise: 50_000,
      });
      const { bytes } = buildExportBytes(filter, 'Card activity');
      const workbook = XLSX.read(bytes, { type: 'array' });
      expect(XLSX.utils.sheet_to_json(workbook.Sheets.Summary)).toContainEqual({
        Month: 'Total', 'Spent (₹)': 2000, 'Received (₹)': 0,
        'Refunds (₹)': 500, 'Net spent (₹)': 1500, Transactions: 2,
      });
    }

    expect(txnListQuery(db, { card: allCard, direction: 'self' }, 30).all()
      .map((txn) => activityDirection(txn))).toEqual(['self', 'self', 'self']);
    expect(cardActivityLabel(credit)).toBe('Received');
    for (const label of ['Refund', 'Cashback', 'Received'] as const) {
      setCardCreditLabel(credit.id, label);
      expect(cardActivityLabel(txnListQuery(db, { card: allCard, direction: 'in' }, 30).get()!)).toBe(label);
      expect(periodTotalsQuery(db, { card: allCard }).get()).toMatchObject({
        spentPaise: 200_000, receivedPaise: 0, refundPaise: 50_000,
      });
    }
    expect(() => setCardCreditLabel(bankPayment.id, 'Cashback')).toThrow();

    const cardImport = db.select().from(imports).all().find((item) => item.sourceLabel === 'card.pdf')!;
    revertImport(cardImport.id);
    expect(db.select().from(transactions).all()).toContainEqual(bankPayment);
  });

  it('uses the same conservative rules and corrections in preview and grouped save', async () => {
    const override = setImportCardPayment(payment, false);
    const generic = { ...payment, dedupeKey: 'generic', rawDetails: 'NEFT transfer' };
    const txns: NormalizedTxn[] = [
      override, generic,
      { ...payment, dedupeKey: 'utility', source: 'paytm', rawDetails: 'Bill Payment of electricity', kind: 'billpay' },
      { ...payment, dedupeKey: 'protection', rawDetails: 'Credit card payment protection fee' },
      setImportCardPayment({ ...generic, dedupeKey: 'confirmed' }, true),
      { ...payment, dedupeKey: 'zero', paise: 0 },
    ];
    const preview = dryRunImportPreview({ newTxns: txns }, getCategoryIndex());
    expect(preview.rows.map(({ txn }) => txn.direction)).toEqual(['out', 'out', 'out', 'out', 'self', 'out']);
    expect(preview.rows.every(({ txn }) => txn.ledgerSide === 'debit')).toBe(true);
    await saveImportBatch([{ sourceLabel: 'bank.xlsx', txns }]);
    const saved = db.select().from(transactions).all();
    expect(saved.map((txn) => txn.direction)).toEqual(preview.rows.map(({ txn }) => txn.direction));
    expect(saved.map((txn) => txn.dedupeKey)).toEqual(txns.map((txn) => txn.dedupeKey));

    const corrected = saved.find((row) => row.dedupeKey === override.dedupeKey)!;
    const duplicate = { ...payment, source: 'paytm' as const, kind: 'billpay' as const };
    expect(saveTransactions([duplicate], 'paytm.xlsx')).toBe(0);
    reconcileDuplicatesFromImport([duplicate]);
    expect(db.select().from(transactions).all().find((row) => row.id === corrected.id)?.direction).toBe('out');

    saveTransactions(rowsFromCard, 'card.pdf');
    setTransactionSelfTransfer(corrected.id, true);
    setCardPaymentDestination(corrected.id, 'axis:1234');
    expect(db.select().from(transactions).all().find((row) => row.id === corrected.id))
      .toMatchObject({ direction: 'self', cardPaymentDestination: 'axis:1234', linkedImportId: null });
    setTransactionSelfTransfer(corrected.id, false);
    expect(db.select().from(transactions).all().find((row) => row.id === corrected.id))
      .toMatchObject({ direction: 'out', cardPaymentDestination: null, linkedImportId: null });
  });

  it('shows a legacy link only in the related card view and never guesses from a shared last four', () => {
    saveTransactions(rowsFromCard, 'card.pdf');
    const [cardImport] = db.select().from(imports).all();
    raw.run(`INSERT INTO transactions (iso_date, paise, direction, kind, transfer_role, linked_import_id,
      source, dedupe_key, created_at) VALUES ('2026-01-03', 200000, 'out', 'billpay', 'cc_payment', ?,
      'bank', 'legacy', '2026-01-03')`, [cardImport.id]);
    const [first, second] = cardActivityOptions([firstCard, 'Axis Bank Rewards Credit Card ••1234']);
    expect(first.key).not.toBe(second.key);
    expect([first.key, second.key]).not.toContain('axis:1234');
    const legacy = txnListQuery(db, { card: { ...first, includePayments: true }, direction: 'self' }, 20).all();
    expect(legacy.map((txn) => txn.dedupeKey)).toEqual(['legacy', 'mirror']);
    expect(legacy[0]).toMatchObject({ direction: 'out', transferRole: 'cc_payment', linkedImportId: cardImport.id });
    expect(txnListQuery(db, { card: { ...first, includePayments: false }, direction: 'self' }, 20)
      .all().map((txn) => txn.dedupeKey)).toEqual(['mirror']);
  });
});

describe('grouped import batches', () => {
  it('saves per-file records together and reverts all batch transactions', async () => {
    expect(await saveImportBatch([
      { sourceLabel: 'bank.xlsx', txns: [transaction('bank-1')] },
      {
        sourceLabel: 'card.pdf',
        txns: [transaction('card-1')],
        cardMeta: { cardLast4: '1234', statementMonth: '2026-01', totalDuePaise: 12500 },
      },
      { sourceLabel: 'duplicate.xlsx', txns: [transaction('bank-1')] },
    ])).toBe(2);

    const savedImports = db.select().from(imports).all();
    expect(savedImports).toHaveLength(2);
    expect(savedImports[0].batchKey).toBeTruthy();
    expect(savedImports[1].batchKey).toBe(savedImports[0].batchKey);
    expect(savedImports[1]).toMatchObject({
      sourceLabel: 'card.pdf',
      cardLast4: '1234',
      statementMonth: '2026-01',
      totalDuePaise: 12500,
    });

    expect(revertImport(savedImports[0].id)).toBe(2);
    expect(db.select().from(imports).all()).toEqual([]);
    expect(db.select().from(transactions).all()).toEqual([]);
  });

  it('saves a large file in steps, pausing and reporting progress between them', async () => {
    const total = IMPORT_STEP_ROWS * 2 + 10;
    const txns = Array.from({ length: total }, (_, index) => transaction(`big-${index}`));
    const progress: number[] = [];
    let pauses = 0;

    const saved = await saveImportBatch([{ sourceLabel: 'big.xlsx', txns }], {
      onProgress: ({ saved: count, total: of }) => { expect(of).toBe(total); progress.push(count); },
      pause: async () => { pauses += 1; },
    });

    expect(saved).toBe(total);
    expect(pauses).toBe(3);
    expect(progress).toEqual([IMPORT_STEP_ROWS, IMPORT_STEP_ROWS * 2, total]);
    expect(db.select().from(transactions).all()).toHaveLength(total);
    expect(db.select().from(imports).all()).toHaveLength(1);
  });

  it('removes the rows it already saved when a later step fails', async () => {
    const txns = Array.from({ length: IMPORT_STEP_ROWS * 2 }, (_, index) => transaction(`fail-${index}`));
    let pauses = 0;

    await expect(saveImportBatch([{ sourceLabel: 'big.xlsx', txns }], {
      pause: async () => {
        pauses += 1;
        if (pauses === 2) throw new Error('Tab closed');
      },
    })).rejects.toThrow('Tab closed');

    expect(db.select().from(transactions).all()).toEqual([]);
    expect(db.select().from(imports).all()).toEqual([]);
  });

  it('undoes the partial batch even when view only starts part way', async () => {
    const txns = Array.from({ length: IMPORT_STEP_ROWS * 2 }, (_, index) => transaction(`lock-${index}`));
    let pauses = 0;

    await expect(saveImportBatch([{ sourceLabel: 'big.xlsx', txns }], {
      pause: async () => {
        pauses += 1;
        if (pauses === 2) setReadOnly(true);
      },
    })).rejects.toThrow(ReadOnlyError);

    expect(db.select().from(transactions).all()).toEqual([]);
    expect(db.select().from(imports).all()).toEqual([]);
  });

  it('stops without touching a database that replaced the original part way', async () => {
    const replacement = await createDatabase();
    replacement.db.insert(imports).values({ sourceLabel: 'phone.xlsx', importedAt: NOW, addedCount: 2, updatedCount: 0 }).run();
    replacement.db.insert(transactions).values([
      { ...transaction('phone-1'), importId: 1, createdAt: NOW },
      { ...transaction('phone-2'), importId: 1, createdAt: NOW },
    ]).run();
    const txns = Array.from({ length: IMPORT_STEP_ROWS * 2 }, (_, index) => transaction(`swap-${index}`));
    let pauses = 0;

    try {
      await expect(saveImportBatch([{ sourceLabel: 'big.xlsx', txns }], {
        pause: async () => {
          pauses += 1;
          if (pauses === 2) useDatabase(replacement.db);
        },
      })).rejects.toThrow(DatabaseReplacedError);

      expect(replacement.db.select().from(imports).all()).toHaveLength(1);
      expect(replacement.db.select().from(transactions).all()).toHaveLength(2);
    } finally {
      replacement.raw.close();
    }
  });

  it('runs one import at a time and marks it as a bulk write', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const first = saveImportBatch([{ sourceLabel: 'first.xlsx', txns: [transaction('one-1')] }], { pause: () => held });

    expect(isBulkWriteActive()).toBe(true);
    await expect(saveImportBatch([{ sourceLabel: 'second.xlsx', txns: [transaction('two-1')] }])).rejects.toThrow('still running');
    release();
    expect(await first).toBe(1);
    expect(isBulkWriteActive()).toBe(false);
  });

  it('prevents changing the person on a split loan transaction', async () => {
    const personId = db.select({ id: people.id }).from(people).limit(1).get()!.id;
    await saveImportBatch([{ sourceLabel: 'bank.xlsx', txns: [transaction('loan-split')] }]);
    const txnId = db.select({ id: transactions.id }).from(transactions).get()!.id;
    const loanId = db.insert(loans).values({
      personId,
      kind: 'lent',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).returning({ id: loans.id }).all()[0].id;
    db.insert(loanAllocations).values({
      txnId,
      loanId,
      part: 'principal',
      paise: 12500,
      createdAt: new Date().toISOString(),
    }).run();

    expect(() => setTransactionPerson(txnId, personId)).toThrow('managed by its loan');
  });
});
