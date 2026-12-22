import type { Direction } from '../domain/money';

export const CARD_CREDIT_LABELS = ['Received', 'Refund', 'Cashback'] as const;
export type CardCreditLabel = (typeof CARD_CREDIT_LABELS)[number];

type CardActivityRow = {
  direction: string;
  source?: string;
  accountName?: string | null;
  originalDirection?: string | null;
  transferRole?: string | null;
  linkedImportId?: number | null;
  loanId?: number | null;
  isRefund?: boolean;
  cardCreditLabel?: CardCreditLabel | null;
  cardPaymentDestination?: string | null;
};

/** Payment rows from old databases retain their stored directions and exclusion roles. */
export function activityDirection(row: CardActivityRow): Direction {
  if (row.transferRole === 'cc_payment_received' || row.transferRole === 'cc_payment' || row.linkedImportId != null) {
    return 'self';
  }
  return row.direction as Direction;
}

export function cardCreditLabel(row: CardActivityRow): CardCreditLabel | null {
  // An old, explicitly unticked refund flag is a counting choice; don't silently change it.
  return row.source === 'cc' && activityDirection(row) === 'in' && row.isRefund !== false
    ? row.cardCreditLabel ?? 'Received'
    : null;
}

export function cardActivityLabel(row: CardActivityRow): 'Spent' | 'Self-transfer' | CardCreditLabel | null {
  const direction = activityDirection(row);
  if (direction === 'self' && (row.source === 'cc' || row.cardPaymentDestination != null ||
    row.transferRole === 'cc_payment' || row.linkedImportId != null)) return 'Self-transfer';
  if (row.source === 'cc' && direction === 'out') return 'Spent';
  return cardCreditLabel(row);
}

export function canSetCardPaymentDestination(row: CardActivityRow): boolean {
  return row.direction === 'self' && row.originalDirection !== 'in' && row.source !== 'cc' &&
    row.linkedImportId == null && row.loanId == null && row.transferRole == null;
}

export interface CardActivityScope {
  key: string;
  statementAccounts: string[];
  includePayments: boolean;
}

type CardActivityOption = Omit<CardActivityScope, 'includePayments'> & { label: string };

// Axis is the only supported credit-card statement issuer today. Keep its identity independent of
// the statement batch and the card product's display name.
const AXIS_CARD_KEY = /^axis:(\d{4})$/;
const AXIS_ACCOUNT = /^axis\b.*[•*x]\s*(\d{4})$/i;
const ACCOUNT_PREFIX = 'account:';

export function axisCardKey(last4: string): string {
  return `axis:${last4}`;
}

function cardAccountKey(accountName: string): string {
  const last4 = AXIS_ACCOUNT.exec(accountName)?.[1];
  return last4 ? axisCardKey(last4) : `${ACCOUNT_PREFIX}${accountName}`;
}

export function cardActivityOptions(accountNames: readonly (string | null)[]): CardActivityOption[] {
  const accounts = [...new Set(accountNames)].filter((account): account is string => !!account);
  const keyCounts = new Map<string, number>();
  for (const account of accounts) {
    const key = cardAccountKey(account);
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
  }
  // Two known cards can share a last four. Don't assign a text-only payment to either one.
  return accounts.map((account) => {
    const key = cardAccountKey(account);
    return {
      key: keyCounts.get(key) === 1 ? key : `${ACCOUNT_PREFIX}${account}`,
      label: account,
      statementAccounts: [account],
    };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

export function cardPaymentDestinationLabel(
  key: string | null | undefined,
  options: readonly CardActivityOption[] = [],
): string | null {
  if (!key) return null;
  const known = options.find((option) => option.key === key);
  if (known) return known.label;
  const last4 = AXIS_CARD_KEY.exec(key)?.[1];
  return last4 ? `Axis Credit Card ••${last4}` : key.startsWith(ACCOUNT_PREFIX) ? key.slice(ACCOUNT_PREFIX.length) : null;
}

/** One card across imports. A legacy link is only read to identify the destination. */
export function matchesCardActivity(row: CardActivityRow, card: CardActivityScope, legacyAccountName = ''): boolean {
  if (row.source === 'cc') return row.accountName != null && card.statementAccounts.includes(row.accountName);
  return card.includePayments && (
    (row.direction === 'self' && row.cardPaymentDestination === card.key) ||
    (row.linkedImportId != null && card.statementAccounts.includes(legacyAccountName))
  );
}
