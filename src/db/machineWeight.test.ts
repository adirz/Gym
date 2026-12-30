import { beforeEach, describe, expect, it } from 'vitest';
import { finalizeAndLearnFromWorkout } from '../engine/adaptive';
import { GymDatabase } from './database';

const GYM = 'gym_main';
let db: GymDatabase;
beforeEach(async () => {
  db = await GymDatabase.createInMemory({ baseline: false });
});

const setup = (id: string) => db.getGymEquipmentMap(GYM).get(id);

/** Saves a workout with one set of `kg`, counted with the empty weight that is set now. */
function log(id: string, exerciseId: string, kg: number, startedAt: string) {
  finalizeAndLearnFromWorkout(
    db,
    {
      id, gymId: GYM, cycleSlotId: null, checkinId: null, modality: 'hypertrophy_high_rep', title: 'Test', startedAt,
      finishedAt: startedAt, durationSec: 900, status: 'completed', sessionRpe: 8, performanceResidual: null, notes: '',
    },
    [{
      id: `${id}_e`, workoutId: id, exerciseId, substitutedFromExerciseId: null, orderIndex: 0, prescribedSets: 1, prescribedRepMin: 8,
      prescribedRepMax: 10, prescribedWeightKg: kg, prescribedRestSec: 90, adaptationReasons: [], supersetGroup: null,
    }],
    [{
      id: `${id}_s`, workoutExerciseId: `${id}_e`, setNumber: 1, setType: 'working', prescribedWeightKg: kg, prescribedReps: 10,
      actualWeightKg: kg, actualReps: 10, rir: 0, hitFailure: false, formDegraded: false, setDurationSec: 30, actualRestSec: 90,
      computedE1rm: 0, completedAt: startedAt, notes: '', baseWeightKg: setup(exerciseId)?.customBaseWeightKg ?? 0,
    }],
    [],
  );
}
const logged = (id: string) => {
  const { sets, exercises } = db.getWorkoutDetails(id);
  return [sets[0].actualWeightKg, sets[0].prescribedWeightKg, exercises[0].prescribedWeightKg];
};

describe('the empty weight of a machine', () => {
  it('is not touched when only the smallest plate is set', () => {
    db.setEquipmentLoadSetup(GYM, 'ex_leg_press', { baseWeightKg: null, stepKg: 2.5 });
    expect(setup('ex_leg_press')).toMatchObject({ customBaseWeightKg: null, baseWeightConfirmed: false, customIncrementKg: 2.5 });
    db.setEquipmentLoadSetup(GYM, 'ex_leg_press', { baseWeightKg: 45, stepKg: 2.5 });
    db.setEquipmentLoadSetup(GYM, 'ex_leg_press', { baseWeightKg: null, stepKg: 10 });
    expect(setup('ex_leg_press')).toMatchObject({ customBaseWeightKg: 45, baseWeightConfirmed: true, customIncrementKg: 10 });
  });

  it('is added to earlier sets when it was not known before', () => {
    log('w1', 'ex_leg_press', 100, '2026-11-10T18:00:00.000Z');
    expect(db.setEquipmentLoadSetup(GYM, 'ex_leg_press', { baseWeightKg: 45, stepKg: 5 })).toBe(1);
    expect(logged('w1')).toEqual([145, 145, 145]);
  });

  it('is corrected in the sets logged with the wrong one, and only when asked', () => {
    db.setEquipmentLoadSetup(GYM, 'ex_hip_thrust', { baseWeightKg: 30, stepKg: 5 });
    log('right', 'ex_hip_thrust', 150, '2026-11-08T18:00:00.000Z');
    db.setEquipmentLoadSetup(GYM, 'ex_hip_thrust', { baseWeightKg: 0, stepKg: 5 });
    log('wrong', 'ex_hip_thrust', 120, '2026-11-12T18:00:00.000Z');

    expect(db.setEquipmentLoadSetup(GYM, 'ex_hip_thrust', { baseWeightKg: 10, stepKg: 5 })).toBe(0);
    expect(logged('wrong')).toEqual([120, 120, 120]);

    db.setEquipmentLoadSetup(GYM, 'ex_hip_thrust', { baseWeightKg: 0, stepKg: 5 });
    expect(db.setEquipmentLoadSetup(GYM, 'ex_hip_thrust', { baseWeightKg: 30, stepKg: 5, correctSets: true })).toBe(1);
    expect(logged('wrong')).toEqual([150, 150, 150]);
    expect(logged('right')).toEqual([150, 150, 150]);
    expect(db.setsLoggedWithBase(GYM, 'ex_hip_thrust', 30)).toHaveLength(2);
  });
});
