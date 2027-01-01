import { fireEvent, render } from '@testing-library/react-native';

import { AI_PROVIDERS } from '@/core/ai/providers';
import { clearAiSecrets, getAiKey, getAiProvider, hasAiConsent, setAiConsent, setAiProvider } from '@/services/ai-settings';

import { AiSettingsPanel } from '../ai-settings-panel';

jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/components/external-link', () => {
  const { Text: MockText } = jest.requireActual('react-native');
  return { ExternalLink: MockText };
});

beforeEach(async () => {
  await clearAiSecrets();
  setAiProvider('groq');
});

it('saves one key per provider, shows only its end, and deletes it', async () => {
  const screen = await render(<AiSettingsPanel />);
  await fireEvent.changeText(screen.getByLabelText('Groq key'), 'two words');
  await fireEvent.press(screen.getByRole('button', { name: 'Save Groq key' }));
  expect(screen.getByText(/does not look like an API key/)).toBeTruthy();

  await fireEvent.changeText(screen.getByLabelText('Groq key'), 'gsk_test1234');
  await fireEvent.press(screen.getByRole('button', { name: 'Save Groq key' }));
  expect(screen.getByText('Key saved, ends in …1234')).toBeTruthy();
  expect(screen.queryByText(/gsk_test/)).toBeNull();
  expect(screen.getByLabelText('Gemini key')).toHaveProp('secureTextEntry', true);

  await fireEvent.press(screen.getByRole('button', { name: 'Delete Groq key' }));
  expect(getAiKey('groq')).toBeNull();
  expect(screen.getByLabelText('Groq key')).toBeTruthy();
});

it('shows the Gemini warning, and asks for it again after a provider change', async () => {
  const screen = await render(<AiSettingsPanel />);
  expect(screen.getByText(/Data Controls/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: 'Gemini (free)' }));
  expect(screen.getByText(AI_PROVIDERS.gemini.consentWarning ?? '')).toBeTruthy();
  setAiConsent('gemini', true);
  await fireEvent.press(screen.getByRole('tab', { name: 'Groq (free)' }));
  await fireEvent.press(screen.getByRole('tab', { name: 'Gemini (free)' }));
  expect(getAiProvider().id).toBe('gemini');
  expect(hasAiConsent('gemini')).toBe(false);
});
