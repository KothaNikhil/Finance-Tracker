import { axisCardKey } from '../analytics/card-activity';
import type { NormalizedTxn } from './types';

const CARD_PAYMENT = /\b(?:credit[\s-]*card\s+(?:bill|payment|repayment|pmt|autopay)|card\s+bill\s+payment|(?:bill\s+)?payment\s+(?:of|to|for)\b.*\bcredit[\s-]*card)\b/i;
const PAYMENT_ADJUSTMENT = /\b(?:fee|fees|charges?|insurance|protection|refund|reversal)\b/i;
const AXIS_CARD_NUMBER = /\baxis\b.*\bcredit[\s-]*card(?:\s+(?:bill|payment|repayment|pmt))*\s*[:#-]?\s*(?:[x*•-]+\s*)?(\d{4})(?!\d)(?:\s|$|[/,;])/i;

export function canSetImportCardPayment(txn: NormalizedTxn): boolean {
  return txn.paise > 0 && txn.source !== 'cc' && txn.transferRole == null &&
    (txn.direction === 'out' || (txn.direction === 'self' && txn.originalDirection === 'out'));
}

function project(txn: NormalizedTxn, isPayment: boolean): NormalizedTxn {
  if (!isPayment) {
    return txn.originalDirection === 'out'
      ? { ...txn, direction: 'out', originalDirection: null, cardPaymentDestination: null }
      : txn;
  }
  const last4 = AXIS_CARD_NUMBER.exec(txn.rawDetails)?.[1];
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
  return project(txn, txn.cardPaymentOverride ?? (
    (txn.source === 'bank' || txn.source === 'paytm' || txn.source === 'phonepe' || txn.source === 'gpay') &&
    CARD_PAYMENT.test(txn.rawDetails) && !PAYMENT_ADJUSTMENT.test(txn.rawDetails)
  ));
}

/** Keep a preview choice so the same decision can be applied on save. */
export function setImportCardPayment(txn: NormalizedTxn, isPayment: boolean): NormalizedTxn {
  if (!canSetImportCardPayment(txn)) return txn;
  return project({ ...txn, cardPaymentOverride: isPayment }, isPayment);
}
