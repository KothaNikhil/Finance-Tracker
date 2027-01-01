/**
 * Cleans text before it leaves the device: UPI IDs, email addresses, phone numbers and any longer
 * number (account, card, reference) are removed. It removes too much rather than too little.
 */

/** Longest cleaned text sent for one note or name. */
export const MAX_AI_TEXT_LENGTH = 80;

/** A number with this many digits could identify someone, so it is removed. */
const MIN_PRIVATE_DIGITS = 4;

/** "name@bank", also when a statement split it with one space ("name @bank", "name@ bank"). */
const UPI_ID_OR_EMAIL = /[^\s/@]+\s?@[^\s/@]+|[^\s/@]+@\s[^\s/@]+|@[^\s/@]+/gu;
/** Digits with single separators between them: "98765 43210", "+91-98765-43210", "XX 1234". */
const SEPARATED_DIGITS = new RegExp(`\\+?\\p{Nd}(?:[\\s().-]{0,2}\\p{Nd}){${MIN_PRIVATE_DIGITS - 1},}`, 'gu');
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const DIGIT = /\p{Nd}/gu;
/** Separators left behind once the text between them is gone. */
const EMPTY_SEPARATORS = /([/|:;,_*#·•-])(?:\s*[/|:;,_*#·•-])+/g;
const EDGE_SEPARATORS = /^[\s/|:;,_*#·•-]+|[\s/|:;,_*#·•-]+$/g;

export function cleanForAi(value: string | null | undefined): string {
  if (!value) return '';
  const cleaned = value
    .replace(UPI_ID_OR_EMAIL, ' ')
    .replace(SEPARATED_DIGITS, ' ')
    // Codes that mix letters and digits, such as "AXIS00123" or "T25A06B7".
    .replace(WORD, (word) => ((word.match(DIGIT)?.length ?? 0) >= MIN_PRIVATE_DIGITS ? ' ' : word))
    .replace(EMPTY_SEPARATORS, '$1')
    .replace(EDGE_SEPARATORS, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, MAX_AI_TEXT_LENGTH).join('').trim();
}
