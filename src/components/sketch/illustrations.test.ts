import { LIBRARY, check } from 'gym-illustration-maker';
import { describe, expect, it } from 'vitest';
import { GymDatabase } from '../../db/database';
import { SEED_EXERCISES } from '../../db/seedExercises';
import { ALL_MUSCLE_GROUPS, type EquipmentType, type Exercise, type MovementPattern, type MuscleGroup } from '../../types/domain';
import { mainMuscleFor } from '../../engine/muscleNames';
import { illustrationFor, libraryMatch, usableIllustration } from './illustrations';

const PATTERNS: MovementPattern[] = [
  'horizontal_push', 'incline_push', 'vertical_push', 'horizontal_pull', 'vertical_pull', 'knee_dominant', 'hip_hinge',
  'glute_isolation', 'quad_isolation', 'hamstring_isolation', 'calf_raise', 'lateral_raise', 'rear_delt', 'elbow_flexion',
  'elbow_extension', 'core_flexion', 'core_stability', 'carry_loaded', 'aerobic_low_impact', 'aerobic_high_impact', 'aerobic_full_body',
];
const EQUIPMENT: EquipmentType[] = [
  'barbell', 'dumbbell', 'cable', 'plate_loaded_machine', 'pin_loaded_machine', 'smith_machine', 'kettlebell', 'bodyweight',
  'cardio_machine', 'outdoor_cardio',
];
const custom = (name: string, movementPattern: MovementPattern, equipmentType: EquipmentType, primary: MuscleGroup[] = [mainMuscleFor(movementPattern)]) => ({
  id: 'ex_custom_1', name, movementPattern, equipmentType,
  muscles: primary.map((muscleGroup) => ({ muscleGroup, role: 'primary' as const, activationWeight: 1 })),
});

describe('illustrations', () => {
  it('shows every built-in exercise with its own drawing', () => {
    expect(SEED_EXERCISES.filter((e) => !libraryMatch(e).same || libraryMatch(e).id !== e.id.replace(/^ex_/, '')).map((e) => e.id)).toEqual([]);
  });

  it('finds a similar one for any other exercise', () => {
    for (const pattern of PATTERNS) {
      for (const equipment of EQUIPMENT) {
        const match = libraryMatch(custom('מכונה חדשה', pattern, equipment));
        expect(LIBRARY[match.id], `${pattern} + ${equipment} -> ${match.id}`).toBeDefined();
        expect(match.same).toBe(false);
      }
    }
  });

  it('recognizes exercises by name', () => {
    expect(libraryMatch(custom('Glute Bridge', 'glute_isolation', 'bodyweight', ['glutes']))).toEqual({ id: 'glute_bridge', same: true });
    expect(libraryMatch(custom('Arnold Press', 'vertical_push', 'dumbbell'))).toEqual({ id: 'db_ohp', same: false });
  });

  it('accepts only complete drawings without mistakes', () => {
    const good = { like: 'bb_curl', view: 'right' };
    expect(usableIllustration(JSON.stringify(good))).toMatchObject({ body: 'standing', view: 'right' });
    expect(usableIllustration({ ...good, end: { arm: { hand: [200, 0, 0], elbow: 'down' } } })).toBeUndefined();
    for (const odd of ['', 'text', '{"body":"flying"}', 7, null, []]) expect(usableIllustration(odd)).toBeUndefined();
  });

  it('is kept with the exercise, also in a backup, and can be taken back', async () => {
    const db = await GymDatabase.createInMemory();
    const drawing = usableIllustration({ like: 'bb_curl', view: 'back' })!;
    const { source: _s, createdAt: _c, id: _i, ...draft } = db.listExercises()[0];
    const added = db.addExercise({ ...draft, name: 'My Curl', source: 'custom', illustration: drawing });
    db.setExerciseIllustration('ex_bb_bench', drawing);
    const copy = await GymDatabase.createInMemory();
    copy.importJsonBackup(db.exportJsonBackup());
    const of = (id: string) => copy.getExerciseById(id) as Exercise;
    expect(of(added.id).illustration).toEqual(drawing);
    expect(illustrationFor(of('ex_bb_bench'))).toEqual(drawing);
    copy.setExerciseIllustration('ex_bb_bench', null);
    expect(illustrationFor(of('ex_bb_bench'))).toBe(LIBRARY.bb_bench);
    expect(check(illustrationFor(of('ex_bb_bench')))).toEqual([]);
  });

  it('knows the same muscles as the app', () => {
    const known = new Set(Object.values(LIBRARY).flatMap((i) => [...i.muscles!.primary, ...(i.muscles!.secondary ?? [])]));
    for (const muscle of known) expect([...ALL_MUSCLE_GROUPS, 'cardio_system']).toContain(muscle);
  });
});
