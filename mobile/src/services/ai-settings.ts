/**
 * AI choices for this phone only, kept in its secure storage (iOS Keychain, Android Keystore).
 * Signing out deletes the keys: see `use-auth.tsx`.
 */

import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { createAiSettings } from '@/core/ai/settings';

/** The browser preview of this app has no secure storage. Use the website there instead. */
export const AI_SUPPORTED = Platform.OS !== 'web';

/** Keys are never copied to another phone by a device backup. */
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

function readItem(name: string): string | null {
  try {
    return SecureStore.getItem(name, STORE_OPTIONS);
  } catch (error) {
    // The phone can no longer decrypt it. Showing "no key saved" lets the user paste it again.
    console.warn('Could not read a saved AI setting', error);
    return null;
  }
}

export const {
  getAiProvider, setAiProvider, getAiKey, getAiKeyHint, saveAiKey, deleteAiKey, hasAiConsent, setAiConsent, clearAiSecrets,
  claimAiSecrets,
} = createAiSettings({
  get: readItem,
  set: (name, value) => SecureStore.setItem(name, value, STORE_OPTIONS),
  remove: (name) => SecureStore.deleteItemAsync(name, STORE_OPTIONS),
});
