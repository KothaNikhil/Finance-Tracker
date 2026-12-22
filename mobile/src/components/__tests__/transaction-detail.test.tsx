import { fireEvent, render } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import { cardActivityOptions } from '@/core/analytics/card-activity';
import type { ImportRow, TransactionRow } from '@/core/db/schema';

import { CardBillSheet } from '../card-bill-sheet';
import { TransactionDetail, type TransactionDetailProps } from '../transaction-detail';

jest.mock('expo-symbols', () => ({
  SymbolView: () => null,
}));

let mockViewOnly = false;
jest.mock('@/services/drive/edit-session', () => ({
  ...jest.requireActual('@/services/drive/edit-session'),
  useViewOnly: () => mockViewOnly,
}));
afterEach(() => {
  mockViewOnly = false;
});

jest.mock('@/components/bottom-sheet', () => {
  const { View: MockView } = jest.requireActual('react-native');
  return {
    BottomSheet: ({
      visible,
      children,
      heightFraction,
      onClose,
    }: {
      visible: boolean;
      children: ReactNode;
      heightFraction?: number;
      onClose: () => void;
    }) =>
      visible ? (
        <MockView
          testID="bottom-sheet"
          sheetHeightFraction={heightFraction}
          sheetClosable={typeof onClose === 'function'}
        >
          {children}
        </MockView>
      ) : null,
  };
});

jest.mock('@/hooks/use-theme', () => ({
  useTheme: () => ({
    text: '#142321',
    textSecondary: '#64726E',
    background: '#F5F7F6',
    backgroundElement: '#FFFFFF',
    backgroundSelected: '#E7EFEC',
    border: '#DDE5E2',
    borderStrong: '#C7D3CF',
    accent: '#0F766E',
    accentMuted: '#DFF1ED',
    onAccent: '#FFFFFF',
    spend: '#D14D47',
    spendMuted: '#FBE9E7',
    income: '#247B58',
    incomeMuted: '#E4F3EB',
    review: '#B66A00',
    reviewMuted: '#FFF2D8',
    onReview: '#2C1B00',
    overlay: 'rgba(8, 18, 16, 0.48)',
    shadow: '#0B1714',
    skeleton: '#DCE6E2',
    focus: '#0F766E',
  }),
}));

const txn = (patch: Partial<TransactionRow> = {}): TransactionRow =>
  ({
    id: 501,
    isoDate: '2025-08-31',
    time: '18:29:40',
    paise: 200_000,
    direction: 'out',
    kind: 'paid',
    categoryId: 4,
    subcategoryId: null,
    paymentModeId: null,
    personId: null,
    counterpartyName: 'KOTHA NIKHITA',
    counterpartyVpa: null,
    accountName: null,
    originalDirection: null,
    transferRole: null,
    loanId: null,
    importId: null,
    linkedImportId: null,
    cardCreditLabel: null,
    cardPaymentDestination: null,
    rawDetails: 'UPI transfer',
    rawTag: null,
    remarks: null,
    note: null,
    isRefund: false,
    source: 'paytm',
    sourceRef: null,
    orderId: null,
    dedupeKey: 'txn-501',
    autoCategorized: true,
    needsReview: false,
    createdAt: '2025-08-31T13:00:00.000Z',
    ...patch,
  }) as TransactionRow;

/** A hand-entered "Lent" row: no merchant, and `raw_details` at its NOT NULL DEFAULT ''. */
const lendingTxn = (patch: Partial<TransactionRow> = {}): TransactionRow =>
  txn({
    counterpartyName: null,
    rawDetails: '',
    categoryId: null,
    autoCategorized: false,
    source: 'manual',
    transferRole: 'lent',
    personId: 1,
    loanId: 1,
    ...patch,
  });

const handlers = () => ({
  onClose: jest.fn(),
  onChangeCategory: jest.fn(),
  onRemoveCategory: jest.fn(),
  onAccept: jest.fn(),
  onManageMoneyLent: jest.fn(),
  onOpenLinkedStatement: jest.fn(),
  onSetCardCreditLabel: jest.fn(),
  onSetCardPaymentDestination: jest.fn(),
  onRetryCards: jest.fn(),
  onSaveNote: jest.fn(),
  onRecategorize: jest.fn(),
  onSetRefund: jest.fn(),
  onSetSelfTransfer: jest.fn(),
  onDelete: jest.fn(),
});

