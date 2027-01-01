/**
 * The AI services the user can pick for category suggestions. Both speak the same (OpenAI-style)
 * format, so a provider is only settings: address, model and limits. Model names and limits were
 * checked against the official docs on 2026-12-31.
 */

export type AiProviderId = 'groq' | 'gemini';

export interface AiProvider {
  id: AiProviderId;
  /** Name for buttons and messages, e.g. "Groq daily limit reached." */
  name: string;
  /** Name in the picker, where the plan matters. */
  label: string;
  baseUrl: string;
  model: string;
  /** Model settings that differ between providers (all of them keep the "thinking" short). */
  requestOptions: Readonly<Record<string, unknown>>;
  /** Free-plan pace. Requests are spaced out to stay under both. */
  requestsPerMinute: number;
  tokensPerMinute: number;
  /** Where the user creates a key. */
  keyUrl: string;
  /** Set when the user must read and accept this before the first run. */
  consentWarning: string | null;
}

export const DEFAULT_AI_PROVIDER: AiProviderId = 'groq';

/** Where the user turns on Zero Data Retention for Groq. */
export const GROQ_DATA_CONTROLS_URL = 'https://console.groq.com/settings/data-controls';

export const AI_PROVIDERS: Readonly<Record<AiProviderId, AiProvider>> = {
  groq: {
    id: 'groq',
    name: 'Groq',
    label: 'Groq (free)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    requestOptions: { reasoning_effort: 'low', include_reasoning: false },
    requestsPerMinute: 10,
    tokensPerMinute: 8_000,
    keyUrl: 'https://console.groq.com/keys',
    consentWarning: null,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    label: 'Gemini (free)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
    requestOptions: { reasoning_effort: 'minimal' },
    // Google does not publish the free limits. These are the lowest numbers users report.
    requestsPerMinute: 10,
    tokensPerMinute: 250_000,
    keyUrl: 'https://aistudio.google.com/apikey',
    consentWarning:
      "Google may use this data to improve its products, and people at Google may read it. Don't use this for private data.",
  },
};

export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS) as AiProviderId[];

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AI_PROVIDERS, value);
}
