/**
 * One client for every provider. It sends a chat request and returns the JSON answer. It uses the
 * platform's own `fetch` (passed in, so tests can use a fake) and never logs what it sends.
 */

import { AiError, AiStoppedError, classifyFailure } from './errors';
import type { AiProvider } from './providers';

/** The part of `fetch` used here, so both the browser's and React Native's fit. */
export type AiFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface AiRequest {
  provider: AiProvider;
  apiKey: string;
  system: string;
  user: string;
  /** JSON Schema the answer must follow. */
  schema: { name: string; schema: Record<string, unknown> };
  fetch: AiFetch;
  signal?: AbortSignal;
}

export interface AiResponse {
  /** The parsed JSON answer. Not checked beyond being valid JSON. */
  answer: unknown;
  /** Tokens (pieces of text the provider counts) used by this request, when it says so. */
  totalTokens: number | null;
}

const REQUEST_TIMEOUT_MS = 60_000;

interface ChatCompletion {
  choices?: { message?: { content?: unknown } }[];
  usage?: { total_tokens?: unknown };
}

function parseCompletion(text: string, provider: AiProvider): AiResponse {
  try {
    const completion = JSON.parse(text) as ChatCompletion | null;
    const content = completion?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new AiError('bad_answer', provider);
    const tokens = completion?.usage?.total_tokens;
    return { answer: JSON.parse(content), totalTokens: typeof tokens === 'number' ? tokens : null };
  } catch {
    // The parse error is replaced on purpose: its text can quote the user's data.
    throw new AiError('bad_answer', provider);
  }
}

export async function requestAiJson(request: AiRequest): Promise<AiResponse> {
  const { provider, signal } = request;
  if (signal?.aborted) throw new AiStoppedError();

  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  const timer = setTimeout(stop, REQUEST_TIMEOUT_MS);

  let ok: boolean;
  let status: number;
  let text: string;
  try {
    const response = await request.fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${request.apiKey}` },
      body: JSON.stringify({
        model: provider.model,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        response_format: { type: 'json_schema', json_schema: { ...request.schema, strict: true } },
        ...provider.requestOptions,
      }),
      signal: controller.signal,
    });
    ({ ok, status } = response);
    text = await response.text();
  } catch {
    if (signal?.aborted) throw new AiStoppedError();
    throw new AiError('network', provider);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }

  if (!ok) throw new AiError(classifyFailure(status, text), provider, status);
  return parseCompletion(text, provider);
}