const baseProps: Omit<TransactionDetailProps, keyof ReturnType<typeof handlers> | 'txn'> = {
  visible: true,
  categoryLabel: '🏥 Medicine & Health',
  paymentModeName: null,
  personName: null,
  provenance: null,
  moneyLent: null,
  linkedStatement: null,
  cards: cardActivityOptions(['Axis Credit Card •1234', 'Axis Credit Card •4321']),
};

describe('TransactionDetail card activity', () => {
  const credit = txn({
    source: 'cc',
    direction: 'in',
    isRefund: true,
    rawDetails: 'REWARD ADJUSTMENT',
  });

  it('starts card credits at Received and saves only the label', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={credit} {...actions} />);
    expect(screen.getByRole('tab', { name: 'Received', selected: true })).toBeTruthy();
    expect(screen.getByText('REWARD ADJUSTMENT')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reduces spending', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Self-transfer', selected: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Money Lent', selected: false })).toBeTruthy();

    await fireEvent.press(screen.getByRole('tab', { name: 'Refund' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('tab', { name: 'Received', selected: true })).toBeTruthy();

    await fireEvent.press(screen.getByRole('tab', { name: 'Cashback' }));
    expect(actions.onSetCardCreditLabel).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save label' }));
    expect(actions.onSetCardCreditLabel).toHaveBeenCalledWith('Cashback');
    expect(actions.onSetRefund).not.toHaveBeenCalled();
    expect(actions.onManageMoneyLent).not.toHaveBeenCalled();
  });

  it('lets a card credit be counted differently, as before labels existed', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={credit} {...actions} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Reduces spending' }));
    expect(actions.onSetRefund).toHaveBeenCalledWith(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Self-transfer' }));
    expect(actions.onSetSelfTransfer).toHaveBeenCalledWith(true);
  });

  it.each(['card purchase', 'card credit'])('can undo a %s marked as a self-transfer by hand', async (kind) => {
    const actions = handlers();
    const originalDirection = kind === 'card purchase' ? 'out' : 'in';
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ source: 'cc', direction: 'self', originalDirection })}
        {...actions}
      />,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Self-transfer', selected: true }));
    expect(actions.onSetSelfTransfer).toHaveBeenCalledWith(false);
  });

  it('keeps loan details and controls on a card credit that is part of a loan', async () => {
    const actions = handlers();
    const linked = {
      label: 'One loan · Asha · Trip',
      detailLines: ['Received · ₹2,000.00'],
      excluded: true,
      countablePaise: 0,
    };
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={{ ...credit, loanId: 1, transferRole: 'repaid_to_me' }}
        moneyLent={linked}
        {...actions}
      />,
    );

    expect(screen.getByRole('tab', { name: 'Received', selected: true })).toBeTruthy();
    expect(screen.getByText(/This credit is part of a loan/)).toBeTruthy();
    expect(screen.queryByText(/lower net spending/)).toBeNull();
    expect(screen.queryByText('Offsets spending')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reduces spending' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Money Lent', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: `Manage Money Lent: ${linked.label}` }));
    await fireEvent.press(screen.getByRole('tab', { name: 'Details' }));
    await fireEvent.press(screen.getByRole('button', { name: `Manage Money Lent: ${linked.label}` }));
    expect(actions.onManageMoneyLent).toHaveBeenCalledTimes(2);
  });

  it('compares the linked payment with the amount due on an old bill link', async () => {
    const sheet = (paymentPaise: number, totalDuePaise: number | null) => (
      <CardBillSheet
        visible
        statement={{ id: 7, sourceLabel: 'August statement', totalDuePaise } as ImportRow}
        items={[txn({ id: 1, source: 'cc', paise: 90_000 }), { ...credit, id: 2, paise: 15_000 }]}
        paymentPaise={paymentPaise}
        loading={false}
        error={false}
        onRetry={jest.fn()}
        onPressItem={jest.fn()}
        onClose={jest.fn()}
      />
    );
    const screen = await render(sheet(80_000, 100_000));
    expect(screen.getByText('₹1,000.00')).toBeTruthy();
    expect(screen.getByText('₹800.00')).toBeTruthy();
    expect(screen.getByText('−₹200.00')).toBeTruthy();
    expect(screen.getByText('Payment is ₹200.00 below the statement due')).toBeTruthy();
    expect(screen.getByText('1 purchase · 1 credit · Itemised net ₹750.00')).toBeTruthy();

    await screen.rerender(sheet(120_000, 100_000));
    expect(screen.getByText('+₹200.00')).toBeTruthy();
    expect(screen.getByText('Payment is ₹200.00 above the statement due')).toBeTruthy();

    await screen.rerender(sheet(100_000, 100_000));
    expect(screen.getByText('Payment matches statement due')).toBeTruthy();

    await screen.rerender(sheet(100_000, null));
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByText('Statement due is unavailable')).toBeTruthy();
  });

  it('shows an automatic card number match as the selected destination', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ source: 'bank', direction: 'self', originalDirection: 'out', cardPaymentDestination: 'axis:1234' })}
        {...actions}
      />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Destination card: Axis Credit Card •1234' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Axis Credit Card •1234', selected: true }));
    expect(actions.onSetCardPaymentDestination).not.toHaveBeenCalled();
  });

  it('shows the card-side payment as a self-transfer without counting controls', async () => {
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={{ ...credit, transferRole: 'cc_payment_received', isRefund: false, rawDetails: 'PAYMENT RECEIVED' }}
        {...handlers()}
      />,
    );
    expect(screen.getByText('Self-transfer · 31 Aug 2025 · 6:29 PM')).toBeTruthy();
    expect(screen.getByText('PAYMENT RECEIVED')).toBeTruthy();
    expect(screen.getByText('Excluded from spent, received and net spent')).toBeTruthy();
    expect(screen.queryByLabelText('How this transaction is counted')).toBeNull();
    expect(screen.queryByLabelText('Card credit label')).toBeNull();
  });

  it('shows a known bank and card, and can correct or clear the destination', async () => {
    const actions = handlers();
    const payment = txn({
      source: 'bank',
      direction: 'self',
      originalDirection: 'out',
      accountName: 'SBI Savings •6789',
      cardPaymentDestination: 'axis:1234',
    });
    const screen = await render(<TransactionDetail {...baseProps} txn={payment} {...actions} />);
    expect(screen.getByText('SBI Savings •6789')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Money Lent' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Self-transfer', selected: true })).toBeTruthy();

    const destination = screen.getByRole('button', { name: 'Destination card: Axis Credit Card •1234' });
    await fireEvent.press(destination);
    await fireEvent.press(screen.getByRole('button', { name: 'Axis Credit Card •4321' }));
    expect(actions.onSetCardPaymentDestination).toHaveBeenLastCalledWith('account:Axis Credit Card •4321');

    await fireEvent.press(destination);
    await fireEvent.press(screen.getByRole('button', { name: 'Unknown card' }));
    expect(actions.onSetCardPaymentDestination).toHaveBeenLastCalledWith(null);
  });

  it('only offers destination editing after a bank debit is marked as a self-transfer', async () => {
    const actions = handlers();
    const debit = txn({ source: 'bank', direction: 'out' });
    const screen = await render(<TransactionDetail {...baseProps} txn={debit} {...actions} />);
    expect(screen.queryByRole('button', { name: /Destination card/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Card bill|suggested statement/i })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Self-transfer' }));
    expect(actions.onSetSelfTransfer).toHaveBeenCalledWith(true);
    await screen.rerender(
      <TransactionDetail {...baseProps} txn={{ ...debit, direction: 'self', originalDirection: 'out' }} {...actions} />,
    );
    expect(screen.getByRole('button', { name: 'Destination card: Unknown card' })).toBeTruthy();
  });

  it('keeps old links visible without an unlink action', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ source: 'bank', linkedImportId: 12, transferRole: 'cc_payment' })}
        {...actions}
      />,
    );
    expect(screen.getByText('Self-transfer · 31 Aug 2025 · 6:29 PM')).toBeTruthy();
    expect(screen.queryByLabelText('How this transaction is counted')).toBeNull();
    await fireEvent.press(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByText('PREVIOUSLY LINKED CARD STATEMENT')).toBeTruthy();
    expect(screen.getByText('Import batch #12')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'View linked statement' }));
    expect(actions.onOpenLinkedStatement).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /unlink/i })).toBeNull();
  });

  it('lets users browse and open past statement items without editing the old link', async () => {
    mockViewOnly = true;
    const onPressItem = jest.fn();
    const purchase = txn({ id: 1, source: 'cc', counterpartyName: 'TrailSupply' });
    const screen = await render(
      <CardBillSheet
        visible
        statement={null}
        items={[
          purchase,
          { ...credit, id: 2, counterpartyName: 'Adjustment' },
          { ...credit, id: 3, transferRole: 'cc_payment_received', counterpartyName: 'PAYMENT RECEIVED' },
          ...Array.from({ length: 5 }, (_, i) => txn({ id: i + 4, source: 'cc', counterpartyName: `Purchase ${i}` })),
        ]}
        paymentPaise={0}
        loading={false}
        error={false}
        onRetry={jest.fn()}
        onPressItem={onPressItem}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getByText('Linked card statement')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Adjustment.*Received/ })).toBeTruthy();
    expect(screen.queryByText('PAYMENT RECEIVED')).toBeNull();
    expect(screen.queryByRole('button', { name: /unlink|amount match/i })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'View all 7 statement items' }));
    await fireEvent.press(screen.getByRole('button', { name: /Purchase 4.*Spent/ }));
    expect(onPressItem).toHaveBeenCalledWith(8);
  });

  it('shows the saved label and destination without edits in view-only mode', async () => {
    mockViewOnly = true;
    const actions = handlers();
    const screen = await render(
      <TransactionDetail {...baseProps} txn={{ ...credit, cardCreditLabel: 'Cashback' }} {...actions} />,
    );
    expect(screen.getByRole('tab', { name: 'Cashback', selected: true, disabled: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save label' })).toBeNull();
    await screen.rerender(
      <TransactionDetail
        {...baseProps}
        txn={txn({ source: 'bank', direction: 'self', originalDirection: 'out', cardPaymentDestination: 'axis:4321' })}
        {...actions}
      />,
    );
    expect(screen.getByText('Axis Credit Card •4321')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Destination card/ })).toBeNull();
    expect(actions.onSetCardCreditLabel).not.toHaveBeenCalled();
    expect(actions.onSetCardPaymentDestination).not.toHaveBeenCalled();
  });
});

