import { countablePaise } from '@finance-tracker/core/analytics/analytics';
import { activityDirection } from '@finance-tracker/core/analytics/card-activity';
import type { TransactionRow } from '@finance-tracker/core/db/schema';
import { isTransferRole, type LoanPart } from '@finance-tracker/core/lending/roles';

type LoanSlice = { part: LoanPart | null; paise: number };

export function groupActivityLoanSlices(rows: readonly { txnId: number; part: string | null; paise: number }[]) {
  const grouped = new Map<number, LoanSlice[]>();
  for (const { txnId, part, paise } of rows) {
    const slices = grouped.get(txnId) ?? [];
    slices.push({ part: part === 'principal' || part === 'repayment' || part === 'interest' ? part : null, paise });
    grouped.set(txnId, slices);
  }
  return grouped;
}

export function countableActivityPaise(row: TransactionRow, slices?: readonly LoanSlice[]): number {
  return countablePaise({
    ...row,
    direction: activityDirection(row),
    transferRole: isTransferRole(row.transferRole) ? row.transferRole : null,
    loanAllocations: slices,
  });
}
