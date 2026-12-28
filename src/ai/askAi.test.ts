import { beforeAll, describe, expect, it } from 'vitest';
import { buildReadOnlyContextSnapshot, ingestCoachResponse } from '../api/coachGateway';
import { SYSTEM_PROMPT, buildAnswerSchema, buildUserText, toCoachResponse } from '../api/coachPrompt';
import { COACH_API_VERSION, DEFAULT_COACH_PERMISSIONS, type CoachApiRequest } from '../api/protocol';
import { GymDatabase } from '../db/database';
import { askAi, askPatiently, checkAi, toOpenAiSchema, type AiQuestion } from './askAi';
import { AI_PROVIDERS, activeAi, aiConnection, type AiConnection, type AiProvider } from './providers';

const ANSWER = {
  coachMessage: 'Add easy cardio.',
  trainingChanges: [
    {
      title: 'More Zone 2', summary: 'Adds 10 minutes.', action: 'update_slot_cardio',
      targetSlotId: 'slot_3_a1_z2', newAerobicTargetMin: 45, rationale: 'Low volume.',
    },
  ],
};
const KEY = 'test-key-123';
const PROVIDERS = Object.keys(AI_PROVIDERS) as AiProvider[];
const ai = (provider: AiProvider, model = AI_PROVIDERS[provider].models[0].id as string): AiConnection => ({ provider, model, apiKey: KEY });

let db: GymDatabase;
let question: AiQuestion;
let sent: { url: string; headers: Headers; body: any }[];

beforeAll(async () => {
  db = await GymDatabase.createInMemory();
  const request: CoachApiRequest = {
    protocol: COACH_API_VERSION,
    intent: 'generate_insights',
    userMessage: 'How is my balance?',
    context: buildReadOnlyContextSnapshot(db, DEFAULT_COACH_PERMISSIONS, 'gym_main'),
  };
  question = {
    system: SYSTEM_PROMPT,
    text: buildUserText({ request, language: 'he' }),
    images: [{ mimeType: 'image/jpeg', base64: 'AAAA' }],
    schema: buildAnswerSchema({ request, scopes: DEFAULT_COACH_PERMISSIONS }),
  };
});

const record = (respond: () => Response): typeof fetch => {
  sent = [];
  return async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : null });
    return respond();
  };
};
const json = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });

function claudeStream(text: string, stop_reason = 'end_turn') {
  const events = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}