describe('TransactionDetail category row', () => {
  it('opens the picker from the row itself instead of a separate Change button', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={txn()} {...actions} />);

    const row = screen.getByRole('button', { name: 'Category: 🏥 Medicine & Health' });
    expect(row).toHaveProp(
      'accessibilityHint',
      'Choose a category or create a new category or subcategory',
    );
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();

    await fireEvent.press(row);
    expect(actions.onChangeCategory).toHaveBeenCalledTimes(1);
    expect(actions.onRemoveCategory).not.toHaveBeenCalled();
    expect(actions.onRecategorize).not.toHaveBeenCalled();
  });

  it('fires Remove and Re-categorize without also opening the picker', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={txn()} {...actions} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Remove category' }));
    expect(actions.onRemoveCategory).toHaveBeenCalledTimes(1);
    expect(actions.onChangeCategory).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Re-categorize' }));
    expect(actions.onRecategorize).toHaveBeenCalledTimes(1);
    expect(actions.onChangeCategory).not.toHaveBeenCalled();
  });

  it('accepts a review from Looks right without also opening the picker', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail {...baseProps} txn={txn({ needsReview: true })} {...actions} />,
    );

    expect(screen.getByText('Needs review')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Looks right' }));
    expect(actions.onAccept).toHaveBeenCalledTimes(1);
    expect(actions.onChangeCategory).not.toHaveBeenCalled();
  });

  it('drops Remove when the transaction is uncategorized but keeps the row and re-categorize', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        categoryLabel={null}
        txn={txn({ categoryId: null, autoCategorized: false })}
        {...actions}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Remove category' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Re-categorize' })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Category: Uncategorized' }));
    expect(actions.onChangeCategory).toHaveBeenCalledTimes(1);
  });
});

