import { activityDirection } from '@/core/analytics/card-activity';
import type { TransactionRow } from '@/core/db/schema';

/** How the payment on an old bill link compares with that statement's amount due. */
export function reconcileCardBill(statementDuePaise: number | null, linkedPaymentPaise: number) {
  const differencePaise = statementDuePaise == null ? null : linkedPaymentPaise - statementDuePaise;
  return { statementDuePaise, linkedPaymentPaise, differencePaise, matched: differencePaise === 0 };
}

/** Purchases and credits on a statement. Payment entries are transfers, so they stay out of the net. */
export function summarizeCardStatementActivity(items: TransactionRow[]) {
  const visible = items.filter((item) => activityDirection(item) !== 'self');
  const purchases = visible.filter((item) => item.direction === 'out');
  const credits = visible.filter((item) => item.direction === 'in');
  const total = (rows: TransactionRow[]) => rows.reduce((sum, row) => sum + row.paise, 0);
  return {
    items: visible,
    purchaseCount: purchases.length,
    creditCount: credits.length,
    netPaise: total(purchases) - total(credits),
  };
}
