/**
 * The user's AI choices on this device: provider, one key per provider, and the accepted warning.
 * Each app passes its own on-device storage. Keys are never written to the database, so they cannot
 * reach Drive, backups or exports.
 */

import {
  AI_PROVIDERS, AI_PROVIDER_IDS, DEFAULT_AI_PROVIDER, isAiProviderId, type AiProvider, type AiProviderId,
} from './providers';

/** Names are limited to letters, digits, '.', '-' and '_', which every storage here accepts. */
const PROVIDER_NAME = 'finance-tracker.ai.provider';
const API_KEY_PREFIX = 'finance-tracker.ai.key.';
/** Holds the provider whose warning was accepted. */
const CONSENT_NAME = 'finance-tracker.ai.consent';
/** Holds the account the keys belong to. */
const OWNER_NAME = 'finance-tracker.ai.owner';
const NO_CONSENT = '';

/** API keys are plain printable characters. Anything else is a bad paste and cannot be sent. */
const VALID_API_KEY = /^[\x21-\x7e]+$/;
const KEY_HINT_LENGTH = 4;

export interface AiSettingsStorage {
  get(name: string): string | null;
  set(name: string, value: string): void;
  /** The phone's secure storage can only delete asynchronously. */
  remove(name: string): void | Promise<void>;
}

export function createAiSettings(storage: AiSettingsStorage) {
  const getAiProvider = (): AiProvider => {
    const value = storage.get(PROVIDER_NAME);
    return AI_PROVIDERS[isAiProviderId(value) ? value : DEFAULT_AI_PROVIDER];
  };

  const getAiKey = (id: AiProviderId): string | null => storage.get(API_KEY_PREFIX + id);

  const deleteAiKey = async (id: AiProviderId): Promise<void> => {
    await storage.remove(API_KEY_PREFIX + id);
  };

  /** On sign-out: leave no key and no accepted warning for the next person on this device. */
  const clearAiSecrets = async (): Promise<void> => {
    storage.set(CONSENT_NAME, NO_CONSENT);
    await Promise.all(AI_PROVIDER_IDS.map(deleteAiKey));
  };

  return {
    getAiProvider,
    getAiKey,
    deleteAiKey,
    clearAiSecrets,

    /** The user picked a provider. A real change clears the "I understand" tick, so it is asked again. */
    setAiProvider(id: AiProviderId): void {
      if (getAiProvider().id === id) return;
      storage.set(CONSENT_NAME, NO_CONSENT);
      storage.set(PROVIDER_NAME, id);
    },

    /** Enough of a saved key to recognise it, or null when none is saved. */
    getAiKeyHint(id: AiProviderId): string | null {
      const key = getAiKey(id);
      return key && `…${key.slice(-KEY_HINT_LENGTH)}`;
    },

    saveAiKey(id: AiProviderId, value: string): void {
      const key = value.trim();
      if (!VALID_API_KEY.test(key)) throw new Error('That does not look like an API key. Copy it again, without spaces.');
      storage.set(API_KEY_PREFIX + id, key);
    },

    hasAiConsent: (id: AiProviderId): boolean => storage.get(CONSENT_NAME) === id,

    setAiConsent(id: AiProviderId, accepted: boolean): void {
      storage.set(CONSENT_NAME, accepted ? id : NO_CONSENT);
    },

    /**
     * Call when an account signs in. Keys left by another account are deleted first. This also covers
     * an iPhone, where keys can outlive deleting and reinstalling the app.
     */
    async claimAiSecrets(accountId: string): Promise<void> {
      if (storage.get(OWNER_NAME) === accountId) return;
      await clearAiSecrets();
      storage.set(OWNER_NAME, accountId);
    },
  };
}
