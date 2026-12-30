import type { Illustration } from 'gym-illustration-maker';
import type { AiProvider, NewerAiProvider } from '../ai/providers';
import type { ClaudeModelChoice } from './claudeBridgeContract';
import type {
  EquipmentType,
  ExerciseCategory,
  MovementPattern,
  MuscleGroup,
  ResistanceProfile,
  SlotModality,
  UnitSystem,
} from '../types/domain';

export const COACH_API_VERSION = 'ironpulse-coach-v1';

export type CoachProviderMode = AiProvider | 'claude_subscription' | 'custom_http' | 'manual_json';

export interface CoachPermissions {
  allowInsights: boolean;
  allowTrainingChanges: boolean;
  allowCreateTrainingSet: boolean;
  shareWorkoutHistory: boolean;
  shareMuscleFatigue: boolean;
  shareReadinessModel: boolean;
}

export const DEFAULT_COACH_PERMISSIONS: CoachPermissions = {
  allowInsights: true,
  allowTrainingChanges: true,
  allowCreateTrainingSet: true,
  shareWorkoutHistory: true,
  shareMuscleFatigue: true,
  shareReadinessModel: true,
};

export interface CoachConnectionConfig {
  mode: CoachProviderMode;
  endpointUrl: string;
  bearerToken: string;
  geminiApiKey: string;
  geminiModel: string;
  /** Unlocks the Claude bridge on the user's own computer. Not a Claude credential. */
  claudePairingCode: string;
  claudeModel: ClaudeModelChoice;
  /** Keys that spend the user's money, so they stay out of the database and its backups. */
  aiKeys: Partial<Record<NewerAiProvider, string>>;
  aiModels: Partial<Record<NewerAiProvider, string>>;
  permissions: CoachPermissions;
}

/**
 * Strictly READ-ONLY context snapshot exposed to the Coach API.
 * Never includes credentials, raw SQLite handles, or mutation callbacks.
 */
export interface CoachContextSnapshot {
  protocol: typeof COACH_API_VERSION;
  generatedAt: string;
  profile: {
    unitSystem: UnitSystem;
    bodyweightKg: number;
    planName: string;
    cycleLengthDays: number;
    aerobicWeeklyTargetMin: number;
    activeGymName: string;
  };
  cycleSlots: {
    id: string;
    slotOrder: number;
    label: string;
    modality: SlotModality;
    targetMuscles: MuscleGroup[];
    defaultRestSec: number;
    aerobicTargetMin: number;
    exercises: {
      slotExerciseId: string;
      exerciseId: string;
      exerciseName: string;
      defaultSets: number;
      /** For timed holds repMin and repMax are seconds. */
      unit: 'reps' | 'seconds';
      repMin: number;
      repMax: number;
      isPrimaryLift: boolean;
    }[];
  }[];
  muscleRecovery?: {
    muscleGroup: MuscleGroup;
    recoveryPct: number;
    effectiveSets10d: number;
    targetSets10d?: { min: number; max: number };
  }[];
  recentWorkouts?: {
    date: string;
    title: string;
    modality: SlotModality;
    durationMin: number;
    sessionRpe: number | null;
    performanceResidualPct: number | null;
  }[];
  /**
   * The last workouts as text: plan and result of every set, notes, pulse checks with their moment,
   * cardio settings, and the coming days as planned now.
   */
  trainingLog?: string;
  trackedLifts?: {
    exerciseId: string;
    exerciseName: string;
    /** Weight moved. Pull-ups and dips include the athlete's bodyweight. */
    currentE1rmKg: number;
    includesBodyweight: boolean;
    enduranceSlopeAlpha: number;
    consecutiveSuccesses: number;
    consecutiveFailures: number;
  }[];
  readinessInsights?: string[];
  availableExerciseCatalog: {
    id: string;
    name: string;
    category: ExerciseCategory;
    movementPattern: MovementPattern;
    equipmentType: EquipmentType;
  }[];
}

export type CoachProposalKind = 'insight' | 'change_training' | 'create_training_set';

export interface InsightProposalPayload {
  kind: 'insight';
  category: 'harmony' | 'progression' | 'recovery' | 'aerobics' | 'form';
  severity: 'info' | 'tip' | 'warning';
  headline: string;
  details: string;
  metricsReferenced: string[];
}

export interface ChangeTrainingProposalPayload {
  kind: 'change_training';
  action: 'update_slot_exercise' | 'replace_slot_exercise' | 'add_exercise_to_slot' | 'update_slot_cardio';
  targetSlotId: string;
  targetSlotLabel?: string;
  slotExerciseId?: string;
  exerciseId?: string;
  newExerciseId?: string;
  newSets?: number;
  newRepMin?: number;
  newRepMax?: number;
  newRestSec?: number;
  newAerobicTargetMin?: number;
  weightAdjustmentPct?: number;
  rationale: string;
}

export interface CreateTrainingSetProposalPayload {
  kind: 'create_training_set';
  name: string;
  aliases: string[];
  category: ExerciseCategory;
  movementPattern: MovementPattern;
  equipmentType: EquipmentType;
  stabilityTier: 1 | 2 | 3 | 4;
  resistanceProfile: ResistanceProfile;
  isUnilateral: boolean;
  defaultIncrementKg: number;
  conversionFactor: number;
  primaryMuscles: MuscleGroup[];
  secondaryMuscles: MuscleGroup[];
  instructions: string;
  /** Proposed initial working set prescription */
  initialSets: number;
  initialWeightKg: number;
  initialReps: number;
  initialRestSec: number;
  targetSlotId: string | null;
  imagePath: string | null;
  confidence?: number;
  /** A drawing in the format of Gym-illustration-maker. Without one the connected AI makes it. */
  illustration?: Illustration;
  /** The exercise in the catalog that is done on this machine, when there is one. */
  matchedExerciseId?: string;
  /** With a match: a name that tells the two machines apart. */
  distinctName?: string;
  /** With a match: what looks different on this machine. */
  difference?: string;
  /** Set only by the user: this is the machine they already have, so nothing new is created. */
  existingExerciseId?: string;
  rationale: string;
}

export type CoachProposalPayload =
  | InsightProposalPayload
  | ChangeTrainingProposalPayload
  | CreateTrainingSetProposalPayload;

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'reverted';

export interface CoachProposal {
  id: string;
  kind: CoachProposalKind;
  title: string;
  summary: string;
  source: 'gemini_api' | 'claude_api' | 'openai_api' | 'xai_api' | 'claude_subscription' | 'custom_http_api' | 'manual_json' | 'photo_vision' | 'form_video';
  status: ProposalStatus;
  payload: CoachProposalPayload;
  mediaPath: string | null;
  beforeSnapshot: Record<string, unknown> | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface CoachAuditEntry {
  id: string;
  proposalId: string | null;
  action: string;
  actor: 'user_approved' | 'user_rejected' | 'user_reverted' | 'api_connected';
  summary: string;
  createdAt: string;
}

export type CoachRequestIntent =
  | 'connect_handshake'
  | 'generate_insights'
  | 'propose_training_changes'
  | 'create_training_set'
  | 'general_coach';

export interface CoachApiRequest {
  protocol: typeof COACH_API_VERSION;
  intent: CoachRequestIntent;
  userMessage: string;
  context: CoachContextSnapshot;
  imageAttachment?: {
    mimeType: string;
    base64: string;
  };
}

export interface CoachApiResponse {
  protocol: typeof COACH_API_VERSION;
  coachMessage: string;
  proposals: {
    title: string;
    summary: string;
    payload: CoachProposalPayload;
  }[];
}
