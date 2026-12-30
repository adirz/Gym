import { beforeEach, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import type { Exercise, WorkoutExercise, WorkoutSet } from '../types/domain';
import { finalizeAndLearnFromWorkout, prescribeExtraExercise } from './adaptive';
import { freeSlot } from './editPlan';
import { addSet, doneSets, fitToTime, followResult, isExerciseDone, isSetDone, liveExercise, loggedSets, removeSet, secondsLeft, setCount, swapLive, type LiveExercise } from './liveWorkout';
import { resolveLoadSetup } from './load';
import { DEFAULT_PACE, estimateExerciseSec, learnPace, SWITCH_SIDES_SEC } from './pace';
import { loadPlanKnowledge } from './planContext';
import { computeProgressFromDb } from './progress';
import { computeReadinessCheckin } from './readiness';
import { buildTrainingLog } from './trainingLog';

const GYM = 'gym_main';
const NOW = '2026-11-14T18:00:00.000Z';
let db: GymDatabase;
beforeEach(async () => {
  db = await GymDatabase.createInMemory();
});

const exercise = (id: string): Exercise => db.getExerciseById(id)!;
const item = (id: string) =>
  prescribeExtraExercise(exercise(id), {
    slot: freeSlot('Test'),
    readiness: computeReadinessCheckin(
      { hourOfDay: 18, freshness: 3, sleep: 3, soreness: 3, hoursSinceLastWorkout: 48, availableMinutes: 60 },
      db.getReadinessWeights(),
    ),
    ...loadPlanKnowledge(db, GYM, NOW),
  });
const setupOf = (b: LiveExercise) => resolveLoadSetup(b.exercise, db.getGymEquipmentMap(GYM).get(b.exercise.id));
const at = (sec: number) => new Date(Date.parse(NOW) + sec * 1000).toISOString();
const tick = (b: LiveExercise, i: number, reps: number, sec = i * 60, kg = b.sets[i].actualWeightKg) =>
  followResult(
    { ...b, sets: b.sets.map((s, n) => (n === i ? { ...s, actualReps: reps, actualWeightKg: kg, completedAt: at(sec) } : s)) },
    i, setupOf(b), 78,
  );

describe('exercises done one side at a time', () => {
  it('have a left and a right side to tick off for every planned set', () => {
    const pallof = liveExercise(item('ex_pallof_press'));
    expect(pallof.sets.map((s) => [s.setNumber, s.side])).toEqual([
      [1, 'left'], [1, 'right'], [2, 'left'], [2, 'right'], [3, 'left'], [3, 'right'],
    ]);
    expect(setCount(pallof)).toBe(3);
    // Both sides at once, or alternating with a dumbbell in each hand, stays one row
    for (const id of ['ex_bb_bench', 'ex_db_bench']) expect(liveExercise(item(id)).sets.every((s) => s.side === null)).toBe(true);
  });

  it('go to the other side after a short break, with the same weight and reps', () => {
    const pallof = liveExercise(item('ex_pallof_press'));
    const first = tick(pallof, 0, 9, 0, 15);
    expect(first.next.recommendedRestSec).toBe(SWITCH_SIDES_SEC);
    expect(first.block.sets[1]).toMatchObject({ actualWeightKg: 15, actualReps: 9, side: 'right' });
    expect(first.block.sets[2]).toEqual(pallof.sets[2]);
    expect([doneSets(first.block), loggedSets(first.block)]).toEqual([0, 1]);
    const second = tick(first.block, 1, 12);
    expect(doneSets(second.block)).toBe(1);
    // The weaker side decides, whichever came first
    expect(second.next).toEqual(tick({ ...first.block, sets: first.block.sets.map((s, i) => (i === 0 ? { ...s, actualReps: 12 } : s)) }, 1, 9).next);
    expect(second.next.recommendedRestSec).toBeGreaterThanOrEqual(pallof.restSec);
    expect(second.block.sets[2].actualWeightKg).toBe(second.block.sets[3].actualWeightKg);
  });

  it('add, lose, swap and shorten whole sets', () => {
    const pallof = liveExercise(item('ex_pallof_press'));
    expect(addSet(pallof).sets.slice(-2).map((s) => [s.setNumber, s.side])).toEqual([[4, 'left'], [4, 'right']]);
    expect(removeSet(pallof, 2).sets.map((s) => s.setNumber)).toEqual([1, 1, 2, 2]);
    // The side that is done stays
    const half = tick(pallof, 0, 12).block;
    const left = removeSet(half, 1);
    expect(left.sets.map((s) => [s.setNumber, s.side])).toEqual([[1, 'left'], [2, 'left'], [2, 'right'], [3, 'left'], [3, 'right']]);
    const [done, plank] = swapLive(tick(half, 1, 12).block, item('ex_plank'));
    expect([done.sets.length, done.suggested.sets, isExerciseDone(done)]).toEqual([2, 1, true]);
    expect(plank.sets.map((s) => [s.setNumber, s.side])).toEqual([[1, null], [2, null]]);
    const [short] = fitToTime([pallof], [], 60, 'cut').exercises;
    expect(short.sets.map((s) => s.setNumber)).toEqual([1, 1, 2, 2]);
  });

  it('take as long in the workout as the plan says', () => {
    for (const id of ['ex_pallof_press', 'ex_side_plank', 'ex_db_one_arm_row', 'ex_bb_bench']) {
      const planned = item(id);
      expect(Math.abs(secondsLeft([liveExercise(planned)], []) - estimateExerciseSec(planned)), id).toBeLessThanOrEqual(3);
    }
  });

  /** Saves a workout with nothing but this exercise. */
  function save(block: LiveExercise) {
    const we: WorkoutExercise = {
      id: block.weId, workoutId: 'w1', exerciseId: block.exercise.id, substitutedFromExerciseId: null, orderIndex: 0,
      prescribedSets: block.suggested.sets, prescribedRepMin: block.suggested.repMin, prescribedRepMax: block.suggested.repMax,
      prescribedWeightKg: block.suggested.weightKg, prescribedRestSec: block.restSec, adaptationReasons: [], supersetGroup: null,
    };
    const sets: WorkoutSet[] = block.sets.filter(isSetDone).map((s) => ({
      id: s.id, workoutExerciseId: block.weId, setNumber: s.setNumber, side: s.side, setType: 'working',
      prescribedWeightKg: block.suggested.weightKg, prescribedReps: block.suggested.goalReps, actualWeightKg: s.actualWeightKg,
      actualReps: s.actualReps, rir: 0, hitFailure: false, formDegraded: false, setDurationSec: 30, actualRestSec: 15, computedE1rm: 0,
      completedAt: s.completedAt, notes: '',
    }));
    finalizeAndLearnFromWorkout(db, {
      id: 'w1', gymId: GYM, cycleSlotId: null, checkinId: null, modality: 'hypertrophy_high_rep', title: 'Test', startedAt: NOW,
      finishedAt: at(900), durationSec: 900, status: 'completed', sessionRpe: 8, performanceResidual: null, notes: '',
    }, [we], sets, []);
  }

  it('count both sides as one set in volume, score and log, also after a backup', async () => {
    let block = liveExercise(item('ex_pallof_press'));
    [12, 11, 12, 10, 12, 10].forEach((reps, i) => (block = tick(block, i, reps, i * 60, 15).block));
    save(block);
    const copy = await GymDatabase.createInMemory();
    copy.importJsonBackup(db.exportJsonBackup());
    for (const d of [db, copy]) {
      expect(d.getWorkoutDetails('w1').sets.map((s) => [s.setNumber, s.side])).toEqual(block.sets.map((s) => [s.setNumber, s.side]));
      const main = exercise('ex_pallof_press').muscles.find((m) => m.role === 'primary')!.muscleGroup;
      expect(d.getMuscleFatigueStates(at(900)).get(main)!.effectiveSets10d).toBe(3);
      const progress = computeProgressFromDb(d, at(900));
      expect(progress.muscleSets10d.get(main)).toBe(3);
      expect(progress.workoutXp[0]).toMatchObject({ completion: 25, core: 15 });
      expect(buildTrainingLog(d, GYM, { nowIso: at(900), withForecast: false })).toContain('done: 15 kg x 12/11, 12/10, 12/10');
    }
  });

  it('say in the log when only one side was done', () => {
    save(tick(liveExercise(item('ex_pallof_press')), 0, 12, 0, 15).block);
    expect(buildTrainingLog(db, GYM, { nowIso: at(900), withForecast: false })).toContain('15 kg x 12 left only');
    expect(computeProgressFromDb(db, at(900)).workoutXp[0].completion).toBe(0);
  });

  it('do not teach a wrong pace when old workouts do not say which side was done', () => {
    const pallof = exercise('ex_pallof_press');
    const workout = (sides: boolean) => ({
      startedAt: NOW,
      exercises: [{ id: 'we', exerciseId: pallof.id, prescribedRestSec: 60, supersetGroup: null } as WorkoutExercise],
      sets: [0, 1, 2, 3, 4, 5].map((i) => ({
        workoutExerciseId: 'we', setNumber: sides ? Math.floor(i / 2) + 1 : i + 1, side: sides ? (i % 2 ? 'right' : 'left') : null,
        actualReps: 10, completedAt: at(i * 77),
      }) as WorkoutSet),
    });
    const exById = new Map([[pallof.id, pallof]]);
    expect(learnPace([workout(false)], exById)).toEqual(DEFAULT_PACE);
    expect(learnPace([workout(true)], exById).workouts).toBe(1);
  });
});
