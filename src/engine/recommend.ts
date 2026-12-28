import type { CycleSlot, Exercise, GymEquipment, MuscleGroup } from '../types/domain';
import { MUSCLE_SET_TARGETS_10D, sumMuscleSets } from './volumeTargets';

/** What is already in the workout an exercise is added to. */
export interface WorkoutItem {
  exercise: Exercise;
  sets: number;
}

export interface Recommendation {
  exercise: Exercise;
  /** The muscle that asks for it most, with its sets in 10 days and the goal for them. */
  muscle: MuscleGroup;
  sets: number;
  min: number;
  max: number;
}

export interface RecommendInput {
  /** The days of the plan in use. */
  slots: CycleSlot[];
  /** The day the exercise is for. Its planned exercises are replaced by `items`. */
  slot: CycleSlot;
  items: WorkoutItem[];
  /** The next day of the plan: its muscles should arrive fresh. */
  nextSlot: CycleSlot | null;
  exercises: Exercise[];
  gym: Map<string, GymEquipment>;
  /** Sets per muscle really done in the last 10 days. Null while the history is shorter than that. */
  done10d: Map<MuscleGroup, number> | null;
  /** Exercises the user has done before. */
  known: Set<string>;
  limit?: number;
}

const ADDED_SETS = 3;
const primaries = (e: Exercise) => e.muscles.filter((m) => m.role === 'primary' && m.muscleGroup !== 'cardio_system').map((m) => m.muscleGroup);

/** Sets per muscle in 10 days when the plan is followed and today goes as it stands now. */
export function setsIn10Days({ slots, slot, items, done10d, exercises }: Pick<RecommendInput, 'slots' | 'slot' | 'items' | 'done10d' | 'exercises'>): Map<MuscleGroup, number> {
  const byId = new Map(exercises.map((e) => [e.id, e]));
  const today = sumMuscleSets(items.map((i) => ({ muscles: i.exercise.muscles, sets: i.sets })));
  const others = sumMuscleSets(
    slots
      .filter((s) => s.id !== slot.id)
      .flatMap((s) => s.exercises.map((e) => ({ muscles: byId.get(e.exerciseId)?.muscles ?? [], sets: e.defaultSets }))),
  );
  const scale = 10 / Math.max(1, slots.length);
  const total = new Map<MuscleGroup, number>();
  for (const muscle of Object.keys(MUSCLE_SET_TARGETS_10D) as MuscleGroup[]) {
    const now = today.get(muscle)?.effective ?? 0;
    const planned = (others.get(muscle)?.effective ?? 0) * scale + now;
    // Days that were skipped leave a gap that the plan alone does not show
    total.set(muscle, done10d ? Math.min(planned, (done10d.get(muscle) ?? 0) + now) : planned);
  }
  return total;
}

/**
 * Exercises worth adding to a day: for the muscles that get the fewest sets for their goal, that
 * belong to the day, and that the next day does not need.
 */
export function recommendExercises(input: RecommendInput): Recommendation[] {
  const { slot, items, nextSlot, exercises, gym, known, limit = 6 } = input;
  const byId = new Map(exercises.map((e) => [e.id, e]));
  const sets = setsIn10Days(input);
  const before = new Map(sets);
  const today = sumMuscleSets(items.map((i) => ({ muscles: i.exercise.muscles, sets: i.sets })));
  const ofToday = new Set([...slot.targetMuscles, ...items.flatMap((i) => primaries(i.exercise))]);
  const ofNextDay = new Set((nextSlot?.exercises ?? []).flatMap((e) => primaries(byId.get(e.exerciseId) ?? ({ muscles: [] } as unknown as Exercise))));
  const inWorkout = new Set(items.map((i) => i.exercise.id));
  const patterns = new Set(items.map((i) => i.exercise.movementPattern));
  const chosenPatterns = new Set<string>();

  /** 0 = has all it can use, 1 = at the lowest useful number, rising to 2.5 for a muscle that gets nothing. */
  const need = (m: MuscleGroup) => {
    const { min, max } = MUSCLE_SET_TARGETS_10D[m]!;
    const n = sets.get(m) ?? 0;
    return n < min ? 1 + (1.5 * (min - n)) / min : Math.max(-1, (max - n) / (max - min));
  };
  const score = (e: Exercise): number => {
    const main = primaries(e);
    const share = (test: (m: MuscleGroup) => boolean) => main.filter(test).length / main.length;
    const helpers = e.muscles.filter((m) => m.role === 'secondary' && MUSCLE_SET_TARGETS_10D[m.muscleGroup]);
    return (
      main.reduce((sum, m) => sum + need(m), 0) / main.length +
      (helpers.length ? (0.2 * helpers.reduce((sum, m) => sum + need(m.muscleGroup), 0)) / helpers.length : 0) +
      (ofToday.size ? 0.7 * share((m) => ofToday.has(m)) : 0) -
      1.6 * share((m) => ofNextDay.has(m)) -
      0.5 * share((m) => (today.get(m)?.effective ?? 0) >= 10) -
      (patterns.has(e.movementPattern) ? 0.15 : 0) -
      (chosenPatterns.has(e.movementPattern) ? 0.5 : 0) +
      (known.has(e.id) ? 0.1 : 0)
    );
  };

  const pool = exercises.filter(
    (e) =>
      e.category === 'strength' &&
      !inWorkout.has(e.id) &&
      gym.get(e.id)?.isAvailable !== false &&
      primaries(e).length > 0 &&
      primaries(e).every((m) => MUSCLE_SET_TARGETS_10D[m]),
  );
  const result: Recommendation[] = [];
  while (result.length < limit && pool.length > 0) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((e, i) => {
      const s = score(e);
      if (s > bestScore) [best, bestScore] = [i, s];
    });
    const [exercise] = pool.splice(best, 1);
    const muscle = primaries(exercise).reduce((a, b) => (need(b) > need(a) ? b : a));
    result.push({ exercise, muscle, sets: Math.round((before.get(muscle) ?? 0) * 2) / 2, ...MUSCLE_SET_TARGETS_10D[muscle]! });
    // The next one is for something else, as if this one had been added
    chosenPatterns.add(exercise.movementPattern);
    for (const m of exercise.muscles) if (sets.has(m.muscleGroup)) sets.set(m.muscleGroup, sets.get(m.muscleGroup)! + m.activationWeight * ADDED_SETS);
  }
  return result;
}
