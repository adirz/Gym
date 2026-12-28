import { askClaude, checkClaude } from './claude';
import { AI_PROVIDERS, type AiConnection } from './providers';

export type Json = Record<string, unknown>;

export interface AiQuestion {
  system: string;
  text: string;
  images?: { mimeType: string; base64: string }[];
  /** Extra Gemini content, such as a whole video, which the other services do not take. */
  geminiParts?: Json[];
  /** JSON Schema the answer must follow. */
  schema: Json;
}

export const NO_ANSWER = (name: string) => new Error(`${name} gave no usable answer. Try again.`);
export const DECLINED = (name: string) => new Error(`${name} declined to answer this one. Try asking it differently.`);

const OPENAI_STYLE = { openai: 'https://api.openai.com/v1', xai: 'https://api.grok.com/v1' };
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const TIMEOUT_MS = 180_000;

/** Asks the chosen AI and returns its answer as parsed JSON. */
export async function askAi(ai: AiConnection, question: AiQuestion, fetchFn: typeof fetch = fetch): Promise<unknown> {
  requireKey(ai);
  if (ai.provider === 'claude_api') return askClaude(ai, question, fetchFn);
  if (ai.provider === 'gemini') return askGemini(ai, question, fetchFn);
  return askOpenAiStyle(ai, OPENAI_STYLE[ai.provider], question, fetchFn);
}

