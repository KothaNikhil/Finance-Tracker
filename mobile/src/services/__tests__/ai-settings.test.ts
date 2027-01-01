import * as SecureStore from 'expo-secure-store';

import { deleteAiKey, getAiKey, getAiKeyHint, saveAiKey } from '../ai-settings';

const THIS_PHONE_ONLY = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

afterEach(() => deleteAiKey('groq'));

it('keeps a key in secure storage that is never moved to another phone', async () => {
  saveAiKey('groq', ' gsk_test1234 ');
  expect(SecureStore.setItem).toHaveBeenCalledWith('finance-tracker.ai.key.groq', 'gsk_test1234', THIS_PHONE_ONLY);
  expect(getAiKeyHint('groq')).toBe('…1234');
  await deleteAiKey('groq');
  expect(getAiKey('groq')).toBeNull();
});

it('treats a key the phone can no longer read as not saved', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.mocked(SecureStore.getItem).mockImplementationOnce(() => {
    throw new Error('Could not decrypt');
  });
  expect(getAiKey('groq')).toBeNull();
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
