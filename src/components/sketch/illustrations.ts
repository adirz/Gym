import { LIBRARY, check, closest, readIllustration, type Illustration, type Muscles } from 'gym-illustration-maker';
import type { EquipmentType, Exercise, MovementPattern } from '../../types/domain';

/** Which illustration belongs to an exercise. The drawings themselves come from Gym-illustration-maker. */

export type Drawable = Pick<Exercise, 'id' | 'name' | 'movementPattern' | 'equipmentType' | 'muscles' | 'illustration'> &
  Partial<Pick<Exercise, 'photoPath'>>;

/** Library illustration for exercises the user added: the movement first, then the equipment. */
const FALLBACK: Record<MovementPattern, { any: string } & Partial<Record<EquipmentType, string>>> = {
  horizontal_push: {
    any: 'bb_bench', dumbbell: 'db_bench', kettlebell: 'db_bench', cable: 'cable_chest_press', smith_machine: 'smith_bench',
    pin_loaded_machine: 'mach_chest_press_pin', plate_loaded_machine: 'mach_chest_press_plate', bodyweight: 'push_up',
  },
  incline_push: {
    any: 'bb_incline_bench', dumbbell: 'db_incline_press', kettlebell: 'db_incline_press', cable: 'low_to_high_fly',
    smith_machine: 'smith_incline', pin_loaded_machine: 'mach_incline_press', plate_loaded_machine: 'mach_incline_press', bodyweight: 'incline_push_up',
  },
  vertical_push: {
    any: 'bb_ohp', dumbbell: 'db_ohp', kettlebell: 'db_ohp', smith_machine: 'smith_ohp',
    pin_loaded_machine: 'mach_shoulder_press', plate_loaded_machine: 'mach_shoulder_press',
  },
  horizontal_pull: {
    any: 'bb_row', dumbbell: 'db_one_arm_row', kettlebell: 'db_one_arm_row', cable: 'seated_cable_row',
    pin_loaded_machine: 'pin_seated_row', plate_loaded_machine: 'chest_supported_row', bodyweight: 'inverted_row',
  },
  vertical_pull: { any: 'lat_pulldown', bodyweight: 'pullup', pin_loaded_machine: 'neutral_pulldown', plate_loaded_machine: 'mach_pulldown' },
  knee_dominant: {
    any: 'bb_back_squat', dumbbell: 'goblet_squat', kettlebell: 'goblet_squat', smith_machine: 'smith_squat',
    pin_loaded_machine: 'pin_leg_press', plate_loaded_machine: 'leg_press',
  },
  hip_hinge: { any: 'bb_rdl', dumbbell: 'db_rdl', kettlebell: 'kettlebell_swing', cable: 'cable_pull_through', bodyweight: 'back_extension' },
  glute_isolation: { any: 'hip_thrust', cable: 'cable_kickback', bodyweight: 'glute_bridge', pin_loaded_machine: 'hip_abduction_mach', plate_loaded_machine: 'hip_thrust_mach' },
  quad_isolation: { any: 'leg_extension', bodyweight: 'sissy_squat' },
  hamstring_isolation: { any: 'lying_leg_curl', bodyweight: 'nordic_curl' },
  calf_raise: { any: 'standing_calf_raise', dumbbell: 'db_calf_raise', kettlebell: 'db_calf_raise', smith_machine: 'smith_calf_raise', plate_loaded_machine: 'seated_calf_raise' },
  lateral_raise: { any: 'db_lat_raise', cable: 'cable_lat_raise', pin_loaded_machine: 'mach_lat_raise', plate_loaded_machine: 'mach_lat_raise' },
  rear_delt: { any: 'db_rear_delt_fly', cable: 'cable_face_pull', pin_loaded_machine: 'reverse_pec_deck', plate_loaded_machine: 'reverse_pec_deck' },
  elbow_flexion: { any: 'ez_bar_curl', barbell: 'bb_curl', dumbbell: 'hammer_curl', kettlebell: 'hammer_curl', cable: 'cable_curl', pin_loaded_machine: 'preacher_curl_mach', plate_loaded_machine: 'preacher_curl_mach' },
  elbow_extension: { any: 'cable_pushdown', barbell: 'ez_skullcrusher', dumbbell: 'db_overhead_ext', pin_loaded_machine: 'mach_tricep_dip', plate_loaded_machine: 'mach_tricep_dip', bodyweight: 'tricep_dip' },
  core_flexion: { any: 'cable_crunch', bodyweight: 'crunch', dumbbell: 'russian_twist', pin_loaded_machine: 'ab_crunch_mach', plate_loaded_machine: 'ab_crunch_mach' },
  core_stability: { any: 'plank', cable: 'pallof_press' },
  carry_loaded: { any: 'generic_carry' },
  aerobic_low_impact: { any: 'stationary_bike', outdoor_cardio: 'treadmill_intervals' },
  aerobic_high_impact: { any: 'treadmill_intervals' },
  aerobic_full_body: { any: 'rowing_erg' },
};

export function musclesOf({ muscles = [] }: Pick<Exercise, 'muscles'>): Muscles {
  const of = (role: string) => muscles.filter((m) => m.role === role).map((m) => m.muscleGroup).filter((m) => m !== 'chest' && m !== 'core');
  return { primary: of('primary'), secondary: of('secondary') };
}

const builtInId = (id: string): string | null => {
  const own = id.replace(/^ex_/, '');
  return own in LIBRARY ? own : null;
};

/** The library illustration of an exercise and whether it shows this very exercise or only a similar one. */
export function libraryMatch(exercise: Omit<Drawable, 'illustration'>): { id: string; same: boolean } {
  const own = builtInId(exercise.id);
  if (own) return { id: own, same: true };
  const [byName] = closest(exercise.name, musclesOf(exercise), 1);
  // The same name does not make it the same machine: one with its own photo needs its own drawing
  if (byName && byName.score >= 0.8) return { id: byName.id, same: byName.score >= 0.97 && !exercise.photoPath };
  const options = FALLBACK[exercise.movementPattern] ?? FALLBACK.aerobic_low_impact;
  return { id: options[exercise.equipmentType] ?? options.any, same: false };
}

/** The exercise's own drawing when an AI has made one, otherwise the nearest from the library. */
export const illustrationFor = (exercise: Drawable): Illustration => exercise.illustration ?? LIBRARY[libraryMatch(exercise).id];

/** Takes over a drawing from outside, such as a backup or a coach answer, only if it is complete and has no mistakes. */
export function usableIllustration(value: unknown): Illustration | undefined {
  if (!value) return undefined;
  try {
    const illustration = readIllustration(value, (id) => LIBRARY[id]);
    return check(illustration).length === 0 ? illustration : undefined;
  } catch {
    return undefined;
  }
}
