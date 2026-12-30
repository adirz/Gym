import type { CycleSlot, MuscleGroup } from '../types/domain';
import { DEFAULT_CYCLE_SLOTS, SEED_EXERCISES, type DefaultSlotDef } from './seedExercises';

/**
 * The built-in training plans. Every plan covers all muscles: seedPlans.test.ts scales its sets to
 * 10 days and fails when one leaves the range in MUSCLE_SET_TARGETS_10D, and every lifting day ends
 * with direct abs or oblique work. The plans share many lifts, so that switching
 * starts from known weights.
 *
 * Slot ids are saved with every workout, so never reuse or rename them.
 */
export interface PlanDef {
  id: string;
  /** Stored with the plan; the app shows the translated `plan_<key>_name`. */
  name: string;
  key: 'balanced10' | 'fullbody3' | 'upperlower4' | 'strength4' | 'muscle5' | 'ppl6' | 'short5' | 'cardio6' | 'dumbbell4';
  /** Rough length of a lifting day without any trimming. */
  minutes: number;
  slots: DefaultSlotDef[];
}

export const DEFAULT_PLAN_ID = 'tpl_10day_default';

type ExerciseLine = [id: string, sets: number, repMin: number, repMax: number];
type Day = Omit<DefaultSlotDef, 'id' | 'slotOrder'>;

const exById = new Map(SEED_EXERCISES.map((e) => [e.id, e]));

/** The first `mainLifts` exercises keep all their sets when time is short. */
function lifting(
  label: string,
  modality: CycleSlot['modality'],
  mainLifts: number,
  lines: ExerciseLine[],
  numbers: Pick<Day, 'targetRepMin' | 'targetRepMax' | 'defaultRestSec'>,
): Day {
  const targetMuscles = [
    ...new Set(
      lines.flatMap(([id]) => (exById.get(id)?.muscles ?? []).filter((m) => m.role === 'primary').map((m) => m.muscleGroup)),
    ),
  ] as MuscleGroup[];
  const legs = targetMuscles.includes('quads') || targetMuscles.includes('hamstrings');
  return {
    label,
    modality,
    targetMuscles,
    ...numbers,
    targetRpe: 8.5,
    aerobicTargetMin: legs ? 0 : 15,
    exercises: lines.map(([exerciseId, defaultSets, repMin, repMax], i) => ({
      exerciseId,
      defaultSets,
      repMin,
      repMax,
      isPrimaryLift: i < mainLifts,
    })),
  };
}

const heavy = (label: string, mainLifts: number, ...lines: ExerciseLine[]) =>
  lifting(label, 'strength_heavy', mainLifts, lines, { targetRepMin: 4, targetRepMax: 8, defaultRestSec: 180 });
const volume = (label: string, mainLifts: number, ...lines: ExerciseLine[]) =>
  lifting(label, 'hypertrophy_high_rep', mainLifts, lines, { targetRepMin: 8, targetRepMax: 15, defaultRestSec: 90 });

const easyDay = (
  label: string,
  modality: CycleSlot['modality'],
  minutes: number,
  targetRpe: number,
  exerciseId?: string,
): Day => ({
  label,
  modality,
  targetMuscles: exerciseId ? ['cardio_system'] : [],
  targetRepMin: 1,
  targetRepMax: 1,
  targetRpe,
  defaultRestSec: 0,
  aerobicTargetMin: minutes,
  exercises: exerciseId ? [{ exerciseId, defaultSets: 1, repMin: 1, repMax: 1, isPrimaryLift: true }] : [],
});
const easyCardio = (minutes: number, exerciseId = 'ex_treadmill_incline') => easyDay('Easy Cardio', 'aerobic_z2', minutes, 6, exerciseId);
const intervals = (minutes = 22) => easyDay('Cardio Intervals', 'aerobic_hiit', minutes, 8.5, 'ex_assault_bike_hiit');
const rest = () => easyDay('Rest & Mobility', 'rest', 0, 3);

const plan = (key: PlanDef['key'], name: string, minutes: number, days: Day[]): PlanDef => ({
  id: `tpl_${key}`,
  key,
  name,
  minutes,
  slots: days.map((day, i) => ({ ...day, id: `${key}_day${i + 1}`, slotOrder: i + 1 })),
});

