import { buildCategoryIndex } from '../../categorize';
import type { AiFetch } from '../client';
import { AI_PROVIDER_IDS, AI_PROVIDERS, DEFAULT_AI_PROVIDER, type AiProviderId } from '../providers';
import {
  AI_BATCH_SIZE, prepareQuestions, runSuggestions,
  type AiAnswer, type AiCandidate, type AiQuestion, type AiRunOptions,
} from '../suggest';

const INDEX = buildCategoryIndex(
  [{ id: 1, name: 'Bike', emoji: null }, { id: 2, name: 'Car', emoji: null }, { id: 3, name: 'Food & Dining', emoji: null }],
  [{ id: 10, categoryId: 1, name: 'Fuel' }, { id: 20, categoryId: 2, name: 'Fuel' }, { id: 21, categoryId: 2, name: 'FASTag' }, { id: 30, categoryId: 3, name: 'Tea' }],
);

let nextId = 1;
function row(over: Partial<AiCandidate> = {}): AiCandidate {
  return { id: nextId++, direction: 'out', kind: 'paid', source: 'bank', counterpartyName: 'Shop', rawDetails: '', remarks: null, note: null, ...over };
}

const questionsFor = (rows: AiCandidate[]) => prepareQuestions(rows).questions;
const manyQuestions = (batches: number) =>
  questionsFor(Array.from({ length: AI_BATCH_SIZE * batches }, (_, i) => row({ note: `note ${'abcdefghij'[i % 10]}${'abcdefghij'[Math.floor(i / 10) % 10]}` })));

interface SentRow { id: number; type: string; note?: string; payee?: string }
interface Sent { url: string; key: string; body: { model: string; [key: string]: unknown }; rows: SentRow[] }
type Reply = { status: number; body: unknown } | 'network' | 'answer';

const completion = (content: unknown) => ({
  choices: [{ message: { content: JSON.stringify(content) } }],
  usage: { total_tokens: 1_000 },
});

/** A fake AI. Replies are used in order; the default answers "Food & Dining / Tea" to every row. */
function fakeAi(replies: Reply[] = [], answer = (sent: SentRow): object => ({ id: sent.id, category: 'Food & Dining', subcategory: 'Tea' })) {
  const requests: Sent[] = [];
  const fetch: AiFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const rows: SentRow[] = JSON.parse(body.messages[1].content).rows;
    requests.push({ url, key: init.headers.Authorization, body, rows });
    const reply = replies[requests.length - 1] ?? 'answer';
    if (reply === 'network') throw new TypeError('Failed to fetch');
    const { status, body: text } = reply === 'answer' ? { status: 200, body: completion({ answers: rows.map(answer) }) } : reply;
    return { ok: status < 400, status, text: async () => JSON.stringify(text) };
  };
  return { fetch, requests };
}

function options(id: AiProviderId, ai: { fetch: AiFetch }, over: Partial<AiRunOptions> = {}) {
  const saved: AiAnswer[][] = [];
  const waits: number[] = [];
  const base: AiRunOptions = {
    provider: AI_PROVIDERS[id],
    apiKey: 'secret-key',
    consentGiven: true,
    questions: questionsFor([row({ note: 'chai' })]),
    index: INDEX,
    fetch: ai.fetch,
    saveBatch: (answers) => {
      saved.push(answers);
      return answers.reduce((n, a) => n + a.question.rows.length, 0);
    },
    wait: async (ms) => { waits.push(ms); },
    ...over,
  };
  return { run: () => runSuggestions(base), saved, waits };
}

const DAILY_LIMIT: Record<AiProviderId, Reply> = {
  groq: { status: 429, body: { error: { message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000, Used 199000, Requested 3000.', code: 'rate_limit_exceeded' } } },
  gemini: { status: 429, body: [{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }] },
};
const MINUTE_LIMIT: Record<AiProviderId, Reply> = {
  groq: { status: 429, body: { error: { message: 'Rate limit reached on tokens per minute (TPM): Limit 8000', code: 'rate_limit_exceeded' } } },
  gemini: { status: 429, body: [{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }] } }] },
};
const WRONG_KEY: Record<AiProviderId, Reply> = {
  groq: { status: 401, body: { error: { message: 'Invalid API Key', code: 'invalid_api_key' } } },
  gemini: { status: 400, body: [{ error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } }] },
};

