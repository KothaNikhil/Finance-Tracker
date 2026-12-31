import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAiSecrets, deleteAiKey, getAiKey, getAiKeyHint, getAiProvider, hasAiConsent, saveAiKey, setAiConsent, setAiProvider,
} from './ai-settings';

describe('AI settings', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
  });

  it('starts with Groq and no key', () => {
    expect(getAiProvider().id).toBe('groq');
    expect(getAiKey('groq')).toBeNull();
  });

  it('keeps one key per provider and deletes them one at a time', () => {
    saveAiKey('groq', '  gsk_groq1234 ');
    saveAiKey('gemini', 'AIzaGemini5678');
    expect(getAiKey('groq')).toBe('gsk_groq1234');
    expect(getAiKeyHint('gemini')).toBe('…5678');
    deleteAiKey('groq');
    expect(getAiKey('groq')).toBeNull();
    expect(getAiKey('gemini')).toBe('AIzaGemini5678');
  });

  it('rejects text that cannot be a key', () => {
    expect(() => saveAiKey('groq', '   ')).toThrow();
    expect(() => saveAiKey('groq', 'two words')).toThrow();
    expect(getAiKey('groq')).toBeNull();
  });

  it('forgets the Gemini tick after any provider change', () => {
    setAiProvider('gemini');
    setAiConsent('gemini', true);
    setAiProvider('gemini');
    expect(hasAiConsent('gemini')).toBe(true);
    setAiProvider('groq');
    setAiProvider('gemini');
    expect(hasAiConsent('gemini')).toBe(false);
  });

  it('clears both keys and the tick on sign-out', () => {
    setAiProvider('gemini');
    saveAiKey('groq', 'gsk_groq1234');
    saveAiKey('gemini', 'AIzaGemini5678');
    setAiConsent('gemini', true);
    clearAiSecrets();
    expect([getAiKey('groq'), getAiKey('gemini'), hasAiConsent('gemini')]).toEqual([null, null, false]);
  });
});
