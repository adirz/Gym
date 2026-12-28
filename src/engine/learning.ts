import type {
  Exercise,
  ExerciseModelState,
  SlotModality,
  StrengthBaseline,
  WorkoutExercise,
  WorkoutSet,
} from '../types/domain';
import { toSystemLoad, usesStrengthModel } from './load';
import { clamp, computeSetE1rm, sessionE1rmFromSets } from './math';

/**
 * What the app concludes from a workout. The user only enters weight and reps; how much was left
 * follows from the plan, the result and how hard the whole workout felt. Finishing a workout,
 * replaying the history and looking ahead all use these functions, so they always agree.
 */

/** Reps the plan wants to leave in the tank. */
export const targetRirFor = (modality: SlotModality): number => (modality === 'strength_heavy' ? 1.5 : 1);

/** Effort of a workout that went as planned. */
export const EFFORT_AS_PLANNED = 8;

/** Everything felt this much easier than planned: the weights were too light. */
export const EASY_RIR_MARGIN = 1.25;

export interface WorkoutResult {
  modality: SlotModality;
  sessionRpe: number | null;
  finishedAt: string;
  exercises: WorkoutExercise[];
  sets: WorkoutSet[];
}

/** Fills in reps left and missed sets. */
export function inferEffort(result: WorkoutResult, exById: Map<string, Exercise>, bodyweightKg: number): WorkoutSet[] {
  const weById = new Map(result.exercises.map((we) => [we.id, we]));
  const targetRir = targetRirFor(result.modality);
  const felt = clamp(targetRir + ((EFFORT_AS_PLANNED - (result.sessionRpe ?? EFFORT_AS_PLANNED)) * 0.5), 0, 4);
  return result.sets.map((s) => {
    const we = weById.get(s.workoutExerciseId);
    const ex = we && exById.get(we.exerciseId);
    if (!we || !ex) return { ...s, rir: felt, hitFailure: false };
    const body = s.bodyweightKg || bodyweightKg;
    const moved = toSystemLoad(ex, s.actualWeightKg, body);
    const planned = toSystemLoad(ex, s.prescribedWeightKg, body);
    // Fewer reps with more weight than planned is a choice, not a miss
    const missed =
      s.actualReps < we.prescribedRepMin &&
      (!usesStrengthModel(ex) || computeSetE1rm(moved, s.actualReps, 0) < computeSetE1rm(planned, we.prescribedRepMin, 0));
    return { ...s, rir: missed ? 0 : felt, hitFailure: missed };
  });
}

export interface LearnedResult {
  /** With the estimated 1RM of every set. */
  sets: WorkoutSet[];
  /** With the prediction error of every exercise. */
  exercises: WorkoutExercise[];
  /** New states of the lifts that were trained. */
  states: ExerciseModelState[];
  /** Mean prediction error, null when nothing could be predicted. */
  performanceResidual: number | null;
  /**
   * The same for lifts the app has seen before. Only these say something about the day itself; on
   * the first time the starting weight may simply have been out of date.
   */
  readinessResidual: number | null;
}

const mean = (values: number[]): number | null =>
  values.length > 0 ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4)) : null;

