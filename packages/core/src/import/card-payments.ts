import { axisCardKey } from '../analytics/card-activity';
import type { NormalizedTxn } from './types';

const CARD_PAYMENT = /\b(?:credit[\s-]*card\s+(?:bill|payment|repayment|pmt|autopay)|card\s+bill\s+payment|(?:bill\s+)?payment\s+(?:of|to|for)\b.*\bcredit[\s-]*card)\b/i;
const PAYMENT_ADJUSTMENT = /\b(?:fee|fees|charges?|insurance|protection|refund|reversal)\b/i;
const AXIS_CARD_NUMBER = /\baxis\b.*\bcredit[\s-]*card(?:\s+(?:bill|payment|repayment|pmt))*\s*[:#-]?\s*(?:[x*•-]+\s*)?(\d{4})(?!\d)(?:\s|$|[/,;])/i;
const PAYMENT_SOURCES = new Set(['bank', 'paytm', 'phonepe', 'gpay']);

export function canSetImportCardPayment(txn: NormalizedTxn): boolean {
  return txn.paise > 0 && txn.source !== 'cc' && txn.transferRole == null &&
    (txn.direction === 'out' || (txn.direction === 'self' && txn.originalDirection === 'out'));
}

function descriptions(txn: NormalizedTxn): string[] {
  return [txn.rawDetails, txn.cardPaymentEvidence ?? ''];
}

function namesCardPayment(txn: NormalizedTxn): boolean {
  return PAYMENT_SOURCES.has(txn.source) &&
    descriptions(txn).some((text) => CARD_PAYMENT.test(text) && !PAYMENT_ADJUSTMENT.test(text));
}

function cardNumberIn(txn: NormalizedTxn): string | undefined {
  return descriptions(txn).map((text) => AXIS_CARD_NUMBER.exec(text)?.[1]).find(Boolean);
}

function project(txn: NormalizedTxn, isPayment: boolean): NormalizedTxn {
  if (!isPayment) {
    return txn.originalDirection === 'out'
      ? { ...txn, direction: 'out', originalDirection: null, cardPaymentDestination: null }
      : txn;
  }
  const last4 = cardNumberIn(txn);
  return {
    ...txn,
    direction: 'self',
    originalDirection: 'out',
    cardPaymentDestination: last4 ? axisCardKey(last4) : null,
  };
}

/** Project a bank/UPI row after dedupe. Statement debit/credit and identity are left untouched. */
export function classifyImportCardPayment(txn: NormalizedTxn): NormalizedTxn {
  if (!canSetImportCardPayment(txn)) return txn;
  return project(txn, txn.cardPaymentOverride ?? namesCardPayment(txn));
}

/** Keep a preview choice so the same decision can be applied on save. */
export function setImportCardPayment(txn: NormalizedTxn, isPayment: boolean): NormalizedTxn {
  if (!canSetImportCardPayment(txn)) return txn;
  return project({ ...txn, cardPaymentOverride: isPayment }, isPayment);
}

/**
 * One payment can appear in two files of the same import, described clearly in only one of them.
 * Give the row that will be saved the clearer description, so file order doesn't change the result.
 */
export function shareCardPaymentEvidence(rows: NormalizedTxn[], duplicates: readonly NormalizedTxn[]): NormalizedTxn[] {
  const evidence = new Map<string, NormalizedTxn>();
  for (const twin of duplicates) {
    if (!canSetImportCardPayment(twin) || !namesCardPayment(twin)) continue;
    if (!evidence.has(twin.dedupeKey) || cardNumberIn(twin)) evidence.set(twin.dedupeKey, twin);
  }
  return rows.map((row) => {
    const twin = evidence.get(row.dedupeKey);
    return twin && twin.paise === row.paise && canSetImportCardPayment(row)
      ? { ...row, cardPaymentEvidence: twin.rawDetails }
      : row;
  });
}

export interface StoredCardPayment {
  paise: number;
  direction: string;
  originalDirection: string | null;
  cardPaymentDestination: string | null;
  cardPaymentUndecided: boolean;
}

/** What a later statement row says about a stored payment nobody has decided on, or null. */
export function cardPaymentFromDuplicate(stored: StoredCardPayment, duplicate: NormalizedTxn) {
  if (!stored.cardPaymentUndecided || stored.paise !== duplicate.paise || duplicate.cardPaymentOverride === false) return null;
  const incoming = classifyImportCardPayment(duplicate);
  const isIncomingPayment = incoming.direction === 'self' && incoming.originalDirection === 'out';
  const isStoredPayment = stored.direction === 'self' && stored.originalDirection === 'out';
  if (!isStoredPayment && !(isIncomingPayment && stored.direction === 'out')) return null;
  const destination = stored.cardPaymentDestination ??
    (isIncomingPayment ? incoming.cardPaymentDestination ?? null : null);
  return {
    changesCounting: !isStoredPayment || destination !== stored.cardPaymentDestination,
    values: {
      direction: 'self',
      originalDirection: 'out',
      needsReview: false,
      cardPaymentDestination: destination,
    },
  };
}
