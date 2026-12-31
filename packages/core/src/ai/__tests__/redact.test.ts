import { cleanForAi, MAX_AI_TEXT_LENGTH } from '../redact';

describe('cleanForAi', () => {
  it.each([
    ['UPI ID', 'rahul.k-1@okaxis dinner', 'dinner'],
    ['UPI ID split by a space', 'dinner rahul @okaxis', 'dinner'],
    ['UPI ID in a bank description', 'UPI/DR/412345678901/SWIGGY/YESB/swiggy.stores@ybl/lunch', 'UPI/DR/SWIGGY/YESB/lunch'],
    ['email', 'invoice me+bills@example.co.in', 'invoice'],
    ['phone number', 'call 9876543210 plumber', 'call plumber'],
    ['spaced phone number', 'plumber +91 98765 43210', 'plumber'],
    ['phone number in small groups', 'plumber 98-76-54-32-10', 'plumber'],
    ['masked card or account', 'Card XX1234 fee', 'Card XX fee'],
    ['code with letters and digits', 'order T25A06B7 books', 'order books'],
    ['number in another script', 'दूध ९८७६५४३२१०', 'दूध'],
  ])('removes a %s', (_name, text, expected) => {
    expect(cleanForAi(text)).toBe(expected);
  });

  it('keeps ordinary words and short numbers', () => {
    expect(cleanForAi('  2 kg  rice, 7-Eleven ')).toBe('2 kg rice, 7-Eleven');
    expect(cleanForAi('coffee @ Starbucks')).toBe('coffee @ Starbucks');
  });

  it('returns nothing when only private text was there', () => {
    expect(cleanForAi('9876543210@ybl')).toBe('');
    expect(cleanForAi('1234/5678')).toBe('');
    expect(cleanForAi(null)).toBe('');
  });

  it('shortens long text without cutting a character in half', () => {
    expect(cleanForAi('😀'.repeat(200))).toBe('😀'.repeat(MAX_AI_TEXT_LENGTH));
  });
});
