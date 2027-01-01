/**
 * PhonePe UPI statement adapter (`.csv` export).
 *
 * Layout: a title line and a "Duration" line, a blank line, then a table:
 *   Date (Oct 31, 2026) | Time (09:05 pm) | Transaction Details | Transaction ID | UTR |
 *   Transaction Type (DEBIT/CREDIT) | Credit/debit instrument (Paid by XXXXXX1234) | Amount
 * followed by a few lines of legal text. Amounts carry no sign: the type column gives the side.
 */

import { parseMonthNameDate, parseTwelveHourTime } from '../../domain/date';
import { parseBankAmount } from '../../domain/money';
import { buildDedupeKey } from '../dedupe';
import type { LedgerSide, NormalizedTxn, RawRow, SheetLike, SourceAdapter, TxnKind } from '../types';
import { field, findHeaderIndex, isRefNumber, keyedRowsBelow } from './bank-common';

const HEADER_TOKENS = ['transaction details', 'transaction id', 'utr', 'transaction type', 'instrument'];
const TRANSACTION_ID = /^[A-Z]+\d{6,}$/i;
const INSTRUMENT_VERB = /^(?:paid by|credited to|debited from)\s+/i;
const MASKED_ACCOUNT = /^[X*]+(\d{4})$/i;

const DETAIL_RULES: readonly { re: RegExp; kind: TxnKind }[] = [
  { re: /^Paid to\s+/i, kind: 'paid' },
  { re: /^Received from\s+/i, kind: 'received' },
  { re: /^Refund from\s+/i, kind: 'refund' },
];
const RECHARGE = /^Mobile recharged\b/i;

function parseDetails(details: string): { kind: TxnKind; counterpartyName: string | null } {
  for (const { re, kind } of DETAIL_RULES) {
    if (re.test(details)) return { kind, counterpartyName: details.replace(re, '') || null };
  }
  // The rest of a recharge line is only a phone number, so the full wording is the clearer name.
  return { kind: RECHARGE.test(details) ? 'recharge' : 'other', counterpartyName: details || null };
}

/** "Paid by XXXXXX1234" → "Account ••1234". PhonePe never names the bank. */
function accountLabel(instrument: string): string | null {
  const account = instrument.replace(INSTRUMENT_VERB, '').trim();
  const last4 = MASKED_ACCOUNT.exec(account)?.[1];
  return last4 ? `Account ••${last4}` : account || null;
}

function parseSide(type: string, rowNumber: number): Exclude<LedgerSide, null> {
  const side = type.toLowerCase();
  if (side === 'debit' || side === 'credit') return side;
  throw new Error(`Row ${rowNumber}: unknown transaction type "${type}"`);
}

export const phonepeAdapter: SourceAdapter = {
  source: 'phonepe',

  detect(sheets: SheetLike[]): boolean {
    return sheets.some((s) => findHeaderIndex(s.matrix, HEADER_TOKENS) !== -1);
  },

  selectSheet(sheets: SheetLike[]): SheetLike {
    const sheet = sheets.find((s) => findHeaderIndex(s.matrix, HEADER_TOKENS) !== -1);
    if (!sheet) throw new Error('PhonePe import: could not find the statement header row');
    return sheet;
  },

  rows(sheet: SheetLike): RawRow[] {
    const headerIdx = findHeaderIndex(sheet.matrix, HEADER_TOKENS);
    // Matching on the id, not the date, keeps a row with an unreadable date visible as an error.
    return keyedRowsBelow(sheet.matrix, headerIdx, (cells) => TRANSACTION_ID.test(field(cells, 'transaction id')));
  },

  normalize(row: RawRow): NormalizedTxn {
    const { cells, rowNumber } = row;
    const details = field(cells, 'transaction details').replace(/\s+/g, ' ');
    const utr = field(cells, 'utr');
    const ledgerSide = parseSide(field(cells, 'transaction type'), rowNumber);

    const base = {
      isoDate: parseMonthNameDate(field(cells, 'date')),
      time: parseTwelveHourTime(field(cells, 'time')),
      paise: parseBankAmount(field(cells, 'amount')),
      direction: ledgerSide === 'debit' ? ('out' as const) : ('in' as const),
      ...parseDetails(details),
      counterpartyVpa: null,
      accountName: accountLabel(field(cells, 'instrument')),
      rawDetails: details,
      rawTag: null,
      remarks: null,
      // Excel can rewrite a long UTR as "6.1E+11", which many rows would share. Use the id then.
      sourceRef: isRefNumber(utr) ? utr : null,
      orderId: field(cells, 'transaction id'),
      source: 'phonepe' as const,
      ledgerSide,
    };
    return { ...base, dedupeKey: buildDedupeKey(base) };
  },
};