const openAiStyle = (text: string, more: object = {}) =>
  json({
    status: 'completed',
    output: [{ type: 'reasoning', summary: [] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    ...more,
  });
const gemini = (text: string, finishReason = 'STOP') => json({ candidates: [{ finishReason, content: { parts: [{ text }] } }] });

const reply: Record<AiProvider, (text: string) => () => Response> = {
  claude_api: claudeStream, openai: openAiStyle, xai: openAiStyle, gemini,
};
const HOSTS: Record<AiProvider, string> = {
  claude_api: 'api.anthropic.com', openai: 'api.openai.com', xai: 'api.grok.com', gemini: 'generativelanguage.googleapis.com',
};

describe.each(PROVIDERS)('%s', (provider) => {
  const { name } = AI_PROVIDERS[provider];

  it('gets the question, the photo and the key, and its answer becomes a proposal to approve', async () => {
    const answer = await askAi(ai(provider), question, record(reply[provider](JSON.stringify(ANSWER))));
    const { staged, rejectedReasons } = ingestCoachResponse(db, toCoachResponse(answer), 'manual_json');
    expect(rejectedReasons).toEqual([]);
    expect(staged).toMatchObject([{ kind: 'change_training', status: 'pending' }]);

    const [{ url, headers, body }] = sent;
    expect(new URL(url).host).toBe(HOSTS[provider]);
    expect([...headers.values()].join(' ')).toContain(KEY);
    expect(`${url} ${JSON.stringify(body)}`).not.toContain(KEY);
    expect(JSON.stringify(body)).toContain('AAAA');
    expect(JSON.stringify(body)).toContain('Hebrew');
  });

  it('explains a wrong key, an empty balance and a missing key', async () => {
    const wrong = {
      claude_api: json({ type: 'error', error: { type: 'authentication_error', message: 'no' } }, 401),
      openai: json({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }, 401),
      xai: json({ code: 'invalid-argument', error: 'Incorrect API key provided.' }, 400),
      gemini: json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 400),
    }[provider];
    const empty = {
      claude_api: json({ type: 'error', error: { type: 'billing_error', message: 'no' } }, 402),
      openai: json({ error: { message: 'depleted', type: 'insufficient_quota', code: 'credit_balance_exhausted' } }, 429),
      xai: json({ code: 'forbidden', error: 'Your team has no credits.' }, 403),
      gemini: json({ error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED' } }, 429),
    }[provider];
    await expect(checkAi(ai(provider), record(wrong))).rejects.toThrow(`${name} did not accept this API key`);
    await expect(askAi(ai(provider), question, record(wrong))).rejects.toThrow(`${name} did not accept this API key`);
    await expect(askAi(ai(provider), question, record(empty))).rejects.toThrow(`Your ${name} credit or usage limit is used up`);
    await expect(askAi({ ...ai(provider), apiKey: '' }, question)).rejects.toThrow(`Enter your ${name} API key`);
  });

  it('rejects an answer that was cut off', async () => {
    await expect(askAi(ai(provider), question, record(reply[provider]('{"coachMessage":"cut')))).rejects.toThrow(/no usable answer/);
  });
});

describe('answers that are not answers', () => {
  it.each([
    ['claude_api', claudeStream('', 'refusal'), /declined/],
    ['claude_api', claudeStream('{}', 'schema_enforcement_failed'), /no usable answer/],
    ['openai', json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }), /declined/],
    ['openai', openAiStyle('{}', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), /no usable answer/],
    ['gemini', gemini('', 'SAFETY'), /declined/],
    ['gemini', gemini('{}', 'MAX_TOKENS'), /no usable answer/],
    ['gemini', json({ promptFeedback: { blockReason: 'OTHER' } }), /declined/],
  ] as const)('%s case %#', async (provider, respond, message) => {
    await expect(askAi(ai(provider), question, record(respond))).rejects.toThrow(message);
  });
});

describe('request details', () => {
  it('sends Claude a stand-in model, except for Haiku, which does not support one', async () => {
    await askAi(ai('claude_api'), question, record(claudeStream('{}')));
    expect(sent[0].body.fallbacks).toBe('default');
    await askAi(ai('claude_api', 'claude-haiku-5-5'), question, record(claudeStream('{}')));
    expect(sent[0].body).not.toHaveProperty('fallbacks');
  });

  it('gives OpenAI a schema where every property is required, and drops the nulls it answers with', async () => {
    const check = (schema: any): void => {
      if (schema.items) check(schema.items);
      if (!schema.properties) return;
      expect(schema.required).toEqual(Object.keys(schema.properties));
      expect(schema.additionalProperties).toBe(false);
      Object.values(schema.properties).forEach(check);
    };
    const schema: any = toOpenAiSchema(question.schema);
    check(schema);
    expect(schema.properties.coachMessage.type).toBe('string');
    expect(schema.properties.insights.type).toEqual(['array', 'null']);
    expect(schema.properties.newExercises.items.properties.stabilityTier).toMatchObject({ type: 'integer', minimum: 1, maximum: 4 });

    const answer = await askAi(ai('openai'), question, record(openAiStyle('{"coachMessage":"Hi","insights":null,"trainingChanges":[{"newSets":null,"action":"x"}]}')));
    expect(answer).toEqual({ coachMessage: 'Hi', trainingChanges: [{ action: 'x' }] });
  });
});

describe('asking again', () => {
  const wait = async () => {};
  const busy = json({ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, 503);
  const quota = (quotaId: string) =>
    json({ error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId }] }, { retryDelay: '21s' }] } }, 429);
  const offline = () => { throw new TypeError('Failed to fetch'); };
  const slow = () => { throw new DOMException('timed out', 'TimeoutError'); };
  /** Answers with each of these in turn. */
  const inTurn = (...answers: (() => Response)[]) => {
    let i = 0;
    return record(() => answers[i++]());
  };
  const models = () => sent.map((s) => /models\/([^:]+)/.exec(s.url)?.[1]);
  const [flash, lite] = AI_PROVIDERS.gemini.models.map((m) => m.id);

  it.each([['overloaded', busy], ['too slow', slow]])('asks another Gemini model when the chosen one is %s', async (_, problem) => {
    const tries: number[] = [];
    const answer = await askPatiently(ai('gemini'), question, { fetchFn: inTurn(problem, gemini('{"a":1}')), wait, onTry: (n) => tries.push(n) });
    expect(answer).toEqual({ a: 1 });
    expect(models()).toEqual([flash, lite]);
    expect(tries).toEqual([1, 2]);
  });

  it('stays with the chosen model when only the connection dropped', async () => {
    await askPatiently(ai('gemini'), question, { fetchFn: inTurn(offline, offline, gemini('{}')), wait });
    expect(models()).toEqual([flash, flash, flash]);
  });

  it('waits out a limit per minute, and goes around a used up day with the other model', async () => {
    const waited: number[] = [];
    const count = async (ms: number) => { waited.push(ms); };
    await askPatiently(ai('gemini'), question, { fetchFn: inTurn(quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), gemini('{}')), wait: count });
    expect(waited).toEqual([21_000]);
    await askPatiently(ai('gemini'), question, { fetchFn: inTurn(quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), busy, gemini('{}')), wait });
    expect(models()).toEqual([flash, lite, lite]);
  });

  it('gives up after three tries with the reason the chosen model gave', async () => {
    await expect(askPatiently(ai('gemini'), question, { fetchFn: inTurn(busy, offline, offline), wait })).rejects.toThrow(/overloaded/);
    expect(sent).toHaveLength(3);
    const noSuchModel = json({ error: { message: 'model not found' } }, 404);
    await expect(askPatiently(ai('gemini'), question, { fetchFn: inTurn(busy, noSuchModel), wait })).rejects.toThrow(/overloaded/);
  });

  it('does not ask again when the key is wrong or the balance is empty', async () => {
    const wrongKey = json({ error: { message: 'Incorrect API key provided' } }, 401);
    await expect(askPatiently(ai('openai'), question, { fetchFn: inTurn(wrongKey), wait })).rejects.toThrow(/did not accept/);
    const empty = json({ error: { message: 'depleted', code: 'credit_balance_exhausted' } }, 429);
    await expect(askPatiently(ai('openai'), question, { fetchFn: inTurn(empty), wait })).rejects.toThrow(/used up/);
    expect(sent).toHaveLength(1);
  });

  it('keeps the thinking of Gemini short, except for hard questions', async () => {
    await askAi(ai('gemini'), question, record(gemini('{}')));
    expect(sent[0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
    await askAi(ai('gemini'), { ...question, hard: true }, record(gemini('{}')));
    expect(sent[0].body.generationConfig).not.toHaveProperty('thinkingConfig');
  });
});