/** Compares plan and result and updates the strength model. Expects sets with reps left filled in. */
export function learnFromWorkout(
  states: Map<string, ExerciseModelState>,
  result: WorkoutResult,
  exById: Map<string, Exercise>,
  bodyweightKg: number,
): LearnedResult {
  const exIdByWe = new Map(result.exercises.map((we) => [we.id, we.exerciseId]));
  const sets = result.sets.map((s) => {
    const ex = exById.get(exIdByWe.get(s.workoutExerciseId) ?? '');
    const body = s.bodyweightKg || bodyweightKg;
    const moved = ex && usesStrengthModel(ex) ? toSystemLoad(ex, s.actualWeightKg, body) : 0;
    return { ...s, bodyweightKg: body, computedE1rm: Number(computeSetE1rm(moved, s.actualReps, s.rir).toFixed(2)) };
  });

  const changed: ExerciseModelState[] = [];
  const errors: number[] = [];
  const seenBefore: number[] = [];

  const exercises = result.exercises.map((we): WorkoutExercise => {
    const ex = exById.get(we.exerciseId);
    const done = sets.filter((s) => s.workoutExerciseId === we.id && s.setType === 'working' && s.computedE1rm > 0);
    if (!ex || done.length === 0) return { ...we, predictionError: null };
    const prev = states.get(we.exerciseId);
    const knownFromApp = prev !== undefined && prev.baselineSource === undefined && prev.lastPerformedAt !== null;
    const isGuess = !prev || prev.currentE1rm <= 0 || prev.baselineSource === 'estimate';

    const session = sessionE1rmFromSets(done.map((s) => (s.formDegraded ? s.computedE1rm * 0.94 : s.computedE1rm)));
    const plannedKg = toSystemLoad(ex, we.prescribedWeightKg, done[0].bodyweightKg);
    const expected = computeSetE1rm(plannedKg, done[0].prescribedReps, targetRirFor(result.modality));
    const error = expected > 0 ? Number(((session - expected) / expected).toFixed(4)) : null;
    if (error !== null && !isGuess) {
      errors.push(clamp(error, -0.2, 0.2));
      if (knownFromApp) seenBefore.push(clamp(error, -0.2, 0.2));
    }

    // A guess is dropped at the first real result. The starting log may be old, so it gives way fast.
    const rate = isGuess ? 1 : knownFromApp ? 0.35 : 0.6;
    const e1rm = (1 - rate) * (prev?.currentE1rm ?? 0) + rate * session;

    let alpha = prev?.enduranceSlopeAlpha ?? 1;
    const avgReps = done.reduce((a, s) => a + s.actualReps, 0) / done.length;
    if (knownFromApp && avgReps >= 10) {
      alpha = clamp(0.8 * alpha + 0.2 * clamp(session / prev.currentE1rm, 0.88, 1.12), 0.88, 1.12);
    }
    const missed = done.some((s) => s.hitFailure);
    changed.push({
      exerciseId: we.exerciseId,
      currentE1rm: Number(e1rm.toFixed(2)),
      enduranceSlopeAlpha: Number(alpha.toFixed(3)),
      consecutiveSuccesses: !missed && done.every((s) => !s.formDegraded) ? (prev?.consecutiveSuccesses ?? 0) + 1 : 0,
      consecutiveFailures: missed ? (prev?.consecutiveFailures ?? 0) + 1 : 0,
      lastPerformedAt: result.finishedAt,
      updatedAt: result.finishedAt,
    });
    return { ...we, predictionError: isGuess ? null : error };
  });

  return { sets, exercises, states: changed, performanceResidual: mean(errors), readinessResidual: mean(seenBefore) };
}

/** The latest prediction error of a lift. */
export interface PredictionNote {
  exerciseId: string;
  error: number;
  at: string;
}

/** Most a wrong prediction may move the weight of another lift. */
const MAX_TRANSFER = 0.05;

/**
 * If the bench press was much easier than predicted, the incline press planned for next week
 * probably is too. Returns the correction for a lift that has not been trained since.
 */
export function transferFromRelated(
  target: Exercise,
  lastPerformedAt: string | null,
  baselineSource: StrengthBaseline['source'] | undefined,
  notes: PredictionNote[],
  exById: Map<string, Exercise>,
): { share: number; from: Exercise | null } {
  const mainMuscles = new Set(target.muscles.filter((m) => m.role === 'primary').map((m) => m.muscleGroup));
  let weights = 0;
  let sum = 0;
  let from: { ex: Exercise; pull: number } | null = null;
  for (const n of notes) {
    if (n.exerciseId === target.id || (lastPerformedAt && n.at <= lastPerformedAt)) continue;
    const other = exById.get(n.exerciseId);
    if (!other) continue;
    const weight =
      other.movementPattern === target.movementPattern
        ? 0.5
        : other.muscles.some((m) => m.role === 'primary' && mainMuscles.has(m.muscleGroup))
          ? 0.4
          : // The whole starting log may be out of date, whatever the muscle
            baselineSource === 'log'
            ? 0.15
            : 0;
    const pull = weight * clamp(n.error, -0.15, 0.15);
    weights += weight;
    sum += pull;
    if (pull !== 0 && (!from || Math.abs(pull) > Math.abs(from.pull))) from = { ex: other, pull };
  }
  const share = clamp(sum / (weights + 1.5), -MAX_TRANSFER, MAX_TRANSFER);
  // Name a lift that points the same way as the correction
  return { share, from: from && Math.sign(from.pull) === Math.sign(share) ? from.ex : null };
}
