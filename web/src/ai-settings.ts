import { createAiSettings } from '@finance-tracker/core/ai/settings';

/** AI choices for this browser only. Signing out deletes the keys. */
export const {
  getAiProvider, setAiProvider, getAiKey, getAiKeyHint, saveAiKey, deleteAiKey, hasAiConsent, setAiConsent, clearAiSecrets,
} = createAiSettings({
  get: (name) => localStorage.getItem(name),
  set: (name, value) => localStorage.setItem(name, value),
  remove: (name) => localStorage.removeItem(name),
});
