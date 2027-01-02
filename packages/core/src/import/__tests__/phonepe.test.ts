import { IMPORT_ADAPTERS } from '../formats';
import { buildDedupeKey, indexKnownTxns, type KnownTxns } from '../dedupe';
import { runImport } from '../pipeline';
import { parseXlsxBytes } from '../xlsx';

const HEADER = 'Date,Time,Transaction Details,Transaction ID,UTR,Transaction Type,Credit/debit instrument,Amount';
const FOOTER = [
  '',
  'This is an automatically generated statement. Customer(s) are requested to report, within a week, any errors, omissions, etc.',
  'Disclaimer : Do not share your PIN, OTP, password, card number, or CVV with anyone, ever, at all.',
];

const ID = 'T2610310000000000000001';
const UTR = '600000000001';

interface Row {
  date?: string; time?: string; details?: string; id?: string; utr?: string; type?: string; instrument?: string; amount?: string;
}

function line(row: Row): string {
  return [
    row.date ?? 'Oct 31, 2026', row.time ?? '09:05 pm', row.details ?? 'Paid to Corner Store', row.id ?? ID,
    row.utr ?? UTR, row.type ?? 'DEBIT', row.instrument ?? 'Paid by XXXXXX1234', row.amount ?? '250',
  ].map((cell) => `"${cell}"`).join(',');
}

function importCsv(rows: Row[], known?: KnownTxns) {
  const csv = ['Transaction Statement for 9000000000', 'Duration,"01 Oct, 2026 - 31 Oct, 2026"', '', HEADER, ...rows.map(line), ...FOOTER].join('\n');
  return runImport(parseXlsxBytes(new Uint8Array(Buffer.from(csv, 'utf8'))), IMPORT_ADAPTERS, known);
}

const only = (row: Row) => importCsv([row]).parsed[0];

describe('phonepeAdapter', () => {
  it('is detected from the CSV and skips the title lines and legal text', () => {
    const preview = importCsv([{}, { id: 'NB26103100000000000000002', utr: '600000000002', type: 'CREDIT', amount: '40' }]);
    expect(preview).toMatchObject({ source: 'phonepe', totalRows: 2, totalDebitPaise: 25_000, totalCreditPaise: 4_000 });
    expect(preview.parsed).toHaveLength(2);
    expect(preview.errors).toHaveLength(0);
  });

  it('reads a payment', () => {
    expect(only({ details: 'Paid to  Corner   Store', amount: '1,250.50' })).toMatchObject({
      isoDate: '2026-10-31', time: '21:05:00', paise: 125_050, direction: 'out', ledgerSide: 'debit', kind: 'paid',
      counterpartyName: 'Corner Store', accountName: 'Account ••1234', sourceRef: UTR, orderId: ID, dedupeKey: `ref:${UTR}`,
    });
  });

  it('reads money received', () => {
    expect(only({ details: 'Received from ******9876', type: 'CREDIT', instrument: 'Credited to XXXXXXXXXXXX4321' })).toMatchObject({
      direction: 'in', ledgerSide: 'credit', kind: 'received', counterpartyName: '******9876', accountName: 'Account ••4321',
    });
  });

  it('keeps the full wording as the name when there is no payee', () => {
    expect(only({ details: 'Mobile recharged 9000000001' })).toMatchObject({ kind: 'recharge', counterpartyName: 'Mobile recharged 9000000001' });
    expect(only({ details: 'Something new' })).toMatchObject({ kind: 'other', counterpartyName: 'Something new' });
  });

  it('keeps non-English names readable', () => {
    expect(only({ details: 'Paid to Café चाय' }).counterpartyName).toBe('Café चाय');
  });

  it('skips a payment already saved from a bank or Paytm file with the same UTR', () => {
    const bankRow = { ...only({}), orderId: null, rawDetails: 'UPI/P2M/600000000001', accountName: 'Axis Bank' };
    const preview = importCsv([{}], indexKnownTxns([{ ...bankRow, dedupeKey: buildDedupeKey(bankRow) }]));
    expect(preview.newTxns).toHaveLength(0);
    expect(preview.duplicates).toHaveLength(1);
  });

  it('does not merge rows whose UTR was damaged by Excel', () => {
    const preview = importCsv([{ utr: '6E+11' }, { id: 'T2610310000000000000002', utr: '6E+11' }]);
    expect(preview.newTxns.map((txn) => txn.dedupeKey)).toEqual([`order:${ID}`, 'order:T2610310000000000000002']);
  });

  it.each([
    ['date', { date: '10/31/26' }],
    ['time', { time: '21:05' }],
    ['type', { type: 'PENDING' }],
    ['amount', { amount: '' }],
  ])('reports a row with an unreadable %s instead of dropping it', (_name, row) => {
    const preview = importCsv([row]);
    expect(preview.parsed).toHaveLength(0);
    expect(preview.errors).toHaveLength(1);
  });
});
