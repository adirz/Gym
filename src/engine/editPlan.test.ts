import { beforeAll, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import type { GeneratedWorkoutPlan } from '../types/domain';
import { generateWorkoutPlan, prescribeExtraExercise } from './adaptive';
import { addExercise, editExercise, freeSlot, moveExercise, removeExercise, swapExercise, withExercises } from './editPlan';
import { computeReadinessCheckin } from './readiness';

let db: GymDatabase;
beforeAll(async () => {
  db = await GymDatabase.createInMemory();
});

const context = (minutes: number, slot = db.getActiveCycleTemplate().slots[0]) => ({
  slot,
  readiness: computeReadinessCheckin(
    { hourOfDay: 18, freshness: 4, sleep: 4, soreness: 2, hoursSinceLastWorkout: 48, availableMinutes: minutes },
    db.getReadinessWeights(),
  ),
  allExercises: db.listExercises(),
  gymEquipmentMap: db.getGymEquipmentMap('gym_main'),
  exerciseModels: db.getExerciseModelStates(),
  recentHistoryByExercise: db.getLatestSetsByExercise(),
  baselines: db.getStrengthBaselines(),
  bodyweightKg: 78,
});
const names = (p: { exercise: { id: string } }[]) => p.map((e) => e.exercise.id);

describe('editing a workout before it starts', () => {
  let plan: GeneratedWorkoutPlan;
  beforeAll(() => {
    plan = generateWorkoutPlan(context(90));
  });

  it('keeps the generated time when nothing is changed', () => {
    expect(withExercises(plan, editExercise(plan.exercises, 0, {})).estimatedTotalMin).toBe(plan.estimatedTotalMin);
  });

  it('changes sets and rest and works out the time again', () => {
    const more = withExercises(plan, editExercise(plan.exercises, 0, { prescribedSets: plan.exercises[0].prescribedSets + 2 }));
    expect(more.exercises[0].prescribedSets).toBe(plan.exercises[0].prescribedSets + 2);
    expect(more.estimatedTotalMin).toBeGreaterThan(plan.estimatedTotalMin);
    const shortRest = withExercises(plan, editExercise(plan.exercises, 0, { prescribedRestSec: 60 }));
    expect(shortRest.estimatedTotalMin).toBeLessThan(plan.estimatedTotalMin);
    expect(plan.exercises[0].prescribedRestSec).toBeGreaterThan(60);
  });

  it('moves, removes, adds and swaps exercises', () => {
    const list = plan.exercises;
    const [a, b, ...rest] = names(list);
    expect(names(moveExercise(list, 0, 1))).toEqual([b, a, ...rest]);
    expect(moveExercise(list, 0, -1)).toBe(list);
    expect(names(removeExercise(list, 0))).toEqual([b, ...rest]);

    const plank = prescribeExtraExercise(db.getExerciseById('ex_plank')!, context(90));
    expect(names(addExercise(list, plank))).toEqual([a, b, ...rest, 'ex_plank']);

    const other = prescribeExtraExercise(db.getExerciseById('ex_db_bench')!, context(90));
    const swapped = swapExercise(list, 0, other)[0];
    expect(swapped).toMatchObject({
      prescribedSets: list[0].prescribedSets,
      slotExerciseId: list[0].slotExerciseId,
      isPrimaryLift: list[0].isPrimaryLift,
    });
    expect(swapped.exercise.id).toBe('ex_db_bench');
    expect(swapped.wasSubstitutedFrom?.id).toBe(a);
  });

  it('drops a superset label once the partner is gone', () => {
    const short = generateWorkoutPlan(context(25));
    const paired = short.exercises.findIndex((e) => e.supersetGroup);
    expect(short.exercises.filter((e) => e.supersetGroup)).toHaveLength(2);
    expect(removeExercise(short.exercises, paired).some((e) => e.supersetGroup)).toBe(false);
  });

  it('builds a workout from nothing', () => {
    const empty = generateWorkoutPlan(context(60, freeSlot('My workout')));
    expect(withExercises(empty, []).estimatedTotalMin).toBe(0);
    const squat = prescribeExtraExercise(db.getExerciseById('ex_bb_back_squat')!, context(60, freeSlot('My workout')));
    expect(squat.prescribedWeightKg).toBeGreaterThan(20);
    expect(withExercises(empty, addExercise([], squat)).estimatedTotalMin).toBeGreaterThan(3);
  });
});
