import type { CoachConnectionConfig } from '../api/protocol';

/** The AI services the app can call straight from the phone, each with the user's own key. */

export const AI_PROVIDERS = {
  claude_api: {
    name: 'Claude',
    console: 'the Claude Console',
    keyUrl: 'https://platform.claude.com/settings/keys',
    keyHint: 'sk-ant-…',
    payment: 'You pay per question from prepaid credit. A Claude Pro or Max plan does not cover it.',
    models: [
      { id: 'claude-opus-5-6', label: 'Opus 5.6 (deepest reasoning)' },
      { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6 (balanced, about half the cost)' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest and cheapest)' },
    ],
  },
  openai: {
    name: 'ChatGPT',
    console: 'the OpenAI Platform',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'sk-…',
    payment: 'You pay per question from prepaid credit. A ChatGPT Plus or Pro plan does not cover it.',
    models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (balanced)' },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra (deepest reasoning, 4× the cost)' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (about half the cost)' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna (fastest and cheapest)' },
    ],
  },
  xai: {
    name: 'Grok',
    console: 'the xAI Console',
    keyUrl: 'https://console.x.ai/team/default/api-keys',
    keyHint: 'xai-…',
    payment: 'You pay per question from prepaid credit. A SuperGrok or X Premium plan does not cover it.',
    models: [
      { id: 'grok-4.7', label: 'Grok 4.7 (recommended)' },
      { id: 'grok-4.3', label: 'Grok 4.3 (cheaper)' },
    ],
  },
  gemini: {
    name: 'Gemini',
    console: 'Google AI Studio',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHint: 'AIza…',
    payment: 'The Flash models have a free tier, where Google may use what you send to improve its products.',
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (free tier)' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (free tier, fastest)' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon (deeper reasoning, paid)' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (deepest reasoning, paid)' },
    ],
  },
} as const;

export type AiProvider = keyof typeof AI_PROVIDERS;
/** Gemini's key and model predate the others and live in the user profile. */
export type NewerAiProvider = Exclude<AiProvider, 'gemini'>;

export const isAiProvider = (mode: string): mode is AiProvider => mode in AI_PROVIDERS;

export interface AiConnection {
  provider: AiProvider;
  apiKey: string;
  model: string;
  /** Gemini only: the user's own server in place of Google's. */
  proxyUrl?: string;
}

/** The saved model, or the default one when it is unset or has since been retired. */
export function pickModel(provider: AiProvider, saved: string | undefined): string {
  const { models } = AI_PROVIDERS[provider];
  return models.find((m) => m.id === saved)?.id ?? models[0].id;
}

/** Who answers while the chosen model is overloaded. Only Gemini needs one: Claude brings its own, the others have not. */
export function standInModel({ provider, model }: AiConnection): string {
  if (provider !== 'gemini') return model;
  return model === 'gemini-3.8-flash' ? 'gemini-3.5-flash-lite' : 'gemini-3.8-flash';
}

export function aiConnection(config: CoachConnectionConfig, provider: AiProvider): AiConnection {
  const [apiKey, model] =
    provider === 'gemini'
      ? [config.geminiApiKey, config.geminiModel]
      : [config.aiKeys[provider], config.aiModels[provider]];
  return { provider, apiKey: (apiKey ?? '').trim(), model: pickModel(provider, model) };
}

/**
 * The AI for machine photos and form videos: the one chosen for the coach, or Gemini when the
 * coach uses something that only answers coach questions. Null when it has no key yet.
 */
export function activeAi(config: CoachConnectionConfig, geminiProxyUrl: string): AiConnection | null {
  const ai = aiConnection(config, isAiProvider(config.mode) ? config.mode : 'gemini');
  if (ai.provider === 'gemini' && geminiProxyUrl.trim()) ai.proxyUrl = geminiProxyUrl.trim().replace(/\/+$/, '');
  return ai.apiKey || ai.proxyUrl ? ai : null;
}
