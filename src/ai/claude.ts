import Anthropic from '@anthropic-ai/sdk';
import { DECLINED, NO_ANSWER, PassingError, parseAnswer, type AiQuestion, TIMEOUT_MS } from './askAi';
import type { AiConnection } from './providers';

// The SDK blocks browsers because a website would show its owner's key to every visitor.
// Here the key is the user's own and never leaves their phone except to Anthropic.
const connect = (ai: AiConnection, fetchFn: typeof fetch, timeout = TIMEOUT_MS) =>
  new Anthropic({ apiKey: ai.apiKey, dangerouslyAllowBrowser: true, timeout, fetch: (url, init) => fetchFn(url, init) });

function explain(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError) return new Error('Claude did not accept this API key. Copy it again from the Claude Console.');
  if (err instanceof Anthropic.PaymentRequiredError) return new PassingError('Your Claude credit or usage limit is used up. Check Billing in the Claude Console.', 'limit');
  if (err instanceof Anthropic.PermissionDeniedError) return new Error(`This API key may not do that. Claude says: ${err.message}`);
  if (err instanceof Anthropic.RateLimitError) return new PassingError('Your Claude limit is reached for now. Wait a minute, or check your spending limit in the Claude Console.', 'busy');
  if (err instanceof Anthropic.InternalServerError) return new PassingError('Claude is overloaded right now. Try again in a minute.', 'busy');
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new PassingError('Claude took too long to answer. Try again.', 'slow');
  if (err instanceof Anthropic.APIConnectionError) return new PassingError('No connection to Claude. Check your internet; workouts keep working without it.', 'offline');
  if (err instanceof Anthropic.APIError) return new Error(`Claude could not answer: ${err.message}`);
  return err instanceof Error ? err : new Error(String(err));
}

export async function checkClaude(ai: AiConnection, fetchFn: typeof fetch): Promise<string> {
  try {
    return (await connect(ai, fetchFn).models.retrieve(ai.model)).display_name;
  } catch (err) {
    throw explain(err);
  }
}

export async function askClaude(ai: AiConnection, question: AiQuestion, fetchFn: typeof fetch): Promise<unknown> {
  const images = (question.images ?? []).map(
    (i): Anthropic.Beta.BetaImageBlockParam => ({
      type: 'image',
      source: { type: 'base64', media_type: i.mimeType as Anthropic.Beta.BetaBase64ImageSource['media_type'], data: i.base64 },
    }),
  );
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await connect(ai, fetchFn, question.timeoutMs)
      .beta.messages.stream({
        model: ai.model,
        max_tokens: 16_000,
        system: question.system,
        messages: [{ role: 'user', content: [...images, { type: 'text', text: question.text }] }],
        // The task is small, and more thinking mostly means a longer wait at the gym.
        output_config: { effort: 'low', format: { type: 'json_schema', schema: question.schema } },
        // If a safety filter wrongly stops a question, another Claude model answers. Haiku has no such stand-in.
        ...(!ai.model.includes('haiku') && {
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default' as const,
        }),
      })
      .finalMessage();
  } catch (err) {
    throw explain(err);
  }
  if (message.stop_reason === 'refusal') throw DECLINED('Claude');
  if (message.stop_reason !== 'end_turn') throw NO_ANSWER('Claude');
  return parseAnswer('Claude', message.content.filter((b) => b.type === 'text').at(-1)?.text);
}
