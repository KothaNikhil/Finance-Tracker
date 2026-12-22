import { classifyImportCardPayment, setImportCardPayment, shareCardPaymentEvidence } from '../card-payments';
import type { NormalizedTxn } from '../types';

function row(over: Partial<NormalizedTxn> = {}): NormalizedTxn {
  return {
    isoDate: '2026-01-02', time: null, paise: 50_000, direction: 'out', kind: 'paid', counterpartyName: 'Axis Bank',
    counterpartyVpa: null, accountName: null, rawDetails: 'Paid to Axis Bank', rawTag: null, remarks: null,
    sourceRef: null, orderId: null, source: 'paytm', dedupeKey: 'ref:1', ...over,
  };
}

const clear = row({ source: 'bank', rawDetails: 'AXIS CREDIT CARD PAYMENT XX1234' });

describe('shareCardPaymentEvidence', () => {
  it('lets the row being saved use the other file\'s description and card number', () => {
    const [shared] = shareCardPaymentEvidence([row()], [clear]);

    expect(classifyImportCardPayment(shared)).toMatchObject({
      direction: 'self', originalDirection: 'out', cardPaymentDestination: 'axis:1234',
      rawDetails: 'Paid to Axis Bank', source: 'paytm',
    });
  });

  it.each<[string, NormalizedTxn]>([
    ['a different amount', { ...clear, paise: 60_000 }],
    ['a different reference', { ...clear, dedupeKey: 'ref:2' }],
    ['a card statement row', { ...clear, source: 'cc' }],
    ['a fee, not a payment', { ...clear, rawDetails: 'Credit card payment protection fee' }],
  ])('ignores %s', (_name, twin) => {
    const [shared] = shareCardPaymentEvidence([row()], [twin]);

    expect(classifyImportCardPayment(shared).direction).toBe('out');
  });

  it('never overrides the choice made on the preview', () => {
    const [shared] = shareCardPaymentEvidence([setImportCardPayment(row(), false)], [clear]);

    expect(classifyImportCardPayment(shared).direction).toBe('out');
  });

  it('does not turn a credit into a payment', () => {
    const [shared] = shareCardPaymentEvidence([row({ direction: 'in' })], [clear]);

    expect(classifyImportCardPayment(shared).direction).toBe('in');
  });
});
