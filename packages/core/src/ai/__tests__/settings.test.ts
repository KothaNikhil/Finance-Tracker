import { createAiSettings } from '../settings';

/** Like the phone's secure storage: reads and writes at once, deletes later. */
function createSettings() {
  const store = new Map<string, string>();
  return createAiSettings({
    get: (name) => store.get(name) ?? null,
    set: (name, value) => { store.set(name, value); },
    remove: async (name) => {
      await Promise.resolve();
      store.delete(name);
    },
  });
}

it('waits until every key is gone on sign-out, and forgets the accepted warning', async () => {
  const settings = createSettings();
  settings.saveAiKey('groq', 'gsk_1');
  settings.saveAiKey('gemini', 'AIza1');
  settings.setAiConsent('gemini', true);
  await settings.clearAiSecrets();
  expect([settings.getAiKey('groq'), settings.getAiKey('gemini'), settings.hasAiConsent('gemini')]).toEqual([null, null, false]);
});

it('keeps the keys for the same account and deletes them for another one', async () => {
  const settings = createSettings();
  await settings.claimAiSecrets('asha');
  settings.saveAiKey('groq', 'gsk_1');
  await settings.claimAiSecrets('asha');
  expect(settings.getAiKey('groq')).toBe('gsk_1');
  await settings.claimAiSecrets('ravi');
  expect(settings.getAiKey('groq')).toBeNull();
});
