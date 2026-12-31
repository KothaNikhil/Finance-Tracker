import {
  AI_PROVIDERS, AI_PROVIDER_IDS, DEFAULT_AI_PROVIDER, isAiProviderId, type AiProvider, type AiProviderId,
} from '@finance-tracker/core/ai/providers';

/**
 * AI choices for this browser only. Keys are never written to the database, so they cannot reach
 * Drive, backups or exports. Signing out deletes them.
 */
const PROVIDER_KEY = 'finance-tracker.ai.provider';
const API_KEY_PREFIX = 'finance-tracker.ai.key.';
/** Holds the provider whose warning was accepted. */
const CONSENT_KEY = 'finance-tracker.ai.consent';

/** API keys are plain printable characters. Anything else is a bad paste and cannot be sent. */
const VALID_API_KEY = /^[\x21-\x7e]+$/;
const KEY_HINT_LENGTH = 4;

export function getAiProvider(): AiProvider {
  const value = localStorage.getItem(PROVIDER_KEY);
  return AI_PROVIDERS[isAiProviderId(value) ? value : DEFAULT_AI_PROVIDER];
}

/** The user picked a provider. A real change clears the "I understand" tick, so it is asked again. */
export function setAiProvider(id: AiProviderId): void {
  if (getAiProvider().id === id) return;
  localStorage.setItem(PROVIDER_KEY, id);
  localStorage.removeItem(CONSENT_KEY);
}

export function getAiKey(id: AiProviderId): string | null {
  return localStorage.getItem(API_KEY_PREFIX + id);
}

/** Enough of a saved key to recognise it, or null when none is saved. */
export function getAiKeyHint(id: AiProviderId): string | null {
  const key = getAiKey(id);
  return key && `…${key.slice(-KEY_HINT_LENGTH)}`;
}

export function saveAiKey(id: AiProviderId, value: string): void {
  const key = value.trim();
  if (!VALID_API_KEY.test(key)) throw new Error('That does not look like an API key. Copy it again, without spaces.');
  localStorage.setItem(API_KEY_PREFIX + id, key);
}

export function deleteAiKey(id: AiProviderId): void {
  localStorage.removeItem(API_KEY_PREFIX + id);
}

export function hasAiConsent(id: AiProviderId): boolean {
  return localStorage.getItem(CONSENT_KEY) === id;
}

export function setAiConsent(id: AiProviderId, accepted: boolean): void {
  if (accepted) localStorage.setItem(CONSENT_KEY, id);
  else localStorage.removeItem(CONSENT_KEY);
}

/** On sign-out: leave no key and no accepted warning for the next person on this computer. */
export function clearAiSecrets(): void {
  AI_PROVIDER_IDS.forEach(deleteAiKey);
  localStorage.removeItem(CONSENT_KEY);
}
