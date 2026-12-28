import { ALL_MUSCLE_GROUPS, normalizeMuscleGroup, type MovementPattern, type MuscleGroup } from '../types/domain';

const MAIN_MUSCLE: Record<MovementPattern, MuscleGroup> = {
  horizontal_push: 'mid_chest',
  incline_push: 'upper_chest',
  vertical_push: 'front_delts',
  horizontal_pull: 'upper_back',
  vertical_pull: 'lats',
  knee_dominant: 'quads',
  hip_hinge: 'hamstrings',
  glute_isolation: 'glutes',
  quad_isolation: 'quads',
  hamstring_isolation: 'hamstrings',
  calf_raise: 'calves',
  lateral_raise: 'side_delts',
  rear_delt: 'rear_delts',
  elbow_flexion: 'biceps',
  elbow_extension: 'triceps',
  core_flexion: 'abs',
  core_stability: 'obliques',
  carry_loaded: 'forearms',
  aerobic_low_impact: 'cardio_system',
  aerobic_high_impact: 'cardio_system',
  aerobic_full_body: 'cardio_system',
};

/** Muscle to credit when an exercise arrives without any usable muscle names. */
export function mainMuscleFor(pattern: MovementPattern): MuscleGroup {
  return MAIN_MUSCLE[pattern] ?? 'mid_chest';
}

const KNOWN = new Set<string>([...ALL_MUSCLE_GROUPS, 'chest', 'core', 'cardio_system']);

/** Keeps the muscle names the app knows, turns retired names into current ones, drops duplicates. */
export function cleanMuscleNames(raw: unknown): MuscleGroup[] {
  if (!Array.isArray(raw)) return [];
  const known = raw.filter((m): m is MuscleGroup => typeof m === 'string' && KNOWN.has(m));
  return [...new Set(known.map(normalizeMuscleGroup))];
}
