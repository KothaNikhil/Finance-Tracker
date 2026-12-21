import { resolve } from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@finance-tracker/core/db/schema';
import { configureDatabaseProvider, isBulkWriteActive, ReadOnlyError, setReadOnly } from '@finance-tracker/core/db/runtime';
import type { FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { migrateSchema } from '@finance-tracker/core/db/migrations';
import { DatabaseReplacedError, IMPORT_STEP_ROWS, revertImport, saveImportBatch, setTransactionPerson } from '@finance-tracker/core/db/repository';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import { imports, loanAllocations, loans, people, transactions } from '@finance-tracker/core/db/schema';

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