describe('prepareQuestions', () => {
  it('leaves out the name when the other side is clearly a person', () => {
    const { questions, notSent } = prepareQuestions([
      row({ kind: 'sent', counterpartyName: 'Rahul Verma', note: 'badminton' }),
      row({ direction: 'in', kind: 'received', source: 'paytm', counterpartyName: 'Rahul Verma', remarks: 'movie' }),
      row({ direction: 'in', kind: 'received', counterpartyName: 'Rahul Verma', rawDetails: 'UPI/P2A/412345678901/Rahul Verma/cab/HDFC', remarks: 'cab' }),
      row({ kind: 'sent', counterpartyName: 'Rahul Verma' }),
    ]);
    expect(questions.map((q) => [q.direction, q.note, q.payee])).toEqual([['out', 'badminton', ''], ['in', 'movie', ''], ['in', 'cab', '']]);
    expect(notSent).toBe(1);
  });

  it.each(['paytm', 'phonepe'])('never sends the name of someone who paid the user through %s', (source) => {
    const received = { direction: 'in', kind: 'received', source, counterpartyName: 'Rahul Verma', rawDetails: 'Received from Rahul Verma' } as const;
    const { questions, notSent } = prepareQuestions([row({ ...received, note: 'movie' }), row(received)]);
    expect(questions.map((q) => [q.note, q.payee])).toEqual([['movie', '']]);
    expect(notSent).toBe(1);
  });

  it('asks once for rows that look the same, but keeps money in and money out apart', () => {
    const { questions } = prepareQuestions([
      row({ counterpartyName: 'Shop 123456' }), row({ counterpartyName: 'SHOP 987654' }),
      row({ counterpartyName: 'Shop', direction: 'in', kind: 'refund' }),
    ]);
    expect(questions.map((q) => q.rows.length)).toEqual([2, 1]);
  });

  it('prefers the typed note, and falls back to the bank description', () => {
    const [first, second] = questionsFor([
      row({ note: 'typed', remarks: 'imported' }),
      row({ counterpartyName: null, rawDetails: 'ACH-DR-ELECTRICITY BOARD-0099887766' }),
    ]);
    expect(first.note).toBe('typed');
    expect(second.payee).toBe('ACH-DR-ELECTRICITY BOARD');
  });
});

describe('providers', () => {
  it('uses Groq unless the user picks another one', () => {
    expect(DEFAULT_AI_PROVIDER).toBe('groq');
  });

  it('warns about Gemini in the agreed words, and asks for no consent on Groq', () => {
    expect(AI_PROVIDERS.gemini.consentWarning).toBe(
      "Google may use this data to improve its products, and people at Google may read it. Don't use this for private data.",
    );
    expect(AI_PROVIDERS.groq.consentWarning).toBeNull();
  });
});