describe('settings', () => {
  it('replaces retired models and picks the AI for photos and videos', () => {
    const config = { ...db.getCoachConnectionConfig(), geminiModel: 'gemini-2.0-flash', geminiApiKey: 'g' };
    expect(aiConnection(config, 'gemini').model).toBe('gemini-3.8-flash');
    expect(activeAi({ ...config, mode: 'openai' }, '')).toBeNull();
    expect(activeAi({ ...config, mode: 'openai', aiKeys: { openai: 'o' } }, '')).toMatchObject({ provider: 'openai', apiKey: 'o' });
    expect(activeAi({ ...config, mode: 'manual_json' }, '')).toMatchObject({ provider: 'gemini', apiKey: 'g' });
  });

  it('remembers keys and models, and keeps the keys out of backups', () => {
    const store = new Map<string, string>();
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
    Object.assign(globalThis, { localStorage: fake });
    try {
      db.saveCoachConnectionConfig({ mode: 'xai', aiKeys: { xai: 'xai-secret', openai: 'sk-secret' }, aiModels: { xai: 'grok-4.3' } });
      const saved = db.getCoachConnectionConfig();
      expect(aiConnection(saved, 'xai')).toEqual({ provider: 'xai', apiKey: 'xai-secret', model: 'grok-4.3' });
      expect(aiConnection(saved, 'openai').apiKey).toBe('sk-secret');
      expect(db.exportJsonBackup()).not.toMatch(/xai-secret|sk-secret/);
      const bytes = Buffer.from(db.exportSqliteBytes());
      expect(bytes.includes('xai-secret') || bytes.includes('sk-secret')).toBe(false);
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
