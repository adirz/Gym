import { usableIllustration } from '../components/sketch/illustrations';
import {
  ALL_MUSCLE_GROUPS,
  type EquipmentType,
  type ExerciseCategory,
  type MovementPattern,
  type MuscleGroup,
  type ResistanceProfile,
} from '../types/domain';
import { cleanMuscleNames, mainMuscleFor } from '../engine/muscleNames';
import {
  COACH_API_VERSION,
  type ChangeTrainingProposalPayload,
  type CoachApiResponse,
  type CoachPermissions,
  type CoachProposalPayload,
  type CreateTrainingSetProposalPayload,
  type InsightProposalPayload,
} from './protocol';

export const VALID_CATEGORIES = new Set<ExerciseCategory>(['strength', 'aerobic', 'mobility']);

export const VALID_PATTERNS = new Set<MovementPattern>([
  'horizontal_push',
  'incline_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'knee_dominant',
  'hip_hinge',
  'glute_isolation',
  'quad_isolation',
  'hamstring_isolation',
  'calf_raise',
  'lateral_raise',
  'rear_delt',
  'elbow_flexion',
  'elbow_extension',
  'core_flexion',
  'core_stability',
  'carry_loaded',
  'aerobic_low_impact',
  'aerobic_high_impact',
  'aerobic_full_body',
]);

export const VALID_EQUIPMENT = new Set<EquipmentType>([
  'barbell',
  'dumbbell',
  'cable',
  'plate_loaded_machine',
  'pin_loaded_machine',
  'smith_machine',
  'kettlebell',
  'bodyweight',
  'cardio_machine',
  'outdoor_cardio',
]);

export const VALID_PROFILES = new Set<ResistanceProfile>(['ascending', 'descending', 'bell', 'constant']);
export const VALID_MUSCLES = new Set<MuscleGroup>([...ALL_MUSCLE_GROUPS, 'cardio_system']);

export interface ValidationResult {
  valid: boolean;
  coachMessage: string;
  accepted: {
    title: string;
    summary: string;
    payload: CoachProposalPayload;
  }[];
  rejectedReasons: string[];
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeStr(val: unknown, maxLen = 400, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

/**
 * Zero-trust validator & sanitizer for every AI response entering IronPulse.
 * Enforces:
 * 1) Permission scopes (e.g. cannot propose training changes if user disabled that scope)
 * 2) Safe physiological/domain bounds (weight, reps, sets, rest, enums)
 * 3) Valid slot / exercise IDs against the local database allowlist
 */
export function validateCoachApiResponse(
  raw: unknown,
  permissions: CoachPermissions,
  knownSlotIds: Set<string>,
  knownExerciseIds: Set<string>,
): ValidationResult {
  const rejectedReasons: string[] = [];
  const accepted: ValidationResult['accepted'] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      coachMessage: '',
      accepted: [],
      rejectedReasons: ['Response is not a JSON object.'],
    };
  }

  const obj = raw as Partial<CoachApiResponse> & Record<string, unknown>;
  if (obj.protocol && obj.protocol !== COACH_API_VERSION) {
    rejectedReasons.push(`Unsupported protocol "${String(obj.protocol)}"; expected "${COACH_API_VERSION}".`);
  }

  const coachMessage = safeStr(obj.coachMessage, 1200, 'Coach proposals received.');
  const rawProposals = Array.isArray(obj.proposals) ? obj.proposals : [];

