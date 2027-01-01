import { fileURLToPath } from 'node:url';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import * as schema from '@finance-tracker/core/db/schema';
import { configureDatabaseProvider, type FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { migrateSchema } from '@finance-tracker/core/db/migrations';

/** A real in-memory database built the same way the web app builds one. */
export async function createDatabase(): Promise<{ raw: SqlJsDatabase; db: FinanceDatabase }> {
  const SQL = await initSqlJs({
    locateFile: (file) => fileURLToPath(new URL(`../../node_modules/sql.js/dist/${file}`, import.meta.url)),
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

/** Point the shared repository at `next`. */
export function useDatabase(next: FinanceDatabase) {
  const metadata = new Map<string, string>();
  configureDatabaseProvider(() => ({
    db: next,
    getMeta: (key) => metadata.get(key) ?? null,
    setMeta: (key, value) => { metadata.set(key, value); },
    deleteMeta: (key) => { metadata.delete(key); },
  }));
}

export function transaction(dedupeKey: string) {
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
