import { act, render } from '@testing-library/react-native';

import { EditSessionOverlay } from '../edit-session-ui';

const PILL_TEXT = 'Offline changes saved to Drive';
const PILL_MS = 3_000;

let mockSavedAfterOffline: number | null = null;

jest.mock('expo-symbols', () => ({
  SymbolView: () => null,
}));

jest.mock('@/hooks/use-theme', () => ({
  useTheme: () => new Proxy({}, { get: () => '#000000' }),
}));

jest.mock('@/services/drive', () => ({
  stayViewOnly: jest.fn(),
  takeOverEditing: jest.fn(),
  useEditSession: () => ({ mode: 'editing', reason: null, holder: null }),
  useSyncHealth: () => ({ offline: false, pendingChanges: false, savedAfterOffline: mockSavedAfterOffline, firstDownload: false }),
}));

describe('offline saved pill', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockSavedAfterOffline = null;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows for each save after being offline, then hides after a few seconds', async () => {
    const screen = await render(<EditSessionOverlay />);
    expect(screen.queryByText(PILL_TEXT)).toBeNull();

    mockSavedAfterOffline = 1_000;
    await screen.rerender(<EditSessionOverlay />);
    expect(screen.getByText(PILL_TEXT)).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(PILL_MS);
    });
    expect(screen.queryByText(PILL_TEXT)).toBeNull();

    mockSavedAfterOffline = 2_000;
    await screen.rerender(<EditSessionOverlay />);
    expect(screen.getByText(PILL_TEXT)).toBeTruthy();
  });
});
