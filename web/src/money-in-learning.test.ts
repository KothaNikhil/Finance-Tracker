import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';
import { addCategory, getAllTransactions, saveTransactions, setTransactionCategory } from '@finance-tracker/core/db/repository';
import { categoryRules } from '@finance-tracker/core/db/schema';
import type { FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { createDatabase, transaction, useDatabase } from './test-database';

const received = (key: string, over = {}) => ({
  ...transaction(key), direction: 'in' as const, kind: 'received' as const, counterpartyName: 'Ramesh', rawDetails: 'Received from Ramesh', ...over,
});
const sent = (key: string, over = {}) => ({
  ...transaction(key), kind: 'sent' as const, counterpartyName: 'Ramesh', rawDetails: 'Sent to Ramesh', ...over,
});

describe('learning from money in', () => {
  let raw: SqlJsDatabase;
  let db: FinanceDatabase;

  beforeEach(async () => {
    ({ raw, db } = await createDatabase());
    useDatabase(db);
  });

  afterEach(() => raw.close());

  const byKey = (key: string) => getAllTransactions().find((row) => row.dedupeKey === key)!;

  it('files later money from the same person, and leaves payments to them alone', () => {
    const gift = addCategory('Gift');
    saveTransactions([received('first')]);
    setTransactionCategory(byKey('first').id, gift, null);
    saveTransactions([received('second'), sent('payment')]);

    expect(byKey('second').categoryId).toBe(gift);
    expect(byKey('payment').categoryId).toBeNull();
    expect(db.select().from(categoryRules).all().map((rule) => rule.matcherType)).toEqual(['in_merchant']);
  });

  it('learns a short note on money in, for money in only', () => {
    const rent = addCategory('Rent share');
    saveTransactions([received('first', { remarks: 'flat share' })]);
    setTransactionCategory(byKey('first').id, rent, null);
    saveTransactions([
      received('second', { counterpartyName: 'Suresh', remarks: 'flat share' }),
      sent('payment', { counterpartyName: 'Suresh', remarks: 'flat share' }),
    ]);

    expect(byKey('second').categoryId).toBe(rent);
    expect(byKey('payment').categoryId).toBeNull();
  });
});
