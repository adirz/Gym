import type { GymDatabase } from '../db/database';
import type { AerobicLog, HeartRateLog } from '../types/domain';
import type { generateWorkoutPlan } from './adaptive';
import { estimateMaxHr, judgePulse } from './cardio';
import { learnPace } from './pace';
import { roomForSets } from './volumeTargets';

export type PlanKnowledge = Omit<Parameters<typeof generateWorkoutPlan>[0], 'slot' | 'readiness' | 'recommendedAerobicFinisherMin'>;

/** Exercises where a pulse check of their last session came out high after a proper rest. */
function slowRecoveryExercises(pulses: HeartRateLog[], maxHr: number): Set<string> {
  const lastWorkout = new Map<string, string | null>();
  const slow = new Set<string>();
  for (const p of pulses) {
    if (!p.exerciseId) continue;
    // Newest first: only the latest workout of an exercise counts
    if (!lastWorkout.has(p.exerciseId)) lastWorkout.set(p.exerciseId, p.workoutId);
    if (lastWorkout.get(p.exerciseId) === p.workoutId && judgePulse(p, maxHr) === 'still_high') slow.add(p.exerciseId);
  }
  return slow;
}

/** Everything the engine needs to know about the user and the gym to prescribe sets and weights. */
export function loadPlanKnowledge(db: GymDatabase, gymId: string, nowIso = new Date().toISOString()): PlanKnowledge {
  const profile = db.getUserProfile();
  const allExercises = db.listExercises();
  const maxHr = estimateMaxHr(profile.birthYear, nowIso);
  const exById = new Map(allExercises.map((e) => [e.id, e]));
  const { template, slots } = db.getActiveCycleTemplate();
  const lastCardio = new Map<string, AerobicLog>();
  for (const log of db.listRecentAerobicLogs('')) if (!lastCardio.has(log.exerciseId)) lastCardio.set(log.exerciseId, log);
  return {
    allExercises,
    gymEquipmentMap: db.getGymEquipmentMap(gymId),
    exerciseModels: db.getExerciseModelStates(),
    // Every exercise, so that an automatic swap also finds its own history
    recentHistoryByExercise: db.getLatestSetsByExercise(),
    baselines: db.getStrengthBaselines(),
    bodyweightKg: profile.bodyweightKg,
    unitSystem: profile.unitSystem,
    pace: learnPace(db.listPacedWorkouts(), exById),
    predictionNotes: db.getPredictionNotes(nowIso),
    slowRecovery: slowRecoveryExercises(db.listHeartRateLogs(100), maxHr),
    lastCardio,
    maxHr,
    roomForSets: roomForSets(slots, template.cycleLengthDays, exById),
  };
}