/** Checks the key and the chosen model without asking anything, which is free. Returns the model. */
export async function checkAi(ai: AiConnection, fetchFn: typeof fetch = fetch): Promise<string> {
  requireKey(ai);
  if (ai.provider === 'claude_api') return checkClaude(ai, fetchFn);
  const base = ai.provider === 'gemini' ? (ai.proxyUrl ?? GEMINI) : OPENAI_STYLE[ai.provider];
  await send(ai, `${base}/models/${ai.model}`, undefined, fetchFn);
  return AI_PROVIDERS[ai.provider].models.find((m) => m.id === ai.model)?.label.replace(/ \(.*/, '') ?? ai.model;
}

function requireKey({ provider, apiKey, proxyUrl }: AiConnection): void {
  const { name } = AI_PROVIDERS[provider];
  if (!apiKey && !proxyUrl) throw new Error(`Enter your ${name} API key first, in the Coach tab.`);
  // Header values must be plain ASCII, or fetch refuses to send them.
  if (!/^[\x21-\x7e]*$/.test(apiKey)) throw new Error(`That key contains characters a ${name} API key never has. Copy it again.`);
}

async function send(ai: AiConnection, url: string, body: Json | undefined, fetchFn: typeof fetch): Promise<any> {
  const { name, console: site } = AI_PROVIDERS[ai.provider];
  const auth: Record<string, string> = !ai.apiKey
    ? {}
    : ai.provider === 'gemini'
      ? { 'x-goog-api-key': ai.apiKey }
      : { Authorization: `Bearer ${ai.apiKey}` };
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: body ? 'POST' : 'GET',
      headers: { ...auth, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') throw new Error(`${name} took too long to answer. Try again.`);
    throw new Error(`No connection to ${name}. Check your internet; workouts keep working without it.`);
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;

  // OpenAI and Google send { error: { message, code, … } }, xAI sends { code, error: "message" }.
  const error = typeof data?.error === 'object' ? data.error : { message: data?.error, code: data?.code };
  const said = String(error?.message ?? '').slice(0, 220);
  const { status } = res;
  // xAI and Google answer a wrong key with 400 instead of 401.
  if (status === 401 || (status === 400 && /api key/i.test(said))) {
    throw new Error(`${name} did not accept this API key. Copy it again from ${site}.`);
  }
  const usedUp = /credit|quota|billing|spend|exhausted/i.test(`${error?.code} ${error?.type} ${said}`);
  if (status === 402 || ((status === 403 || status === 429) && usedUp)) {
    throw new Error(`Your ${name} credit or usage limit is used up. Check Billing in ${site}.`);
  }
  if (status === 429) throw new Error(`Too many questions to ${name} at once. Wait a minute, then try again.`);
  if (status >= 500) throw new Error(`${name} is overloaded right now. Try again in a minute.`);
  throw new Error(`${name} could not answer (${status}): ${said || 'no reason given'}`);
}

/** ChatGPT and Grok share the same request format. */
async function askOpenAiStyle(ai: AiConnection, base: string, question: AiQuestion, fetchFn: typeof fetch): Promise<unknown> {
  const { name } = AI_PROVIDERS[ai.provider];
  const data = await send(
    ai,
    `${base}/responses`,
    {
      model: ai.model,
      input: [
        { role: 'system', content: question.system },
        {
          role: 'user',
          content: [
            ...(question.images ?? []).map((i) => ({ type: 'input_image', image_url: `data:${i.mimeType};base64,${i.base64}` })),
            { type: 'input_text', text: question.text },
          ],
        },
      ],
      // The task is small, and more thinking mostly means a longer wait at the gym.
      reasoning: { effort: 'low' },
      max_output_tokens: 16_000,
      store: false,
      text: {
        format: {
          type: 'json_schema',
          name: 'ironpulse_answer',
          strict: true,
          schema: ai.provider === 'openai' ? toOpenAiSchema(question.schema) : question.schema,
        },
      },
    },
    fetchFn,
  );
  const parts: any[] = (data?.output ?? []).filter((o: any) => o?.type === 'message').flatMap((o: any) => o.content ?? []);
  if (parts.some((p) => p.type === 'refusal') || data?.incomplete_details?.reason === 'content_filter') throw DECLINED(name);
  const answer = parts.filter((p) => p.type === 'output_text').at(-1)?.text;
  if (data?.status !== 'completed') throw NO_ANSWER(name);
  return dropNulls(parseAnswer(name, answer));
}

async function askGemini(ai: AiConnection, question: AiQuestion, fetchFn: typeof fetch): Promise<unknown> {
  const { name } = AI_PROVIDERS.gemini;
  const data = await send(
    ai,
    `${ai.proxyUrl ?? GEMINI}/models/${ai.model}:generateContent`,
    {
      systemInstruction: { parts: [{ text: question.system }] },
      contents: [
        {
          role: 'user',
          parts: [
            ...(question.geminiParts ?? []),
            ...(question.images ?? []).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.base64 } })),
            { text: question.text },
          ],
        },
      ],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: question.schema },
    },
    fetchFn,
  );
  const candidate = data?.candidates?.[0];
  if (data?.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST/.test(candidate?.finishReason ?? '')) throw DECLINED(name);
  if (candidate?.finishReason !== 'STOP') throw NO_ANSWER(name);
  const texts = (candidate.content?.parts ?? []).filter((p: any) => typeof p.text === 'string' && !p.thought);
  return parseAnswer(name, texts.map((p: any) => p.text).join(''));
}

export function parseAnswer(name: string, text: unknown): unknown {
  try {
    if (typeof text === 'string') return JSON.parse(text);
  } catch {
    // Cut off or malformed.
  }
  throw NO_ANSWER(name);
}

/**
 * OpenAI's strict mode wants every property listed as required, with null for "left out",
 * and documents allowed values only for text, so a list of whole numbers becomes a range.
 */
export function toOpenAiSchema(schema: Json): Json {
  const out: Json = { ...schema };
  if (schema.type === 'integer' && Array.isArray(schema.enum)) {
    delete out.enum;
    out.minimum = Math.min(...(schema.enum as number[]));
    out.maximum = Math.max(...(schema.enum as number[]));
  }
  if (schema.items) out.items = toOpenAiSchema(schema.items as Json);
  if (schema.properties) {
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const entries = Object.entries(schema.properties as Record<string, Json>).map(([key, value]) => {
      const property = toOpenAiSchema(value);
      if (!required.has(key)) {
        property.type = [property.type, 'null'];
        if (Array.isArray(property.enum)) property.enum = [...property.enum, null];
      }
      return [key, property] as const;
    });
    out.properties = Object.fromEntries(entries);
    out.required = entries.map(([key]) => key);
  }
  return out;
}

function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, dropNulls(v)]),
  );
}
