import { normalizeMuscleGroup, type ExerciseMuscle, type MuscleGroup } from '../types/domain';

/**
 * Useful range of effective sets per 10-day cycle (primary 1, secondary 0.5, stabilizer 0.25).
 * These are planning ranges based on common hypertrophy practice (roughly 8-18 fractional sets a
 * week for large muscles, less for small or indirectly trained ones), not medical limits.
 */
export const MUSCLE_SET_TARGETS_10D: Partial<Record<MuscleGroup, { min: number; max: number }>> = {
  upper_chest: { min: 6, max: 20 },
  mid_chest: { min: 10, max: 24 },
  lower_chest: { min: 4, max: 18 },
  front_delts: { min: 6, max: 20 },
  side_delts: { min: 8, max: 22 },
  rear_delts: { min: 8, max: 22 },
  lats: { min: 12, max: 26 },
  upper_back: { min: 12, max: 28 },
  lower_back: { min: 4, max: 14 },
  biceps: { min: 10, max: 24 },
  triceps: { min: 10, max: 24 },
  forearms: { min: 4, max: 16 },
  quads: { min: 10, max: 24 },
  hamstrings: { min: 10, max: 22 },
  glutes: { min: 10, max: 26 },
  calves: { min: 8, max: 20 },
  abs: { min: 10, max: 26 },
  obliques: { min: 8, max: 22 },
};

export type VolumeStatus = 'none' | 'low' | 'ok' | 'high';

export function volumeStatus(muscle: MuscleGroup, sets: number): VolumeStatus {
  const target = MUSCLE_SET_TARGETS_10D[muscle];
  if (!target) return 'ok';
  if (sets <= 0) return 'none';
  if (sets < target.min) return 'low';
  return sets > target.max ? 'high' : 'ok';
}

/** Adds up effective and direct (primary-role) sets for a list of exercises and set counts. */
export function sumMuscleSets(
  items: { muscles: ExerciseMuscle[]; sets: number }[],
): Map<MuscleGroup, { effective: number; direct: number }> {
  const out = new Map<MuscleGroup, { effective: number; direct: number }>();
  for (const { muscles, sets } of items) {
    for (const m of muscles) {
      const mg = normalizeMuscleGroup(m.muscleGroup);
      if (mg === 'cardio_system') continue;
      const cur = out.get(mg) ?? { effective: 0, direct: 0 };
      cur.effective += m.activationWeight * sets;
      if (m.role === 'primary') cur.direct += sets;
      out.set(mg, cur);
    }
  }
  return out;
}
