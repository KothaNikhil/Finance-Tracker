import { indexKnownTxns, partitionDuplicates, type KnownTxn } from '../dedupe';
import type { NormalizedTxn } from '../types';

const KEY = 'ref:633700000001';

const row = (over: Partial<NormalizedTxn> = {}): NormalizedTxn => ({
  isoDate: '2026-12-03', time: null, paise: 59_905, direction: 'out', kind: 'paid',
  counterpartyName: 'IRCTC Ticketing', counterpartyVpa: null, accountName: 'Axis Bank - 15',
  rawDetails: 'Paid to IRCTC Ticketing', rawTag: null, remarks: null,
  sourceRef: '633700000001', orderId: null, source: 'paytm', dedupeKey: KEY, ...over,
});

const payment = row();
const refund = row({
  isoDate: '2026-12-04', direction: 'in', kind: 'received', counterpartyName: 'Paytm', rawDetails: 'Received from Paytm',
});
const inBankFile = (txn: NormalizedTxn) => row({ ...txn, source: 'bank', accountName: 'Axis Bank' });

const keysOf = (rows: readonly { dedupeKey: string }[]) => rows.map((txn) => txn.dedupeKey);
const split = (incoming: NormalizedTxn[], stored: readonly KnownTxn[] = []) =>
  partitionDuplicates(incoming, indexKnownTxns(stored));

describe('a payment and a refund with the same reference', () => {
  it.each([
    ['newest first', [refund, payment], [KEY, `${KEY}:out`]],
    ['oldest first', [payment, refund], [KEY, `${KEY}:in`]],
  ])('are both new: %s', (_name, rows, keys) => {
    const result = split(rows);
    expect(keysOf(result.unique)).toEqual(keys);
    expect(result.duplicates).toEqual([]);
  });

  it.each([
    ['the same file', [refund, payment]],
    ['the same rows in the other order', [payment, refund]],
    ['the bank file of the same account', [inBankFile(payment), inBankFile(refund)]],
  ])('are both duplicates, each of its own row, when %s is imported later', (_name, rows) => {
    const stored = split([refund, payment]).unique;
    const result = split(rows, stored);
    expect(result.unique).toEqual([]);
    for (const duplicate of result.duplicates) {
      expect(stored.find((txn) => txn.dedupeKey === duplicate.dedupeKey)?.direction).toBe(duplicate.direction);
    }
  });

  it('still skips a payment listed twice', () => {
    const result = split([refund, payment, payment]);
    expect(result.unique).toHaveLength(2);
    expect(keysOf(result.duplicates)).toEqual([`${KEY}:out`]);
  });

  it.each([
    ['the same account', inBankFile(payment)],
    ['a payment later marked as a self-transfer', { ...payment, direction: 'self', originalDirection: 'out' }],
  ])('keeps a refund that arrives in a later file: %s', (_name, stored) => {
    expect(keysOf(split([refund], [stored]).unique)).toEqual([`${KEY}:in`]);
  });

  it('trusts refund wording when the two files name the account differently', () => {
    const phonePeRefund = row({ direction: 'in', kind: 'refund', source: 'phonepe', accountName: 'Account ••1234' });
    expect(split([phonePeRefund], [inBankFile(payment)]).unique).toHaveLength(1);
  });
});

describe('one movement seen from two sides', () => {
  const debit = row({ source: 'bank', accountName: 'Axis Bank' });

  it('merges a transfer between two own accounts', () => {
    const credit = row({ source: 'bank', accountName: 'Karur Vysya Bank', direction: 'in', kind: 'received' });
    expect(split([credit], [debit]).unique).toEqual([]);
  });

  it('merges legs marked as self-transfers', () => {
    const leg = row({ source: 'bank', accountName: 'State Bank of India', direction: 'self', kind: 'self' });
    expect(split([leg], [{ ...debit, direction: 'self', kind: 'self' }]).unique).toEqual([]);
  });
});
