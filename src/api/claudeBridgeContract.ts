import type { AppLanguage } from '../types/domain';
import type { Turn } from 'gym-illustration-maker';
import type { CoachApiRequest, CoachPermissions } from './protocol';

/**
 * What the app and the Claude bridge say to each other. The bridge (bridge/claudeBridge.ts)
 * runs inside the server that serves the app, so these are same-origin paths.
 */
export const CLAUDE_STATUS_PATH = '/api/claude/status';
export const CLAUDE_COACH_PATH = '/api/claude/coach';
export const CLAUDE_DRAW_PATH = '/api/claude/draw';

export const CLAUDE_MODEL_CHOICES = ['default', 'opus', 'sonnet', 'haiku'] as const;
export type ClaudeModelChoice = (typeof CLAUDE_MODEL_CHOICES)[number];

export type ClaudeProposalScopes = Pick<
  CoachPermissions,
  'allowInsights' | 'allowTrainingChanges' | 'allowCreateTrainingSet'
>;

export interface ClaudeCoachBody {
  request: CoachApiRequest;
  model: ClaudeModelChoice;
  scopes: ClaudeProposalScopes;
  /** Language Claude should answer in. */
  language: AppLanguage;
}

/** One step of drawing an exercise. The bridge writes the question from it. */
export interface ClaudeDrawBody {
  turn: Turn;
  model: ClaudeModelChoice;
}

export interface ClaudeStatus {
  version: string;
  signedIn: boolean;
  /** Claude plan name such as "pro", or null when the sign-in is not a Claude plan. */
  plan: string | null;
}

export interface ClaudeBridgeFailure {
  error: string;
}
