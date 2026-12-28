import type { CycleSlot, GeneratedWorkoutPlan, PrescribedExercisePlan } from '../types/domain';
import { estimateExerciseSec, totalSec, workoutTime } from './pace';

/** What the user can change about one exercise before starting. */
export type ExerciseEdit = Partial<
  Pick<
    PrescribedExercisePlan,
    'prescribedSets' | 'prescribedRepMin' | 'prescribedRepMax' | 'prescribedWeightKg' | 'prescribedRestSec' | 'cardio'
  >
>;

/** Works out times again and drops a superset label whose partner is gone or no longer next to it. */
function settle(items: PrescribedExercisePlan[]): PrescribedExercisePlan[] {
  return items.map((item, i) => {
    const group = item.supersetGroup;
    const second = group !== null && items[i - 1]?.supersetGroup === group;
    const first = group !== null && items[i + 1]?.supersetGroup === group;
    return {
      ...item,
      supersetGroup: first || second ? group : null,
      estimatedDurationSec: estimateExerciseSec(item, second),
    };
  });
}

/** Changes what will be done. `suggested` keeps what the app proposed. */
export const editExercise = (items: PrescribedExercisePlan[], index: number, edit: ExerciseEdit) =>
  settle(
    items.map((item, i) => {
      if (i !== index) return item;
      const next = { ...item, ...edit };
      const shift = next.prescribedRepMin - item.prescribedRepMin;
      return {
        ...next,
        goalReps: Math.min(next.prescribedRepMax, Math.max(next.prescribedRepMin, item.goalReps + shift)),
        cardio: next.cardio && { ...next.cardio, durationMin: next.prescribedRepMin },
      };
    }),
  );

export const removeExercise = (items: PrescribedExercisePlan[], index: number) =>
  settle(items.filter((_, i) => i !== index));

export const addExercise = (items: PrescribedExercisePlan[], added: PrescribedExercisePlan) => settle([...items, added]);

export function moveExercise(items: PrescribedExercisePlan[], index: number, by: 1 | -1): PrescribedExercisePlan[] {
  const to = index + by;
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[index], next[to]] = [next[to], next[index]];
  return settle(next);
}

/** Puts another exercise in the same place, with the same number of sets. */
export function swapExercise(
  items: PrescribedExercisePlan[],
  index: number,
  replacement: PrescribedExercisePlan,
): PrescribedExercisePlan[] {
  return settle(
    items.map((item, i) =>
      i === index
        ? {
            ...replacement,
            slotExerciseId: item.slotExerciseId,
            isPrimaryLift: item.isPrimaryLift,
            prescribedSets: replacement.exercise.category === 'aerobic' ? 1 : item.prescribedSets,
            supersetGroup: item.supersetGroup,
            wasSubstitutedFrom: item.wasSubstitutedFrom ?? item.exercise,
          }
        : item,
    ),
  );
}

/** The suggested workout with the user's own list of exercises. */
export function withExercises(plan: GeneratedWorkoutPlan, exercises: PrescribedExercisePlan[]): GeneratedWorkoutPlan {
  const time = workoutTime(exercises, plan.aerobicFinisher);
  const sec = totalSec(time);
  return { ...plan, exercises, time, estimatedTotalMin: sec === 0 ? 0 : Math.max(1, Math.round(sec / 60)) };
}

/** A day outside the plan. Its workouts are saved without a plan day, so they do not move the plan along. */
export const freeSlot = (label: string): CycleSlot => ({
  id: '',
  templateId: '',
  slotOrder: 0,
  label,
  modality: 'hypertrophy_high_rep',
  targetMuscles: [],
  targetRepMin: 8,
  targetRepMax: 12,
  targetRpe: 8.5,
  defaultRestSec: 90,
  aerobicTargetMin: 20,
  exercises: [],
});
