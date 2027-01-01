/** Wording shared by both apps, so a run is described the same way everywhere. */

import { AiStoppedError } from './errors';
import type { AiProvider } from './providers';
import type { AiQuestion, AiRunResult } from './suggest';

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`;

export const countRows = (questions: readonly AiQuestion[]) =>
  questions.reduce((total, question) => total + question.rows.length, 0);

/** Who receives the text. The free Gemini plan is named in full, because its privacy terms differ. */
export const aiRecipient = (provider: AiProvider) => (provider.id === 'gemini' ? 'Gemini free (Google)' : provider.name);

export function describeRun(result: AiRunResult, notSent: number): { heading: string; lines: string[] } {
  const stopped = result.error instanceof AiStoppedError;
  const counts: [number, string][] = [
    [result.suggested, 'got a suggestion. Check them under Needs review.'],
    [result.unsure, 'left alone, because the AI was not sure.'],
    [result.changed, 'left alone, because they changed meanwhile.'],
    [result.notReached, 'not reached. You can run this again later.'],
    [notSent, 'not sent.'],
  ];
  return {
    heading: stopped ? 'Stopped.' : result.error ? 'Finished suggestions are kept.' : 'Done.',
    lines: counts.filter(([count]) => count > 0).map(([count, text]) => `${plural(count, 'transaction')} ${text}`),
  };
}
