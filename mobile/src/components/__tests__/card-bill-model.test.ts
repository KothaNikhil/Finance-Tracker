import type { TransactionRow } from '@/core/db/schema';

import { reconcileCardBill, summarizeCardStatementActivity } from '../card-bill-model';

const transaction = (id: number, direction: 'in' | 'out', paise: number, transferRole: string | null = null) =>
  ({ id, direction, paise, transferRole }) as TransactionRow;

describe('old card bill link details', () => {
  it('compares the linked payment with the statement due', () => {
    expect(reconcileCardBill(1_842_000, 1_842_000)).toEqual({
      statementDuePaise: 1_842_000,
      linkedPaymentPaise: 1_842_000,
      differencePaise: 0,
      matched: true,
    });
    expect(reconcileCardBill(1_842_000, 1_800_000).differencePaise).toBe(-42_000);
    expect(reconcileCardBill(1_842_000, 1_900_000).differencePaise).toBe(58_000);
    expect(reconcileCardBill(null, 1_842_000)).toMatchObject({ differencePaise: null, matched: false });
  });

  it('keeps purchases and credits while excluding both bill-payment entries', () => {
    const result = summarizeCardStatementActivity([
      transaction(1, 'out', 459_900),
      transaction(2, 'out', 92_000),
      transaction(3, 'in', 123_000),
      transaction(4, 'in', 1_842_000, 'cc_payment_received'),
      transaction(5, 'out', 1_842_000, 'cc_payment'),
    ]);

    expect(result.items.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ purchaseCount: 2, creditCount: 1, netPaise: 428_900 });
  });
});
