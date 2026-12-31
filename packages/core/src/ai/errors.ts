import type { AiProvider } from './providers';

/** Why a suggestion run stopped. */
export type AiErrorKind =
  | 'missing_key'
  | 'consent_required'
  | 'invalid_key'
  | 'daily_limit'
  | 'minute_limit'
  | 'unknown_limit'
  | 'too_large'
  | 'model_unavailable'
  | 'rejected'
  | 'server'
  | 'network'
  | 'bad_answer';

const MESSAGES: Record<AiErrorKind, (name: string) => string> = {
  missing_key: (name) => `Add your ${name} key in settings first.`,
  consent_required: (name) => `Read the ${name} warning and tick "I understand" first.`,
  invalid_key: (name) => `${name} did not accept your key. Check it in settings.`,
  daily_limit: (name) => `${name} daily limit reached. Try again later or switch provider in settings.`,
  minute_limit: (name) => `${name} limit for this minute reached. Try again in a minute.`,
  unknown_limit: (name) => `${name} limit reached. Try again later or switch provider in settings.`,
  too_large: (name) => `This request is too big for the ${name} free plan. Switch provider in settings.`,
  model_unavailable: (name) => `${name} no longer offers the AI model this app uses. Update the app or switch provider in settings.`,
  rejected: (name) => `${name} refused the request.`,
  server: (name) => `${name} is not working right now. Try again later.`,
  network: (name) => `Could not reach ${name}. Check your internet and try again.`,
  bad_answer: (name) => `${name} sent an answer the app could not read. Try again later.`,
};

/** A failed AI call. The message is safe to show: it never holds the key or the text that was sent. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** HTTP status, when the provider answered. */
  readonly status: number | null;

  constructor(kind: AiErrorKind, provider: Pick<AiProvider, 'name'>, status: number | null = null) {
    super(MESSAGES[kind](provider.name) + (kind === 'rejected' && status != null ? ` (Error ${status}.)` : ''));
    this.name = 'AiError';
    this.kind = kind;
    this.status = status;
  }
}

/** The user pressed Stop. */
export class AiStoppedError extends Error {
  constructor() {
    super('Stopped.');
    this.name = 'AiStoppedError';
  }
}

const DAILY_LIMIT = /per day|perday|\b[tr]pd\b/i;
const MINUTE_LIMIT = /per minute|perminute|\b[tr]pm\b/i;
const KEY_PROBLEM = /api[ _]key/i;
const MODEL_PROBLEM = /model_not_found|model_decommissioned|decommissioned/i;
/** Groq's code for "the model's answer did not fit the requested format". */
const UNREADABLE_ANSWER = /json_validate_failed/i;

/**
 * Work out what a failed response means. The limit headers can't be read from a browser, and the
 * two providers use different shapes (Gemini wraps the error in a list), so this reads the text.
 */
export function classifyFailure(status: number, body: string): AiErrorKind {
  if (status === 429) {
    if (DAILY_LIMIT.test(body)) return 'daily_limit';
    return MINUTE_LIMIT.test(body) ? 'minute_limit' : 'unknown_limit';
  }
  if (status === 413) return 'too_large';
  if (status === 401 || status === 403) return 'invalid_key';
  if (status === 404 || MODEL_PROBLEM.test(body)) return 'model_unavailable';
  if (status === 400 && UNREADABLE_ANSWER.test(body)) return 'bad_answer';
  if (status === 400 && KEY_PROBLEM.test(body)) return 'invalid_key';
  return status >= 500 ? 'server' : 'rejected';
}
