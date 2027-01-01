import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';
import { eq } from 'drizzle-orm';
import { prepareQuestions, type AiAnswer } from '@finance-tracker/core/ai/index';
import {
  acceptAllReviews, acceptTransactionReview, addCategory, addPerson, addSubcategory, attachTransactionToLoan, createLoan, DatabaseReplacedError,
  deleteCategory, deleteTransaction, getAiCandidates, getAllTransactions, getDataUpdatedAt, saveAiSuggestions, saveTransactions,
  setTransactionCategory, setTransactionNote, setTransactionSelfTransfer,
} from '@finance-tracker/core/db/repository';
import { getDb, ReadOnlyError, setReadOnly, type FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { categoryRules, transactions, type TransactionRow } from '@finance-tracker/core/db/schema';
import { createDatabase, transaction, useDatabase } from './test-database';

/** Nothing in these rows matches a built-in rule. */
const paid = (key: string, over = {}) => ({ ...transaction(key), kind: 'other' as const, counterpartyName: `Zqx ${key}`, rawDetails: `Zqx ${key}`, ...over });
const received = (key: string, over = {}) => paid(key, { direction: 'in' as const, kind: 'received' as const, source: 'bank' as const, ...over });

describe('AI suggestions in the database', () => {
  let raw: SqlJsDatabase;
  let db: FinanceDatabase;
  let category: number;
  let subcategory: number;

  beforeEach(async () => {
    ({ raw, db } = await createDatabase());
    useDatabase(db);
    category = addCategory('Hobby');
    subcategory = addSubcategory(category, 'Paint');
  });

  afterEach(() => {
    setReadOnly(false);
    raw.close();
  });

  const byKey = (key: string): TransactionRow => getAllTransactions().find((row) => row.dedupeKey === key)!;
  const candidateKeys = () => {
    const ids = new Set(getAiCandidates().map((row) => row.id));
    return getAllTransactions().filter((row) => ids.has(row.id)).map((row) => row.dedupeKey).sort();
  };
  const answersForAll = (over: Partial<AiAnswer> = {}): AiAnswer[] =>
    prepareQuestions(getAiCandidates()).questions.map((question) => ({ question, categoryId: category, subcategoryId: subcategory, ...over }));

  it('offers money out in review and all uncategorized money in, but no transfers, loans or finished rows', () => {
    saveTransactions(['out', 'accepted', 'sorted', 'self', 'loan'].map((key) => paid(key)).concat(received('in')));
    acceptTransactionReview(byKey('accepted').id);
    setTransactionCategory(byKey('sorted').id, category, null);
    setTransactionSelfTransfer(byKey('self').id, true);
    const loan = createLoan({ personId: addPerson('Asha'), kind: 'lent' });
    attachTransactionToLoan(byKey('loan').id, loan, 'principal');

    expect(byKey('in').needsReview).toBe(false);
    expect(candidateKeys()).toEqual(['in', 'out']);
  });

  it('accepts all guesses, but keeps rows with no category in review so they can still be suggested', () => {
    saveTransactions(['guessed', 'blank', 'self'].map((key) => paid(key)));
    const answers = answersForAll().filter(({ question }) => question.rows.some((row) => row.id === byKey('guessed').id));
    saveAiSuggestions(getDb(), answers);
    db.update(transactions).set({ direction: 'self' }).where(eq(transactions.id, byKey('self').id)).run();

    expect(acceptAllReviews()).toEqual({ accepted: 2, left: 1 });
    expect(['guessed', 'blank', 'self'].map((key) => byKey(key).needsReview)).toEqual([false, true, false]);
    expect(byKey('guessed').categoryId).toBe(category);
    expect(candidateKeys()).toEqual(['blank']);
  });

  it('saves a guess to review without teaching a rule or changing how the row counts', () => {
    saveTransactions([paid('out'), received('in')]);
    const before = ['out', 'in'].map((key) => byKey(key));

    expect(saveAiSuggestions(getDb(), answersForAll())).toBe(2);
    for (const row of before) {
      expect(byKey(row.dedupeKey)).toEqual({
        ...row, categoryId: category, subcategoryId: subcategory, autoCategorized: true, needsReview: true,
      });
    }
    expect(db.select().from(categoryRules).all()).toEqual([]);

    acceptTransactionReview(byKey('in').id);
    expect(db.select().from(categoryRules).all().map((rule) => rule.matcherType)).toEqual(['in_merchant']);
  });

  it('never overwrites a row the user changed or removed during the run', () => {
    saveTransactions(['sorted', 'noted', 'self', 'accepted', 'deleted', 'same'].map((key) => paid(key)));
    const other = addCategory('Other choice');
    const answers = answersForAll();
    setTransactionCategory(byKey('sorted').id, other, null);
    setTransactionNote(byKey('noted').id, 'something new');
    setTransactionSelfTransfer(byKey('self').id, true);
    acceptTransactionReview(byKey('accepted').id);
    deleteTransaction(byKey('deleted').id);

    expect(saveAiSuggestions(getDb(), answers)).toBe(1);
    expect(byKey('sorted').categoryId).toBe(other);
    expect(['noted', 'self', 'accepted'].map((key) => byKey(key).categoryId)).toEqual([null, null, null]);
    expect(byKey('same').categoryId).toBe(category);
  });

  it('skips a category deleted during the run, and a sub-category of another category', () => {
    saveTransactions([paid('out')]);
    const other = addCategory('Other choice');
    expect(saveAiSuggestions(getDb(), answersForAll({ categoryId: other }))).toBe(1);
    expect(byKey('out')).toMatchObject({ categoryId: other, subcategoryId: null });

    saveTransactions([paid('later')]);
    const answers = answersForAll();
    deleteCategory(category);
    const updatedAt = getDataUpdatedAt();
    expect(saveAiSuggestions(getDb(), answers)).toBe(0);
    expect(byKey('later').categoryId).toBeNull();
    expect(getDataUpdatedAt()).toBe(updatedAt);
  });

  it('saves nothing in view only', () => {
    saveTransactions([paid('out')]);
    const answers = answersForAll();
    setReadOnly(true);
    expect(() => saveAiSuggestions(getDb(), answers)).toThrow(ReadOnlyError);
    expect(byKey('out').categoryId).toBeNull();
  });

  it('saves nothing after the data was reloaded', async () => {
    saveTransactions([paid('out')]);
    const answers = answersForAll();
    const opened = getDb();
    const next = await createDatabase();
    useDatabase(next.db);
    saveTransactions([paid('unrelated')]);

    expect(() => saveAiSuggestions(opened, answers)).toThrow(DatabaseReplacedError);
    expect(byKey('unrelated').categoryId).toBeNull();
    next.raw.close();
  });
});