export const PLANS: PlanDef[] = [
  { id: DEFAULT_PLAN_ID, key: 'balanced10', name: '10-Day Strength + High-Rep + Aerobics', minutes: 60, slots: DEFAULT_CYCLE_SLOTS },

  plan('fullbody3', 'Full Body, 3 Days', 80, [
    heavy('Full Body A', 3,
      ['ex_lever_squat', 4, 5, 7], ['ex_bb_bench', 4, 4, 6], ['ex_pullup', 4, 5, 8],
      ['ex_db_lat_raise', 4, 10, 12], ['ex_bb_curl', 3, 6, 8], ['ex_cable_crunch', 3, 10, 12]),
    rest(),
    heavy('Full Body B', 3,
      ['ex_bb_rdl', 4, 6, 8], ['ex_bb_row', 4, 6, 8], ['ex_db_ohp', 4, 6, 8],
      ['ex_db_incline_press', 3, 6, 8], ['ex_smith_calf_raise', 4, 8, 10], ['ex_pallof_press', 3, 10, 12]),
    easyCardio(40),
    volume('Full Body C', 4,
      ['ex_leg_extension', 3, 10, 15], ['ex_lying_leg_curl', 3, 10, 15], ['ex_db_bench', 3, 10, 14], ['ex_lat_pulldown', 3, 10, 14],
      ['ex_low_to_high_fly', 2, 12, 15], ['ex_db_rear_delt_fly', 4, 12, 15], ['ex_cable_pushdown_single', 3, 12, 15], ['ex_leg_press_calf_raise', 3, 15, 20], ['ex_hanging_twist_raise', 3, 10, 15]),
    rest(),
    rest(),
  ]),

  plan('upperlower4', 'Upper / Lower, 4 Days', 75, [
    heavy('Upper Body, Heavy', 2,
      ['ex_bb_bench', 4, 4, 6], ['ex_bb_row', 4, 6, 8], ['ex_db_incline_press', 3, 6, 8], ['ex_pullup', 3, 5, 8],
      ['ex_db_ohp', 3, 6, 8], ['ex_bb_curl', 2, 6, 8], ['ex_cable_crunch', 3, 10, 12]),
    heavy('Legs, Heavy', 2,
      ['ex_lever_squat', 4, 5, 7], ['ex_bb_rdl', 4, 6, 8], ['ex_leg_extension', 2, 8, 12],
      ['ex_smith_calf_raise', 4, 8, 10], ['ex_pallof_press', 3, 10, 12]),
    easyCardio(40),
    volume('Upper Body, High Reps', 2,
      ['ex_db_bench', 3, 10, 14], ['ex_lat_pulldown', 4, 10, 14], ['ex_low_to_high_fly', 2, 12, 15], ['ex_db_lat_raise', 4, 12, 16],
      ['ex_db_rear_delt_fly', 4, 12, 15], ['ex_db_incline_curl', 3, 10, 14], ['ex_cable_pushdown_single', 3, 12, 15], ['ex_side_plank', 2, 35, 50]),
    volume('Legs, High Reps', 2,
      ['ex_leg_press', 4, 10, 15], ['ex_lying_leg_curl', 4, 10, 15], ['ex_hip_thrust', 3, 10, 14],
      ['ex_leg_press_calf_raise', 4, 15, 20], ['ex_hanging_twist_raise', 3, 10, 15]),
    intervals(),
    rest(),
  ]),

  plan('strength4', 'Strength First, 4 Days', 75, [
    heavy('Squat Day (Legs)', 1,
      ['ex_bb_back_squat', 5, 3, 5], ['ex_lying_leg_curl', 3, 6, 8], ['ex_leg_extension', 3, 8, 10],
      ['ex_smith_calf_raise', 4, 8, 10], ['ex_hanging_leg_raise', 3, 10, 15]),
    heavy('Bench Day', 2,
      ['ex_bb_bench', 5, 3, 5], ['ex_bb_row', 4, 5, 7], ['ex_db_incline_press', 3, 6, 8],
      ['ex_db_rear_delt_fly', 4, 10, 12], ['ex_tricep_dip', 3, 6, 10], ['ex_pallof_press', 3, 10, 12]),
    easyCardio(35),
    heavy('Deadlift Day (Legs)', 1,
      ['ex_bb_deadlift', 4, 3, 5], ['ex_lever_squat', 3, 6, 8], ['ex_lying_leg_curl', 2, 8, 10],
      ['ex_leg_press_calf_raise', 4, 10, 15], ['ex_cable_crunch', 4, 10, 12]),
    heavy('Press Day', 2,
      ['ex_bb_ohp', 5, 3, 5], ['ex_pullup', 5, 4, 6], ['ex_db_incline_press', 3, 8, 10],
      ['ex_db_lat_raise', 4, 10, 12], ['ex_bb_curl', 4, 6, 8], ['ex_russian_twist', 3, 20, 30]),
    easyCardio(30, 'ex_stationary_bike'),
    rest(),
  ]),

  plan('muscle5', 'Muscle Builder, 5 Days', 60, [
    volume('Chest & Back', 2,
      ['ex_db_bench', 4, 8, 12], ['ex_pin_seated_row', 4, 8, 12], ['ex_db_incline_press', 3, 8, 12], ['ex_lat_pulldown', 3, 10, 14],
      ['ex_db_decline_fly', 2, 12, 15], ['ex_captains_chair_raise', 3, 12, 20]),
    volume('Legs A', 2,
      ['ex_lever_squat', 4, 8, 12], ['ex_lying_leg_curl', 4, 8, 12], ['ex_leg_extension', 3, 12, 15],
      ['ex_smith_calf_raise', 4, 10, 15], ['ex_side_plank', 3, 35, 50]),
    volume('Shoulders & Arms', 1,
      ['ex_db_ohp', 3, 8, 12], ['ex_db_lat_raise', 4, 12, 16], ['ex_db_rear_delt_fly', 4, 12, 15], ['ex_bb_curl', 3, 8, 12],
      ['ex_ez_skullcrusher', 3, 10, 14], ['ex_hammer_curl', 2, 10, 12], ['ex_cable_crunch', 3, 12, 15]),
    easyCardio(35),
    volume('Upper Body Mix', 2,
      ['ex_pullup', 4, 8, 12], ['ex_low_to_high_fly', 3, 12, 15], ['ex_seated_cable_row', 3, 10, 14], ['ex_db_lat_raise', 3, 12, 16],
      ['ex_db_incline_curl', 2, 10, 14], ['ex_cable_pushdown_single', 3, 12, 15], ['ex_hanging_twist_raise', 3, 10, 15]),
    volume('Legs B', 2,
      ['ex_bb_rdl', 4, 8, 12], ['ex_leg_press', 4, 10, 15], ['ex_hip_abduction_mach', 3, 12, 15],
      ['ex_leg_press_calf_raise', 4, 15, 20], ['ex_russian_twist', 3, 20, 30]),
    rest(),
  ]),

  plan('ppl6', 'Push / Pull / Legs, 6 Days', 55, [
    heavy('Push, Heavy', 1,
      ['ex_bb_bench', 4, 4, 6], ['ex_db_ohp', 3, 6, 8], ['ex_db_incline_press', 3, 6, 8],
      ['ex_db_lat_raise', 3, 10, 12], ['ex_cable_crunch', 3, 10, 12]),
    heavy('Pull, Heavy', 2,
      ['ex_pullup', 4, 4, 6], ['ex_bb_row', 4, 6, 8], ['ex_db_bent_reverse_fly', 3, 10, 12],
      ['ex_bb_curl', 3, 6, 8], ['ex_pallof_press', 3, 10, 12]),
    heavy('Legs, Heavy', 2,
      ['ex_lever_squat', 4, 5, 7], ['ex_bb_rdl', 4, 6, 8], ['ex_smith_calf_raise', 4, 8, 10], ['ex_hanging_leg_raise', 3, 10, 15]),
    volume('Push, High Reps', 1,
      ['ex_db_bench', 4, 10, 14], ['ex_low_to_high_fly', 3, 12, 15], ['ex_db_lat_raise', 4, 12, 16],
      ['ex_cable_pushdown_single', 4, 12, 15], ['ex_side_plank', 2, 35, 50]),
    volume('Pull, High Reps', 2,
      ['ex_lat_pulldown', 4, 10, 14], ['ex_pin_seated_row', 3, 10, 14], ['ex_db_rear_delt_fly', 3, 12, 15],
      ['ex_db_incline_curl', 3, 10, 14], ['ex_russian_twist', 3, 20, 30]),
    volume('Legs, High Reps', 2,
      ['ex_leg_press', 4, 10, 15], ['ex_lying_leg_curl', 4, 10, 15], ['ex_hip_abduction_mach', 3, 12, 15],
      ['ex_leg_press_calf_raise', 4, 15, 20], ['ex_decline_reverse_crunch', 3, 12, 15]),
    rest(),
  ]),

  plan('short5', 'Short Sessions, 5 Days', 50, [
    volume('Push', 1,
      ['ex_db_bench', 4, 8, 12], ['ex_db_ohp', 3, 8, 12], ['ex_low_to_high_fly', 2, 12, 15], ['ex_tricep_dip', 3, 8, 15], ['ex_cable_crunch', 3, 12, 15]),
    volume('Pull', 1,
      ['ex_lat_pulldown', 4, 8, 12], ['ex_seated_cable_row', 3, 10, 14], ['ex_db_rear_delt_fly', 3, 12, 15], ['ex_bb_curl', 3, 8, 12], ['ex_side_plank', 2, 35, 50]),
    volume('Legs', 1,
      ['ex_lever_squat', 4, 8, 12], ['ex_lying_leg_curl', 4, 10, 15], ['ex_smith_calf_raise', 4, 10, 15], ['ex_captains_chair_raise', 2, 12, 20]),
    easyCardio(30),
    volume('Upper Body', 1,
      ['ex_db_incline_press', 4, 8, 12], ['ex_pin_seated_row', 4, 8, 12], ['ex_db_lat_raise', 4, 12, 16], ['ex_hanging_twist_raise', 3, 10, 15]),
    volume('Legs & Arms', 1,
      ['ex_bb_rdl', 4, 8, 12], ['ex_leg_extension', 3, 12, 15], ['ex_hammer_curl', 3, 10, 12], ['ex_ez_skullcrusher', 3, 10, 14],
      ['ex_leg_press_calf_raise', 3, 15, 20], ['ex_russian_twist', 2, 20, 30]),
    rest(),
  ]),

  plan('cardio6', 'Cardio & Strength, 6 Days', 70, [
    volume('Full Body A', 3,
      ['ex_lever_squat', 4, 8, 12], ['ex_db_bench', 4, 8, 12], ['ex_lat_pulldown', 4, 8, 12],
      ['ex_db_lat_raise', 4, 12, 15], ['ex_bb_curl', 3, 8, 12], ['ex_cable_crunch', 3, 12, 15]),
    easyCardio(45),
    volume('Full Body B', 3,
      ['ex_bb_rdl', 4, 8, 12], ['ex_db_incline_press', 4, 8, 12], ['ex_pin_seated_row', 4, 8, 12],
      ['ex_smith_calf_raise', 3, 10, 15], ['ex_tricep_dip', 3, 8, 15], ['ex_side_plank', 3, 35, 50]),
    intervals(25),
    volume('Full Body C', 3,
      ['ex_leg_extension', 4, 10, 15], ['ex_lying_leg_curl', 4, 10, 15], ['ex_pullup', 3, 8, 12], ['ex_db_ohp', 3, 8, 12],
      ['ex_low_to_high_fly', 2, 12, 15], ['ex_db_rear_delt_fly', 4, 12, 15], ['ex_leg_press_calf_raise', 3, 15, 20], ['ex_hanging_twist_raise', 3, 10, 15]),
    easyCardio(60, 'ex_stationary_bike'),
    rest(),
  ]),

  plan('dumbbell4', 'Dumbbells Only, 4 Days', 65, [
    volume('Upper Body A', 2,
      ['ex_db_bench', 4, 8, 12], ['ex_db_one_arm_row', 4, 8, 12], ['ex_db_incline_press', 2, 8, 12], ['ex_db_ohp', 3, 8, 12],
      ['ex_db_incline_curl', 3, 10, 14], ['ex_db_lat_raise', 3, 12, 16], ['ex_russian_twist', 3, 20, 30]),
    volume('Legs A', 2,
      ['ex_goblet_squat', 4, 10, 15], ['ex_db_rdl', 4, 8, 12], ['ex_db_calf_raise', 4, 12, 20], ['ex_decline_reverse_crunch', 3, 12, 15]),
    easyCardio(35),
    volume('Upper Body B', 2,
      ['ex_db_incline_press', 4, 8, 12], ['ex_pullup', 4, 6, 12], ['ex_db_one_arm_row', 3, 10, 12], ['ex_db_rear_delt_fly', 4, 12, 15],
      ['ex_tricep_dip', 4, 8, 15], ['ex_hammer_curl', 3, 10, 12], ['ex_side_plank', 2, 35, 50]),
    volume('Legs B', 2,
      ['ex_bulgarian_split_squat', 3, 8, 12], ['ex_db_rdl', 4, 8, 12], ['ex_db_calf_raise', 4, 12, 20], ['ex_db_lat_raise', 3, 12, 16], ['ex_crunch', 3, 20, 30]),
    easyCardio(30),
    rest(),
  ]),
];

export const planDefOf = (templateId: string): PlanDef | undefined => PLANS.find((p) => p.id === templateId);
