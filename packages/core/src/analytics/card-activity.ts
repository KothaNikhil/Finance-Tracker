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
  /** Stored payment destinations that mean this card. */
  destinationKeys: string[];
  includePayments: boolean;
}

export type CardActivityOption = Omit<CardActivityScope, 'includePayments'> & { label: string };

// Axis is the only supported credit-card statement issuer today. Keep its identity independent of
// the statement batch and the card product's display name.
const AXIS_CARD_KEY = /^axis:(\d{4})$/;
const AXIS_ACCOUNT = /^axis\b.*[•*x]\s*(\d{4})$/i;
// The name the importer falls back to when it can't read the card product from a statement.
const UNNAMED_AXIS_ACCOUNT = /^axis credit card\s*[•*x]+\s*\d{4}$/i;
const ACCOUNT_PREFIX = 'account:';

export function axisCardKey(last4: string): string {
  return `axis:${last4}`;
}

/**
 * One option per card. A chosen card is stored by its statement account name, which stays valid when
 * another card with the same last four appears. A number read from a bank description only matches
 * while exactly one card has it.
 */
export function cardActivityOptions(accountNames: readonly (string | null)[]): CardActivityOption[] {
  const byNumber = new Map<string, string[]>();
  const cards: { accounts: string[]; numberKey: string | null }[] = [];
  for (const account of new Set(accountNames)) {
    if (!account) continue;
    const last4 = AXIS_ACCOUNT.exec(account)?.[1];
    if (!last4) cards.push({ accounts: [account], numberKey: null });
    else byNumber.set(axisCardKey(last4), [...(byNumber.get(axisCardKey(last4)) ?? []), account]);
  }
  for (const [numberKey, accounts] of byNumber) {
    const named = accounts.filter((account) => !UNNAMED_AXIS_ACCOUNT.test(account));
    if (named.length <= 1) {
      // An unnamed statement is the same card as the only named one with its number.
      const unnamed = accounts.filter((account) => UNNAMED_AXIS_ACCOUNT.test(account));
      cards.push({ accounts: [...named, ...unnamed.sort()], numberKey });
    } else {
      cards.push(...accounts.map((account) => ({ accounts: [account], numberKey: null })));
    }
  }
  return cards.map(({ accounts, numberKey }) => ({
    key: `${ACCOUNT_PREFIX}${accounts[0]}`,
    label: accounts[0],
    statementAccounts: accounts,
    destinationKeys: [
      ...accounts.map((account) => `${ACCOUNT_PREFIX}${account}`),
      ...(numberKey ? [numberKey] : []),
    ],
  })).sort((a, b) => a.label.localeCompare(b.label));
}

export function findCardOption(
  destination: string | null | undefined,
  options: readonly CardActivityOption[],
): CardActivityOption | null {
  return (destination && options.find((option) => option.destinationKeys.includes(destination))) || null;
}

export function cardScope(card: CardActivityOption, includePayments: boolean): CardActivityScope {
  return {
    key: card.key,
    statementAccounts: card.statementAccounts,
    destinationKeys: card.destinationKeys,
    includePayments,
  };
}

export function cardPaymentDestinationLabel(
  key: string | null | undefined,
  options: readonly CardActivityOption[] = [],
): string | null {
  if (!key) return null;
  const known = findCardOption(key, options);
  if (known) return known.label;
  const last4 = AXIS_CARD_KEY.exec(key)?.[1];
  return last4 ? `Axis Credit Card ••${last4}` : key.startsWith(ACCOUNT_PREFIX) ? key.slice(ACCOUNT_PREFIX.length) : null;
}

/** One card across imports. A legacy link is only read to identify the destination. */
export function matchesCardActivity(row: CardActivityRow, card: CardActivityScope, legacyAccountName = ''): boolean {
  if (row.source === 'cc') return row.accountName != null && card.statementAccounts.includes(row.accountName);
  return card.includePayments && (
    (row.direction === 'self' && row.cardPaymentDestination != null &&
      card.destinationKeys.includes(row.cardPaymentDestination)) ||
    (row.linkedImportId != null && card.statementAccounts.includes(legacyAccountName))
  );
}
