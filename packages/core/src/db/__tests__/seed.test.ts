import { SEED_CATEGORIES, SEED_PAYMENT_MODES, SEED_PEOPLE } from '../seed';

// The app treats names that differ only in case as the same (see addCategory).
const uniqueNames = (names: string[]) => new Set(names.map((name) => name.trim().toLowerCase()));

describe('seed data', () => {
  it('has categories, each with a name and an emoji', () => {
    expect(SEED_CATEGORIES.length).toBeGreaterThan(0);
    for (const cat of SEED_CATEGORIES) {
      expect(cat.name.trim()).not.toBe('');
      expect(cat.emoji.trim()).not.toBe('');
      expect(cat.subcategories.every((sub) => sub.trim() !== '')).toBe(true);
    }
  });

  it('has unique category names', () => {
    const names = SEED_CATEGORIES.map((c) => c.name);
    expect(uniqueNames(names).size).toBe(names.length);
  });

  it('has unique sub-category names within each category', () => {
    for (const cat of SEED_CATEGORIES) {
      expect(uniqueNames(cat.subcategories).size).toBe(cat.subcategories.length);
    }
  });

  it('has unique, non-empty payment modes and people', () => {
    expect(new Set(SEED_PAYMENT_MODES).size).toBe(SEED_PAYMENT_MODES.length);
    expect(new Set(SEED_PEOPLE).size).toBe(SEED_PEOPLE.length);
    expect(SEED_PAYMENT_MODES.every((m) => m.trim() !== '')).toBe(true);
    expect(SEED_PEOPLE.every((p) => p.trim() !== '')).toBe(true);
  });
});