describe('TransactionDetail imported metadata', () => {
  it('keeps the Paytm tag out of Overview and shows it with the provenance fields', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ rawTag: 'Medical', remarks: 'Powder' })}
        {...actions}
      />,
    );

    expect(screen.queryByText('Paytm tag')).toBeNull();
    expect(screen.queryByText('Medical')).toBeNull();
    expect(screen.getByText('Imported remarks')).toBeTruthy();
    expect(screen.getByText('Powder')).toBeTruthy();

    await fireEvent.press(screen.getByRole('tab', { name: 'Details' }));

    expect(screen.getByText('Raw Paytm tag')).toBeTruthy();
    expect(screen.getByText('Medical')).toBeTruthy();
  });
});

const textStyle = (node: { props: { style?: StyleProp<TextStyle> } }): TextStyle =>
  StyleSheet.flatten(node.props.style) ?? {};

describe('TransactionDetail header hierarchy', () => {
  it('separates the header with size and colour, never weight', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={txn()} {...actions} />);

    const title = textStyle(screen.getByText('KOTHA NIKHITA'));
    const amount = textStyle(screen.getByText('−₹2,000.00'));
    const meta = textStyle(screen.getByText('Money out · 31 Aug 2025 · 6:29 PM'));
    const sectionLabel = textStyle(screen.getByText('CATEGORY'));

    [title, amount, meta, sectionLabel].forEach((style) => {
      expect(Number(style.fontWeight)).toBeLessThanOrEqual(500);
    });

    expect(amount.fontSize).toBeGreaterThan(title.fontSize ?? 0);
    expect(title.fontSize).toBeGreaterThan(meta.fontSize ?? 0);
    expect(sectionLabel.fontSize).toBeLessThan(meta.fontSize ?? 0);

    expect(amount.color).toBe('#D14D47');
    expect(meta.color).toBe('#64726E');
    expect(title.color).toBe('#142321');
  });

  it('keeps the amount tabular so figures stay column-aligned', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={txn()} {...actions} />);

    expect(textStyle(screen.getByText('−₹2,000.00')).fontVariant).toContain('tabular-nums');
  });
});

