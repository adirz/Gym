import type { DayEdit, Exercise, GeneratedWorkoutPlan, PrescribedExercisePlan } from '../types/domain';
import { EXTRA_EXERCISE, prescribeExtraExercise } from './adaptive';
import { changeItem, settle, swapExercise, withExercises } from './editPlan';
import { convertRepRange } from './load';

/** Changing a day of the plan before it comes, by hand and for that one time. */

type Context = Parameters<typeof prescribeExtraExercise>[1];

/** Prescription for an exercise the user chose, in place of `old` or on top of the plan. */
export function prescribePicked(
  exercise: Exercise,
  context: Context,
  old?: Pick<PrescribedExercisePlan, 'exercise' | 'prescribedRepMin' | 'prescribedRepMax'>,
  startKg = 0,
): PrescribedExercisePlan {
  const range = old && convertRepRange(old.exercise, exercise, old.prescribedRepMin, old.prescribedRepMax);
  const item = { ...prescribeExtraExercise(exercise, context, range), picked: { startKg } };
  if (startKg <= 0 || startKg === item.prescribedWeightKg) return item;
  // The reps belonged to the other weight, so start at the bottom of the range
  const goalReps = item.prescribedRepMin;
  return { ...item, prescribedWeightKg: startKg, goalReps, suggested: { ...item.suggested, weightKg: startKg, goalReps } };
}

/** What differs between the user's list and the day as the app planned it. */
export function toDayEdit(items: PrescribedExercisePlan[], planned: PrescribedExercisePlan[]): DayEdit {
  const kept = new Set(items.map((i) => i.slotExerciseId));
  return {
    exercises: items.map((i) => ({
      slotExerciseId: i.slotExerciseId,
      exerciseId: i.picked ? i.exercise.id : null,
      startKg: i.picked?.startKg ?? 0,
      changes: i.changes ?? {},
    })),
    removed: planned.map((p) => p.slotExerciseId).filter((id) => !kept.has(id)),
  };
}

/** The day as it is planned now, with the user's changes on top. */
export function applyDayEdit(plan: GeneratedWorkoutPlan, edit: DayEdit, context: Context): GeneratedWorkoutPlan {
  const exById = new Map(context.allExercises.map((e) => [e.id, e]));
  const planned = new Map(plan.exercises.map((p) => [p.slotExerciseId, p]));
  const items: PrescribedExercisePlan[] = [];
  for (const { slotExerciseId, exerciseId, startKg, changes } of edit.exercises) {
    const old = planned.get(slotExerciseId);
    // The plan or the library can have changed since
    if (!old && slotExerciseId !== EXTRA_EXERCISE) continue;
    let item = old;
    const exercise = exerciseId === null ? undefined : exById.get(exerciseId);
    if (exercise) {
      const picked = prescribePicked(exercise, context, old, startKg);
      item = old ? swapExercise([old], 0, picked)[0] : picked;
    }
    if (item) items.push(Object.keys(changes).length > 0 ? changeItem(item, changes) : item);
  }
  // Added to the plan after the user made the changes
  const known = new Set([...edit.exercises.map((e) => e.slotExerciseId), ...edit.removed]);
  items.push(...plan.exercises.filter((p) => !known.has(p.slotExerciseId)));
  return withExercises(plan, settle(items));
}
