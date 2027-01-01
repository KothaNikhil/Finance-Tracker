import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { act, render } from '@testing-library/react-native';

import { clearAiSecrets, getAiKey, saveAiKey } from '@/services/ai-settings';

import { AuthProvider } from '../use-auth';

let mockAuthChange: (session: Session | null, event: AuthChangeEvent) => void;

jest.mock('expo-linking', () => ({
  getInitialURL: async () => null,
  addEventListener: () => ({ remove: () => {} }),
}));
jest.mock('@/services/auth/config', () => ({ DEV_BYPASS_LOGIN: false, isSupabaseConfigured: () => true }));
jest.mock('@/services/db/database', () => ({ setActiveDbAccount: jest.fn() }));
jest.mock('@/services/auth/auth', () => ({
  completeSignInFromUrl: jest.fn(),
  getCurrentSession: async () => null,
  onAuthChange: (callback: typeof mockAuthChange) => {
    mockAuthChange = callback;
    return () => {};
  },
}));

const sessionOf = (id: string) => ({ user: { id } }) as Session;
const emit = (session: Session | null, event: AuthChangeEvent) => act(async () => mockAuthChange(session, event));

beforeEach(clearAiSecrets);

it('deletes AI keys on sign-out, but not when the session is only unavailable', async () => {
  await render(<AuthProvider>{null}</AuthProvider>);
  await emit(sessionOf('asha'), 'SIGNED_IN');
  saveAiKey('groq', 'gsk_1');

  await emit(null, 'INITIAL_SESSION');
  await emit(sessionOf('asha'), 'TOKEN_REFRESHED');
  expect(getAiKey('groq')).toBe('gsk_1');

  await emit(null, 'SIGNED_OUT');
  expect(getAiKey('groq')).toBeNull();
});

it('deletes AI keys when another account signs in', async () => {
  await render(<AuthProvider>{null}</AuthProvider>);
  await emit(sessionOf('asha'), 'SIGNED_IN');
  saveAiKey('groq', 'gsk_1');
  await emit(sessionOf('ravi'), 'SIGNED_IN');
  expect(getAiKey('groq')).toBeNull();
});
