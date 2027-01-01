import { act, fireEvent, render } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Alert } from 'react-native';

import type { TxnFilter } from '@/core/analytics';
import { cardActivityOptions, cardScope } from '@/core/analytics/card-activity';

import ActivityScreen from '../reports';

const mockCards = cardActivityOptions(['Axis Credit Card •1234', 'Axis Credit Card •4321']);
const mockListFilter = jest.fn();
const mockTotalsFilter = jest.fn();
const mockShare = jest.fn(async (_filter: TxnFilter, fileName: string) => ({ shared: true, fileName }));

jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/hooks/use-card-activity-options', () => ({
  useCardActivityOptions: () => ({ options: mockCards, retry: jest.fn() }),
}));
jest.mock('@/hooks/use-reference-data', () => ({
  useCategoryIndex: () => ({ categories: [], byId: new Map() }),
  useLists: () => ({ people: [] }),
}));
jest.mock('@/hooks/use-lending', () => ({ useLoans: () => ({ active: [], closed: [] }) }));
jest.mock('@/hooks/use-transaction-detail', () => ({
  useTransactionDetail: () => ({ openTxn: jest.fn() }),
}));
jest.mock('@/hooks/use-analytics', () => ({
  useDimensions: () => ({ years: [], months: [], accounts: [] }),
  usePeriodTotals: (filter: TxnFilter) => {
    mockTotalsFilter(filter);
    return { spentPaise: 200_000, receivedPaise: 900_000, refundPaise: 50_000, netSpentPaise: 150_000 };
  },
  useSummary: () => ({ reviewCount: 0, retry: jest.fn() }),
  useReportsBreakdowns: () => ({
    merchants: [], accounts: [], people: [], cashback: { count: 0, totalPaise: 0 },
  }),
}));
jest.mock('@/hooks/use-transactions', () => ({
  useTransactionCount: () => ({ count: 10, retry: jest.fn() }),
  useTransactionList: (filter: TxnFilter) => {
    mockListFilter(filter);
    const count = filter.card ? (filter.card.includePayments ? 5 : 4) : 10;
    return { rows: [], count, loading: false, hasMore: false, retry: jest.fn() };
  },
}));
jest.mock('@/components/transaction-list', () => ({
  TransactionList: ({ ListHeaderComponent }: { ListHeaderComponent: ReactNode }) => ListHeaderComponent,
}));
jest.mock('@/components/bottom-sheet', () => ({
  BottomSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? children : null,
}));
jest.mock('@/components/suggest-categories-sheet', () => {
  const { Button: MockButton } = jest.requireActual('@/components/button');
  return { SuggestCategoriesSheet: ({ onReview }: { onReview: () => void }) => <MockButton label="Review suggestions" onPress={onReview} /> };
});
jest.mock('@/services/export', () => ({
  shareFilteredToExcel: (filter: TxnFilter, fileName: string) => mockShare(filter, fileName),
}));

it('uses the same card mode for the list, gross totals, count, and Excel export', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const screen = await render(<ActivityScreen />);
    expect(screen.getByText('₹9,000.00')).toBeTruthy();
    expect(screen.getByText('10 results')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Credit card: All accounts' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Axis Credit Card •1234' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));

    const card = cardScope(mockCards[0], true);
    expect(mockListFilter).toHaveBeenLastCalledWith({ card });
    expect(mockTotalsFilter).toHaveBeenLastCalledWith({ card });
    expect(screen.getByText('₹2,000.00')).toBeTruthy();
    expect(screen.getByText('₹500.00')).toBeTruthy();
    expect(screen.queryByText('₹9,000.00')).toBeNull();
    expect(screen.queryByText('Net spent')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Show breakdowns' }));
    expect(screen.getByText('Net spent')).toBeTruthy();
    expect(screen.getByText('₹1,500.00')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Hide breakdowns' }));
    expect(screen.queryByText('Net spent')).toBeNull();
    expect(screen.getByText('5 results')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'All related activity', selected: true })).toBeTruthy();

    const share = async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Export filtered transactions' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
      const buttons = alert.mock.calls.at(-1)?.[2] ?? [];
      const shareButton = buttons.find((button) => button.text === 'Share…');
      expect(shareButton?.onPress).toBeDefined();
      await act(async () => shareButton?.onPress?.());
    };

    await share();
    expect(mockShare).toHaveBeenLastCalledWith({ card }, 'Finance-Tracker');

    await fireEvent.press(screen.getByRole('tab', { name: 'Card statement only' }));
    const statementScope = { card: { ...card, includePayments: false } };
    expect(mockListFilter).toHaveBeenLastCalledWith(statementScope);
    expect(mockTotalsFilter).toHaveBeenLastCalledWith(statementScope);
    expect(screen.getByText('4 results')).toBeTruthy();
    await share();
    expect(mockShare).toHaveBeenLastCalledWith(statementScope, 'Finance-Tracker');
  } finally {
    alert.mockRestore();
  }
});

it('shows everything that needs review after an AI run', async () => {
  const screen = await render(<ActivityScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Suggest categories' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Review suggestions' }));
  expect(mockListFilter).toHaveBeenLastCalledWith({ needsReview: true });
  expect(screen.queryByRole('button', { name: 'Review suggestions' })).toBeNull();
});
