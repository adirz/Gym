import { describe, expect, it } from 'vitest';
import type { Tables } from './backupFormat';
import { GymDatabase } from './database';
import { V1_DEFAULT_SLOT_EXERCISES } from './legacyDefaults';
import { DEFAULT_CYCLE_SLOTS } from './seedExercises';

interface Backup {
  schemaVersion: number;
  tables: Tables;
}

const V2_COLUMNS: Record<string, string[]> = {
  user_profile: ['bodyweight_confirmed', 'birth_year', 'strength_reference'],
  exercises: ['tracking_mode', 'load_mode', 'base_weight_kg', 'bodyweight_factor'],
  gym_equipment: ['custom_base_weight_kg', 'base_weight_confirmed'],
  workout_sets: ['base_weight_kg', 'bodyweight_kg'],
};

/** A backup as the previous version wrote it: old plan, "core" muscle, no load setup. */
async function v1Backup(edit: (b: Backup) => void = () => {}): Promise<string> {
  const db = await GymDatabase.createInMemory({ baseline: false });
  const now = '2026-12-01T18:00:00.000Z';
  db.saveCompletedWorkoutBundle(
    {
      id: 'w_old', gymId: 'gym_main', cycleSlotId: 'slot_2_s2_pull', checkinId: null, modality: 'strength_heavy',
      title: 'Old workout', startedAt: now, finishedAt: now, durationSec: 3000, status: 'completed',
      sessionRpe: 8, performanceResidual: 0, notes: '',
    },
    [
      {
        id: 'we_old', workoutId: 'w_old', exerciseId: 'ex_pullup', substitutedFromExerciseId: null, orderIndex: 0,
        prescribedSets: 1, prescribedRepMin: 4, prescribedRepMax: 6, prescribedWeightKg: 5, prescribedRestSec: 180,
        adaptationReasons: [], supersetGroup: null,
      },
    ],
    [
      {
        id: 'ws_old', workoutExerciseId: 'we_old', setNumber: 1, setType: 'working', prescribedWeightKg: 5,
        prescribedReps: 6, actualWeightKg: 5, actualReps: 8, rir: 1, hitFailure: false, formDegraded: false,
        setDurationSec: 30, actualRestSec: 180, computedE1rm: 6.5, completedAt: now,
      },
    ],
    [],
  );
  const backup: Backup = { schemaVersion: 1, tables: db.exportTables() };
  const t = backup.tables;
  for (const [table, cols] of Object.entries(V2_COLUMNS)) {
    for (const row of t[table] ?? []) for (const c of cols) delete row[c];
  }
  delete t.strength_baseline;
  delete t.bodyweight_log;
  t.cycle_slot_exercises = t.cycle_slot_exercises.filter((r) => !V1_DEFAULT_SLOT_EXERCISES[String(r.slot_id)]);
  for (const [slotId, list] of Object.entries(V1_DEFAULT_SLOT_EXERCISES)) {
    list.forEach(([exercise_id, default_sets, rep_min, rep_max], i) =>
      t.cycle_slot_exercises.push({
        id: `${slotId}_ex_${i + 1}`, slot_id: slotId, exercise_id, order_index: i,
        default_sets, rep_min, rep_max, is_primary_lift: i === 0 ? 1 : 0,
      }),
    );
  }
  t.exercises.push({
    ...t.exercises[0], id: 'ex_custom_abs', name: 'My Ab Machine', movement_pattern: 'core_flexion',
    equipment_type: 'pin_loaded_machine', source: 'custom',
  });
  t.exercise_muscles.push({
    exercise_id: 'ex_custom_abs', muscle_group: 'core', role: 'primary', activation_weight: 1, work_way: '',
  });
  edit(backup);
  return JSON.stringify(backup);
}

const planOf = (db: GymDatabase, slotId: string) =>
  db.getActiveCycleTemplate().slots.find((s) => s.id === slotId)!.exercises.map((e) => e.exerciseId);
