// Screens now import the edit-session UI (via ScreenHeader), which reaches AsyncStorage-backed hooks.
// Jest has no native module, so use the library's in-memory mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// ...and the Drive service, which imports Google Sign-In's native module. Nothing signs in under test.
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: jest.fn(),
    hasPlayServices: jest.fn(async () => true),
    hasPreviousSignIn: jest.fn(() => false),
    getCurrentUser: jest.fn(() => null),
    signIn: jest.fn(async () => ({ type: 'cancelled', data: null })),
    signInSilently: jest.fn(async () => ({ type: 'noSavedCredentialFound', data: null })),
    getTokens: jest.fn(async () => ({ accessToken: '', idToken: '' })),
    signOut: jest.fn(async () => null),
    revokeAccess: jest.fn(async () => null),
    addScopes: jest.fn(async () => null),
  },
  statusCodes: {},
  isSuccessResponse: () => false,
  isErrorWithCode: () => false,
  isCancelledResponse: () => true,
  isNoSavedCredentialFoundResponse: () => true,
}));
// Secure storage is a native module too. Reset it in a test with `deleteItemAsync`.
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    getItem: jest.fn((name) => store.get(name) ?? null),
    setItem: jest.fn((name, value) => void store.set(name, value)),
    deleteItemAsync: jest.fn(async (name) => void store.delete(name)),
  };
});
