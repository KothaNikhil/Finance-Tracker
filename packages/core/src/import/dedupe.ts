/**
 * Duplicate detection. Statements overlap all the time (e.g. a "May" export and an
 * "Apr–Jul" export both contain May), so every import must skip transactions we already have.
 *
 * The strongest id wins: the UPI reference number, then the Order ID, then a composite of
 * date + time + amount + counterparty. This mirrors what a human would eyeball as "the same".
 *
 * A refund can carry the reference number of the payment it returns. Those are two movements of
 * money, so the second one to arrive gets its own key: see {@link partitionDuplicates}.
 */

import { compactName } from './adapters/bank-common';
import type { NormalizedTxn } from './types';

/** Fields needed to compute a dedupe key (a subset of NormalizedTxn). */
export type DedupeInput = Pick<
  NormalizedTxn,
  | 'sourceRef'
  | 'orderId'
  | 'isoDate'
  | 'time'
  | 'paise'
  | 'direction'
  | 'counterpartyVpa'
  | 'counterpartyName'
  | 'rawDetails'
>;

/** Build the stable key used to tell whether two rows are the same transaction. */
export function buildDedupeKey(txn: DedupeInput): string {
  if (txn.sourceRef && txn.sourceRef.trim() !== '') {
    return `ref:${txn.sourceRef.trim()}`;
  }
  if (txn.orderId && txn.orderId.trim() !== '') {
    return `order:${txn.orderId.trim()}`;
  }
  // No reference number (bank charges/interest/ACH, or a Paytm row without a ref). Fall back to a
  // composite. The full narration is included so two same-day, same-amount rows to the same payee
  // (which banks CAN have, with no time to separate them) aren't wrongly merged into one. Within a
  // single source the narration is byte-identical across re-exports, so this never blocks dedupe.
  const who = (txn.counterpartyVpa || txn.counterpartyName || '').trim().toLowerCase();
  const details = (txn.rawDetails ?? '').trim().toLowerCase();
  return `c:${txn.isoDate}|${txn.time ?? ''}|${txn.paise}|${txn.direction}|${who}|${details}`;
}

/** What identifies a known row. Stored rows and freshly parsed ones both fit. */
export interface KnownTxn {
  dedupeKey: string;
  direction: string;
  /** Side before the row was marked a self-transfer, when it was. */
  originalDirection?: string | null;
  kind: string;
  accountName: string | null;
}

export type KnownTxns = ReadonlyMap<string, KnownTxn>;

export function indexKnownTxns(rows: readonly KnownTxn[]): Map<string, KnownTxn> {
  return new Map(rows.map((row) => [row.dedupeKey, row]));
}

const sideOf = (txn: KnownTxn): string => txn.originalDirection ?? txn.direction;

/** Paytm adds account digits to the bank's name: "Axis Bank - 15" is the bank file's "Axis Bank". */
function isSameAccount(a: string | null, b: string | null): boolean {
  const first = compactName(a);
  const second = compactName(b);
  if (first === '' || second === '') return first === second;
  return first.startsWith(second) || second.startsWith(first);
}

/**
 * True when two rows sharing a reference are a payment and its refund. Opposite sides alone are not
 * enough: a transfer between two of the user's own accounts also shows as out in one and in in the
 * other, and that is one movement.
 */
function isPaymentAndRefund(a: KnownTxn, b: KnownTxn): boolean {
  const sides = [sideOf(a), sideOf(b)];
  if (!sides.includes('in') || !sides.includes('out')) return false;
  return a.kind === 'refund' || b.kind === 'refund' || isSameAccount(a.accountName, b.accountName);
}

export interface PartitionResult {
  /** Transactions not seen before (and not repeated within this batch). */
  unique: NormalizedTxn[];
  /** Transactions skipped because they already exist or repeat within this batch. */
  duplicates: NormalizedTxn[];
}

/**
 * Split an incoming batch into brand-new transactions vs duplicates.
 * `existing` holds the rows already stored in the database, by dedupe key.
 *
 * The first of a payment and its refund keeps the plain key, and the other gets the key plus its
 * side. Files list them in either order, so the key with the side is always looked up first.
 */
export function partitionDuplicates(
  incoming: NormalizedTxn[],
  existing: KnownTxns = new Map(),
): PartitionResult {
  const seen = new Map<string, KnownTxn>(existing);
  const unique: NormalizedTxn[] = [];
  const duplicates: NormalizedTxn[] = [];

  for (const txn of incoming) {
    const sideKey = `${txn.dedupeKey}:${txn.direction}`;
    const match = seen.get(txn.dedupeKey);
    if (seen.has(sideKey)) {
      duplicates.push({ ...txn, dedupeKey: sideKey });
    } else if (match && !isPaymentAndRefund(match, txn)) {
      duplicates.push(txn);
    } else {
      const fresh = match ? { ...txn, dedupeKey: sideKey } : txn;
      seen.set(fresh.dedupeKey, fresh);
      unique.push(fresh);
    }
  }

  return { unique, duplicates };
}
