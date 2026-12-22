import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { CURRENT_SCHEMA_VERSION, migrateSchema, UnsupportedSchemaVersionError } from '@/core/db/migrations';

import { restoreFromBytes } from '../backup';

/** The part of expo-sqlite that restore uses, backed by a real SQLite engine. */
function expoLike(database: DatabaseSync) {
  return {
    execSync: (sql: string) => database.exec(sql),
    runSync: (sql: string, ...params: (string | number | null)[]) => database.prepare(sql).run(...params),
    getAllSync: (sql: string) => database.prepare(sql).all(),
    withTransactionSync: (work: () => void) => {
      database.exec('BEGIN');
      try {
        work();
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    closeSync: () => database.close(),
  };
}

let mockDirectory: string;
let mockLive: ReturnType<typeof expoLike>;
const mockSetDataUpdatedAt = jest.fn();

async function mockDeserialize(bytes: Uint8Array) {
  const path = join(mockDirectory, 'source.db');
  writeFileSync(path, bytes);
  return expoLike(new DatabaseSync(path));
}
jest.mock('expo-sqlite', () => ({ deserializeDatabaseAsync: (bytes: Uint8Array) => mockDeserialize(bytes) }));
jest.mock('../database', () => ({ getSqlite: () => mockLive }));
jest.mock('../repository', () => ({ setDataUpdatedAt: (...args: unknown[]) => mockSetDataUpdatedAt(...args) }));

function migrated(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  migrateSchema({
    execute: (sql) => database.exec(sql),
    all: <T>(sql: string) => database.prepare(sql).all() as T[],
  });
  return database;
}

function insertPayment(database: DatabaseSync, key: string) {
  database.exec(`INSERT INTO transactions (iso_date, paise, direction, original_direction, kind, source, dedupe_key,
    created_at, card_payment_destination, card_credit_label, card_payment_undecided)
    VALUES ('2026-07-01', 50000, 'self', 'out', 'paid', 'bank', '${key}', '2026-07-01', 'axis:1234', 'Cashback', 1)`);
}

function backupBytes(change: (database: DatabaseSync) => void): Uint8Array {
  const path = join(mockDirectory, 'backup.db');
  const database = migrated(path);
  insertPayment(database, 'from-backup');
  change(database);
  database.close();
  const bytes = new Uint8Array(readFileSync(path));
  rmSync(path);
  return bytes;
}

const liveRows = () => mockLive.getAllSync(
  'SELECT dedupe_key, card_payment_destination, card_credit_label, card_payment_undecided FROM transactions',
);

describe('restoreFromBytes', () => {
  let live: DatabaseSync;

  beforeEach(() => {
    mockDirectory = mkdtempSync(join(tmpdir(), 'restore-'));
    live = migrated(':memory:');
    insertPayment(live, 'on-this-phone');
    mockLive = expoLike(live);
    mockSetDataUpdatedAt.mockClear();
  });

  afterEach(() => {
    live.close();
    rmSync(mockDirectory, { recursive: true, force: true });
  });

  it('refuses a file from a newer app and leaves this phone untouched', async () => {
    const before = liveRows();
    const newer = backupBytes((database) => database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1}`));

    await expect(restoreFromBytes(newer)).rejects.toThrow(UnsupportedSchemaVersionError);

    expect(liveRows()).toEqual(before);
    expect(mockSetDataUpdatedAt).not.toHaveBeenCalled();
  });

  it('copies the card fields from a current backup', async () => {
    await restoreFromBytes(backupBytes(() => {}));

    expect(liveRows()).toEqual([{
      dedupe_key: 'from-backup', card_payment_destination: 'axis:1234', card_credit_label: 'Cashback',
      card_payment_undecided: 1,
    }]);
  });

  it('still restores a backup made before the card fields existed', async () => {
    const older = backupBytes((database) => database.exec(`
      ALTER TABLE transactions DROP COLUMN card_payment_destination;
      ALTER TABLE transactions DROP COLUMN card_credit_label;
      ALTER TABLE transactions DROP COLUMN card_payment_undecided;
      PRAGMA user_version = 2;
    `));

    await restoreFromBytes(older);

    expect(liveRows()).toEqual([{
      dedupe_key: 'from-backup', card_payment_destination: null, card_credit_label: null, card_payment_undecided: 0,
    }]);
  });
});