  for (let i = 0; i < rawProposals.length; i++) {
    const item = rawProposals[i] as Record<string, unknown> | undefined;
    if (!item || typeof item !== 'object' || !item.payload || typeof item.payload !== 'object') {
      rejectedReasons.push(`Proposal #${i + 1} missing payload object.`);
      continue;
    }

    const p = item.payload as Record<string, unknown>;
    const kind = p.kind;
    const title = safeStr(item.title, 120, 'AI Proposal');
    const summary = safeStr(item.summary, 300, '');

    if (kind === 'insight') {
      if (!permissions.allowInsights) {
        rejectedReasons.push(`Blocked insight "${title}" (permission disabled).`);
        continue;
      }
      const cat = ['harmony', 'progression', 'recovery', 'aerobics', 'form'].includes(String(p.category))
        ? (p.category as InsightProposalPayload['category'])
        : 'harmony';
      const sev = ['info', 'tip', 'warning'].includes(String(p.severity))
        ? (p.severity as InsightProposalPayload['severity'])
        : 'tip';
      const payload: InsightProposalPayload = {
        kind: 'insight',
        category: cat,
        severity: sev,
        headline: safeStr(p.headline, 140, title),
        details: safeStr(p.details, 800, summary),
        metricsReferenced: Array.isArray(p.metricsReferenced)
          ? p.metricsReferenced.map((x) => safeStr(x, 60)).filter(Boolean).slice(0, 6)
          : [],
      };
      accepted.push({ title, summary: summary || payload.headline, payload });
    } else if (kind === 'change_training') {
      if (!permissions.allowTrainingChanges) {
        rejectedReasons.push(`Blocked training change "${title}" (permission disabled).`);
        continue;
      }
      const action = String(p.action);
      if (
        !['update_slot_exercise', 'replace_slot_exercise', 'add_exercise_to_slot', 'update_slot_cardio'].includes(
          action,
        )
      ) {
        rejectedReasons.push(`Proposal "${title}" has unsupported training action "${action}".`);
        continue;
      }
      const targetSlotId = safeStr(p.targetSlotId, 80);
      if (!targetSlotId || !knownSlotIds.has(targetSlotId)) {
        rejectedReasons.push(`Proposal "${title}" references unknown cycle slot "${targetSlotId}".`);
        continue;
      }

      const exerciseId = p.exerciseId ? safeStr(p.exerciseId, 80) : undefined;
      const newExerciseId = p.newExerciseId ? safeStr(p.newExerciseId, 80) : undefined;
      if (newExerciseId && !knownExerciseIds.has(newExerciseId)) {
        rejectedReasons.push(`Proposal "${title}" references unknown exercise "${newExerciseId}".`);
        continue;
      }
      if (action === 'replace_slot_exercise' && !newExerciseId) {
        rejectedReasons.push(`Proposal "${title}" does not say which exercise to use instead.`);
        continue;
      }
      if (action === 'add_exercise_to_slot' && (!exerciseId || !knownExerciseIds.has(exerciseId))) {
        rejectedReasons.push(`Proposal "${title}" must reference a valid exerciseId to add.`);
        continue;
      }

      const repMin = p.newRepMin !== undefined ? Math.round(clampNum(p.newRepMin, 1, 50, 8)) : undefined;
      const repMax =
        p.newRepMax !== undefined
          ? Math.round(clampNum(p.newRepMax, repMin ?? 1, 60, Math.max(repMin ?? 8, 12)))
          : undefined;

      const payload: ChangeTrainingProposalPayload = {
        kind: 'change_training',
        action: action as ChangeTrainingProposalPayload['action'],
        targetSlotId,
        targetSlotLabel: p.targetSlotLabel ? safeStr(p.targetSlotLabel, 80) : undefined,
        slotExerciseId: p.slotExerciseId ? safeStr(p.slotExerciseId, 80) : undefined,
        exerciseId,
        newExerciseId,
        newSets: p.newSets !== undefined ? Math.round(clampNum(p.newSets, 1, 10, 3)) : undefined,
        newRepMin: repMin,
        newRepMax: repMax,
        newRestSec: p.newRestSec !== undefined ? Math.round(clampNum(p.newRestSec, 0, 420, 90)) : undefined,
        newAerobicTargetMin:
          p.newAerobicTargetMin !== undefined
            ? Math.round(clampNum(p.newAerobicTargetMin, 0, 120, 20))
            : undefined,
        weightAdjustmentPct:
          p.weightAdjustmentPct !== undefined
            ? Number(clampNum(p.weightAdjustmentPct, -25, 15, 0).toFixed(1))
            : undefined,
        rationale: safeStr(p.rationale, 500, summary),
      };
      accepted.push({ title, summary: summary || payload.rationale, payload });
    } else if (kind === 'create_training_set') {
      if (!permissions.allowCreateTrainingSet) {
        rejectedReasons.push(`Blocked new training/set "${title}" (permission disabled).`);
        continue;
      }
      const name = safeStr(p.name, 100);
      if (!name) {
        rejectedReasons.push(`Proposal "${title}" missing exercise/machine name.`);
        continue;
      }
      const category = VALID_CATEGORIES.has(p.category as ExerciseCategory)
        ? (p.category as ExerciseCategory)
        : 'strength';
      const movementPattern = VALID_PATTERNS.has(p.movementPattern as MovementPattern)
        ? (p.movementPattern as MovementPattern)
        : category === 'aerobic'
          ? 'aerobic_low_impact'
          : 'horizontal_push';
      const equipmentType = VALID_EQUIPMENT.has(p.equipmentType as EquipmentType)
        ? (p.equipmentType as EquipmentType)
        : 'pin_loaded_machine';
      const resistanceProfile = VALID_PROFILES.has(p.resistanceProfile as ResistanceProfile)
        ? (p.resistanceProfile as ResistanceProfile)
        : 'bell';
      const primaryMuscles = cleanMuscleNames(p.primaryMuscles);
      const secondaryMuscles = cleanMuscleNames(p.secondaryMuscles).filter((m) => !primaryMuscles.includes(m));
      const rawSlot = p.targetSlotId ? safeStr(p.targetSlotId, 80) : null;
      const targetSlotId = rawSlot && knownSlotIds.has(rawSlot) ? rawSlot : null;

      const payload: CreateTrainingSetProposalPayload = {
        kind: 'create_training_set',
        name,
        aliases: Array.isArray(p.aliases)
          ? p.aliases.map((a) => safeStr(a, 50)).filter(Boolean).slice(0, 6)
          : [],
        category,
        movementPattern,
        equipmentType,
        stabilityTier: Math.round(clampNum(p.stabilityTier, 1, 4, 1)) as 1 | 2 | 3 | 4,
        resistanceProfile,
        isUnilateral: Boolean(p.isUnilateral),
        defaultIncrementKg: Number(clampNum(p.defaultIncrementKg, 0, 20, 2.5).toFixed(2)),
        conversionFactor: Number(clampNum(p.conversionFactor, 0.1, 3.0, 0.9).toFixed(2)),
        primaryMuscles:
          primaryMuscles.length > 0
            ? primaryMuscles
            : [category === 'aerobic' ? 'cardio_system' : mainMuscleFor(movementPattern)],
        secondaryMuscles,
        instructions: safeStr(p.instructions, 500, ''),
        initialSets: Math.round(clampNum(p.initialSets, 1, 10, 3)),
        initialWeightKg: Number(clampNum(p.initialWeightKg, 0, 500, 20).toFixed(1)),
        initialReps: Math.round(clampNum(p.initialReps, 1, 100, 10)),
        initialRestSec: Math.round(clampNum(p.initialRestSec, 0, 420, 90)),
        targetSlotId,
        imagePath: typeof p.imagePath === 'string' ? p.imagePath : null,
        confidence: p.confidence !== undefined ? Number(clampNum(p.confidence, 0, 1, 0.85).toFixed(2)) : undefined,
        illustration: usableIllustration(p.illustration),
        // `existingExerciseId` is left out on purpose: that decision belongs to the user
        matchedExerciseId: knownExerciseIds.has(String(p.matchedExerciseId)) ? String(p.matchedExerciseId) : undefined,
        distinctName: safeStr(p.distinctName, 100) || undefined,
        difference: safeStr(p.difference, 300) || undefined,
        rationale: safeStr(p.rationale, 500, summary),
      };
      accepted.push({ title: title || `New: ${name}`, summary: summary || payload.rationale, payload });
    } else {
      rejectedReasons.push(`Proposal #${i + 1} has unknown kind "${String(kind)}".`);
    }
  }

  return {
    valid: accepted.length > 0 || (rawProposals.length === 0 && Boolean(coachMessage)),
    coachMessage,
    accepted,
    rejectedReasons,
  };
}
