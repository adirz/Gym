import type { Turn } from 'gym-illustration-maker';
import type { AppLanguage } from '../types/domain';
import type { CoachApiRequest, CoachConnectionConfig } from './protocol';
import {
  CLAUDE_COACH_PATH,
  CLAUDE_DRAW_PATH,
  CLAUDE_STATUS_PATH,
  type ClaudeBridgeFailure,
  type ClaudeCoachBody,
  type ClaudeDrawBody,
  type ClaudeStatus,
} from './claudeBridgeContract';

/** App side of the Claude bridge, which runs in the server on the user's own computer. */

const NOT_SERVED_HERE =
  'Claude answers through your home computer. Check that it is on with IronPulse running, and that Tailscale is on if you are away from home. Workouts work without it.';

async function call<T>(path: string, config: CoachConnectionConfig, body: unknown): Promise<T> {
  const code = config.claudePairingCode.trim();
  if (!code) throw new Error('Enter the pairing code shown in the terminal where IronPulse is running.');
  // Header values must be plain ASCII, or fetch refuses to send them.
  const bearer = code.replace(/[^\x21-\x7e]/g, '');
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(`Lost the connection to your computer. ${NOT_SERVED_HERE}`);
  }
  // Any other host answers these paths with its own error page or with the app itself.
  const data = (await res.json().catch(() => null)) as T | ClaudeBridgeFailure | null;
  if (data === null || typeof data !== 'object') throw new Error(NOT_SERVED_HERE);
  if (!res.ok) throw new Error('error' in data && typeof data.error === 'string' ? data.error : NOT_SERVED_HERE);
  return data as T;
}

export const getClaudeStatus = (config: CoachConnectionConfig) => call<ClaudeStatus>(CLAUDE_STATUS_PATH, config, {});

export function askClaudeCoach(
  request: CoachApiRequest,
  config: CoachConnectionConfig,
  language: AppLanguage,
): Promise<unknown> {
  const { allowInsights, allowTrainingChanges, allowCreateTrainingSet } = config.permissions;
  const body: ClaudeCoachBody = {
    request,
    model: config.claudeModel,
    scopes: { allowInsights, allowTrainingChanges, allowCreateTrainingSet },
    language,
  };
  return call(CLAUDE_COACH_PATH, config, body);
}

export function askClaudeToDraw(turn: Turn, config: CoachConnectionConfig): Promise<unknown> {
  const body: ClaudeDrawBody = { turn, model: config.claudeModel };
  return call(CLAUDE_DRAW_PATH, config, body);
}