const newPlanOf = (slotId: string) => DEFAULT_CYCLE_SLOTS.find((s) => s.id === slotId)!.exercises.map((e) => e.exerciseId);

describe('upgrade from version 1', () => {
  it('replaces untouched default days and keeps days the user edited', async () => {
    const edited = 'slot_1_s1_push';
    const text = await v1Backup((b) => {
      b.tables.cycle_slot_exercises.find((r) => r.slot_id === edited)!.default_sets = 5;
    });
    const db = await GymDatabase.createInMemory();
    db.importJsonBackup(text);

    expect(planOf(db, edited)).toEqual(V1_DEFAULT_SLOT_EXERCISES[edited].map((e) => e[0]));
    for (const id of Object.keys(V1_DEFAULT_SLOT_EXERCISES).filter((s) => s !== edited)) {
      expect(planOf(db, id), id).toEqual(newPlanOf(id));
    }

    db.resetPlanToDefault();
    expect(planOf(db, edited)).toEqual(newPlanOf(edited));
  });

  it('keeps workouts and recounts pull-ups with bodyweight included', async () => {
    const db = await GymDatabase.createInMemory();
    db.importJsonBackup(await v1Backup());
    expect(db.listWorkouts().map((w) => w.id)).toEqual(['w_old']);
    const [set] = db.listCompletedSets();
    expect(set.actualWeightKg).toBe(5);
    expect(set.computedE1rm).toBeGreaterThan(83);
  });

  it('renames the old core muscle and fills in how custom exercises are loaded', async () => {
    const db = await GymDatabase.createInMemory();
    db.importJsonBackup(await v1Backup());
    const custom = db.getExerciseById('ex_custom_abs')!;
    expect(custom.muscles.map((m) => m.muscleGroup)).toEqual(['abs']);
    expect(custom.loadMode).toBe('stack');
    const muscles = db.listExercises().flatMap((e) => e.muscles.map((m) => m.muscleGroup));
    expect(muscles).not.toContain('core');
    expect(db.getStrengthBaselines().get('ex_bb_bench')?.source).toBe('log');
  });

  it('trusts a bodyweight the user typed, not the 78 kg placeholder', async () => {
    const placeholder = await GymDatabase.createInMemory();
    placeholder.importJsonBackup(await v1Backup());
    expect(placeholder.getUserProfile().bodyweightConfirmed).toBe(false);

    const typed = await GymDatabase.createInMemory();
    typed.importJsonBackup(await v1Backup((b) => (b.tables.user_profile[0].bodyweight_kg = 84)));
    expect(typed.getUserProfile()).toMatchObject({ bodyweightKg: 84, bodyweightConfirmed: true });
  });

  it('takes the starting strength along to a build of the app that does not have it', async () => {
    const db = await GymDatabase.createInMemory();
    for (const move of [
      (to: GymDatabase) => to.importJsonBackup(db.exportJsonBackup()),
      (to: GymDatabase) => to.importSqliteBytes(db.exportSqliteBytes()),
    ]) {
      const other = await GymDatabase.createInMemory({ baseline: false });
      expect(other.getStrengthBaselines().size).toBe(0);
      await move(other);
      expect(other.getStrengthBaselines()).toEqual(db.getStrengthBaselines());
      expect(other.getGymEquipmentMap('gym_main')).toEqual(db.getGymEquipmentMap('gym_main'));
    }
  });

  it('keeps bar and machine weights through a new backup', async () => {
    const db = await GymDatabase.createInMemory();
    db.setEquipmentLoadSetup('gym_main', 'ex_lever_squat', { baseWeightKg: 32, stepKg: 5 });
    const copy = await GymDatabase.createInMemory();
    copy.importJsonBackup(db.exportJsonBackup());
    expect(copy.getGymEquipmentMap('gym_main').get('ex_lever_squat')).toMatchObject({
      customBaseWeightKg: 32,
      baseWeightConfirmed: true,
      customIncrementKg: 5,
    });
  });
});