describe('TransactionDetail sheet height', () => {
  it('is content-sized so Overview is not padded out to a fraction of the screen', async () => {
    const actions = handlers();
    const screen = await render(<TransactionDetail {...baseProps} txn={txn()} {...actions} />);

    const sheet = screen.getByTestId('bottom-sheet');
    expect(sheet.props.sheetClosable).toBe(true);
    expect(sheet.props.sheetHeightFraction).toBeUndefined();
  });
});

describe('TransactionDetail header', () => {
  it('keeps the full amount beside a truncating merchant name, with one meta line below', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ counterpartyName: 'KOTHA NIKHITA AND A VERY LONG MERCHANT NAME' })}
        {...actions}
      />,
    );

    const name = screen.getByText('KOTHA NIKHITA AND A VERY LONG MERCHANT NAME');
    expect(name).toHaveProp('numberOfLines', 1);

    const amount = screen.getByText('−₹2,000.00');
    expect(amount).toHaveProp('numberOfLines', 1);
    expect(amount).toHaveStyle({ flexShrink: 0 });

    expect(screen.getByText('Money out · 31 Aug 2025 · 6:29 PM')).toBeTruthy();
  });

  it('names an in-app lending row by the identity Activity shows, not the generic word', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={lendingTxn()}
        lendingTitle="Shekhar"
        {...actions}
      />,
    );

    expect(screen.getByText('Shekhar')).toBeTruthy();
    expect(screen.queryByText('Transaction')).toBeNull();
  });

  it('still prefers the merchant of an imported row over any lending identity', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail
        {...baseProps}
        txn={txn({ counterpartyName: 'Zomato', loanId: 1, personId: 1, transferRole: 'lent' })}
        lendingTitle="Shekhar"
        {...actions}
      />,
    );

    expect(screen.getByText('Zomato')).toBeTruthy();
    expect(screen.queryByText('Shekhar')).toBeNull();
  });

  it('keeps the generic fallback when a row has no name and no lending identity', async () => {
    const actions = handlers();
    const screen = await render(
      <TransactionDetail {...baseProps} txn={lendingTxn({ transferRole: null })} {...actions} />,
    );

    expect(screen.getByText('Transaction')).toBeTruthy();
  });
});
