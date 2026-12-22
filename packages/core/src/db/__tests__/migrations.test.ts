import { DatabaseSync } from 'node:sqlite';

import {
  CURRENT_SCHEMA_VERSION,
  migrateSchema,
  UnsupportedSchemaVersionError,
  type MigrationDatabase,
} from '../migrations';

function createDatabase(initialVersion: number): {
  adapter: MigrationDatabase;
  executed: string[];
  getVersion: () => number;
} {
  let version = initialVersion;
  const executed: string[] = [];
  return {
    adapter: {
      execute(sql) {
        executed.push(sql);
        const nextVersion = sql.match(/^PRAGMA user_version = (\d+);$/)?.[1];
        if (nextVersion) version = Number(nextVersion);
      },
      all<T>(sql) {
        if (sql === 'PRAGMA user_version;') {
          return [{ user_version: version }] as T[];
        }
        return [] as T[];
      },
    },
    executed,
    getVersion: () => version,
  };
}

describe('migrateSchema', () => {
  it('creates the schema and records its version for a fresh database', () => {
    const database = createDatabase(0);

    migrateSchema(database.adapter);

    expect(database.getVersion()).toBe(CURRENT_SCHEMA_VERSION);
    expect(database.executed).toContain(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    expect(database.executed).toContain(
      'ALTER TABLE transactions ADD COLUMN transfer_role TEXT;',
    );
    expect(database.executed).toContain('ALTER TABLE imports ADD COLUMN batch_key TEXT;');
    expect(database.executed).toContain('CREATE INDEX IF NOT EXISTS idx_imports_batch ON imports(batch_key);');
  });

  it('adds card fields without changing transaction history or existing links', () => {
    const sqlite = new DatabaseSync(':memory:');
    const adapter: MigrationDatabase = {
      execute: (sql) => sqlite.exec(sql),
      all: <T>(sql: string) => sqlite.prepare(sql).all() as T[],
    };
    try {
      migrateSchema(adapter);
      sqlite.exec(`
        ALTER TABLE transactions DROP COLUMN card_payment_destination;
        ALTER TABLE transactions DROP COLUMN card_credit_label;
        PRAGMA user_version = 2;
        INSERT INTO transactions (iso_date, paise, direction, kind, transfer_role, linked_import_id,
          is_refund, source, dedupe_key, created_at)
        VALUES ('2026-07-01', 100, 'out', 'billpay', 'cc_payment', 7, 0, 'bank', 'bank', '2026-07-01'),
          ('2026-07-01', 100, 'in', 'refund', null, null, 1, 'cc', 'cc', '2026-07-01');
      `);

      migrateSchema(adapter);
      migrateSchema(adapter);

      expect(adapter.all(`
        SELECT direction, linked_import_id, transfer_role, is_refund, card_payment_destination, card_credit_label
        FROM transactions ORDER BY id
      `)).toEqual([
        { direction: 'out', linked_import_id: 7, transfer_role: 'cc_payment', is_refund: 0, card_payment_destination: null, card_credit_label: null },
        { direction: 'in', linked_import_id: null, transfer_role: null, is_refund: 1, card_payment_destination: null, card_credit_label: null },
      ]);
    } finally {
      sqlite.close();
    }
  });

  it('rejects a database created by a newer app before changing it', () => {
    const database = createDatabase(CURRENT_SCHEMA_VERSION + 1);

    expect(() => migrateSchema(database.adapter)).toThrow(UnsupportedSchemaVersionError);
    expect(database.executed).toEqual([]);
  });
});