describe.each(AI_PROVIDER_IDS)('runSuggestions with %s', (id) => {
  const provider = AI_PROVIDERS[id];

  it('sends only the cleaned text, the direction and the category list', async () => {
    const ai = fakeAi();
    const questions = questionsFor([
      row({ counterpartyName: 'Tea Stall 9876543210', remarks: 'chai stall@ybl', rawDetails: 'UPI/P2M/412345678901/Tea Stall' }),
      row({ direction: 'in', kind: 'refund', counterpartyName: 'IRCTC' }),
    ]);
    await options(id, ai, { questions }).run();

    expect(ai.requests).toHaveLength(1);
    const [request] = ai.requests;
    expect(request.url).toBe(`${provider.baseUrl}/chat/completions`);
    expect(request.key).toBe('Bearer secret-key');
    expect(request.body.model).toBe(provider.model);
    expect(request.rows).toEqual([
      { id: 1, type: 'money out', note: 'chai', payee: 'Tea Stall' },
      { id: 2, type: 'money in', payee: 'IRCTC' },
    ]);
    expect(JSON.stringify(request.body)).not.toMatch(/9876543210|@ybl|4123|secret-key|paise|amount/i);
  });

  it('accepts only real categories, and a sub-category only inside its own category', async () => {
    const replies: Record<string, object> = {
      petrol: { category: 'car', subcategory: 'fuel' },
      toll: { category: 'Bike', subcategory: 'FASTag' },
      odd: { category: 'Crypto', subcategory: 'Fuel' },
      unsure: { category: '', subcategory: '' },
    };
    const ai = fakeAi([], (sent) => ({ id: sent.id, ...replies[sent.note!] }));
    const { run, saved } = options(id, ai, { questions: questionsFor(Object.keys(replies).map((note) => row({ note }))) });
    const result = await run();

    expect(saved[0].map((a) => [a.question.note, a.categoryId, a.subcategoryId])).toEqual([['petrol', 2, 20], ['toll', 1, null]]);
    expect(result).toMatchObject({ suggested: 2, unsure: 2, notReached: 0, error: null });
  });

  it.each([
    ['daily limit', DAILY_LIMIT, `${provider.name} daily limit reached. Try again later or switch provider in settings.`],
    ['minute limit', MINUTE_LIMIT, `${provider.name} limit for this minute reached. Try again in a minute.`],
    ['wrong key', WRONG_KEY, `${provider.name} did not accept your key. Check it in settings.`],
  ])('keeps finished batches and stops at once on a %s', async (_name, failure, message) => {
    const ai = fakeAi(['answer', failure[id]]);
    const { run, saved } = options(id, ai, { questions: manyQuestions(3) });
    const result = await run();

    expect(saved).toHaveLength(1);
    expect(result).toMatchObject({ suggested: AI_BATCH_SIZE, notReached: AI_BATCH_SIZE * 2 });
    expect(result.error?.message).toBe(message);
    expect(ai.requests).toHaveLength(2);
  });

  it('never calls another provider, whatever fails', async () => {
    const failures: Reply[] = [DAILY_LIMIT[id], MINUTE_LIMIT[id], WRONG_KEY[id], { status: 503, body: {} }, { status: 404, body: {} }, { status: 413, body: {} }, 'network'];
    for (const failure of failures) {
      const ai = fakeAi(Array.from({ length: 5 }, () => failure));
      const result = await options(id, ai).run();
      expect(result.error).not.toBeNull();
      expect(ai.requests.every((request) => request.url.startsWith(provider.baseUrl))).toBe(true);
    }
  });

  it('tries short faults twice more on the same provider, then stops', async () => {
    const recovering = fakeAi([{ status: 503, body: {} }, 'network', 'answer']);
    expect(await options(id, recovering).run()).toMatchObject({ suggested: 1, error: null });

    const failing = fakeAi(['network', 'network', 'network', 'answer']);
    const result = await options(id, failing).run();
    expect(result.error?.message).toBe(`Could not reach ${provider.name}. Check your internet and try again.`);
    expect(failing.requests).toHaveLength(3);
  });

  it('stops on an answer it cannot read', async () => {
    const unreadable: Reply = { status: 200, body: { choices: [{ message: { content: 'Sure! Here you go' } }] } };
    const result = await options(id, fakeAi([unreadable, unreadable, unreadable])).run();
    expect(result.error).toMatchObject({ kind: 'bad_answer' });
    expect(result.suggested).toBe(0);
  });

  it('spaces requests to stay under the free limits', async () => {
    const { run, waits } = options(id, fakeAi(), { questions: manyQuestions(3) });
    await run();
    const shortest = 60_000 * Math.max(1 / provider.requestsPerMinute, 1_000 / provider.tokensPerMinute);
    expect(waits).toHaveLength(2);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(shortest);
  });

  it('needs a key', async () => {
    const ai = fakeAi();
    const result = await options(id, ai, { apiKey: null }).run();
    expect(result.error?.message).toBe(`Add your ${provider.name} key in settings first.`);
    expect(ai.requests).toHaveLength(0);
  });

  it('keeps finished batches when the user stops', async () => {
    const stop = new AbortController();
    const ai = fakeAi();
    const { run, saved } = options(id, ai, { questions: manyQuestions(2), signal: stop.signal, wait: undefined, onProgress: () => stop.abort() });
    const result = await run();
    expect(saved).toHaveLength(1);
    expect(ai.requests).toHaveLength(1);
    expect(result.error?.name).toBe('AiStoppedError');
  });

  it('stops when a batch cannot be saved', async () => {
    const ai = fakeAi();
    const result = await options(id, ai, { questions: manyQuestions(2), saveBatch: () => { throw new Error('View only.'); } }).run();
    expect(result.error?.message).toBe('View only.');
    expect(ai.requests).toHaveLength(1);
  });
});

describe('Gemini consent', () => {
  it('sends nothing until the user has ticked the box', async () => {
    const ai = fakeAi();
    const result = await options('gemini', ai, { consentGiven: false }).run();
    expect(result.error).toMatchObject({ kind: 'consent_required' });
    expect(ai.requests).toHaveLength(0);
  });

  it('is not needed for Groq', async () => {
    expect(await options('groq', fakeAi(), { consentGiven: false }).run()).toMatchObject({ suggested: 1, error: null });
  });
});

it('counts rows, not questions, and reports rows that changed meanwhile', async () => {
  const same: AiQuestion[] = questionsFor([row({ note: 'chai' }), row({ note: 'chai' }), row({ note: 'chai' })]);
  const result = await options('groq', fakeAi(), { questions: same, saveBatch: () => 2 }).run();
  expect(result).toMatchObject({ suggested: 2, changed: 1, unsure: 0, notReached: 0 });
});
