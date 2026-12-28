import type { StrengthReference } from '../types/domain';
import { clamp } from './math';

/**
 * 1RM standards in kg for beginner, novice, intermediate, advanced and elite lifters.
 *
 * Source: strengthlevel.com strength standards (read December 2026). `male` is the 80 kg bodyweight
 * row. `female` is the overall table, which the site publishes without an average bodyweight; 62 kg
 * is assumed. Pull-up numbers are bodyweight + added weight.
 */
type Levels = [beginner: number, novice: number, intermediate: number, advanced: number, elite: number];

export type StrengthFamily = 'bench' | 'overhead' | 'pullup' | 'row' | 'squat' | 'hinge';

const STANDARDS: Record<Exclude<StrengthReference, 'blend'>, { bodyweightKg: number; lifts: Record<StrengthFamily, Levels> }> = {
  male: {
    bodyweightKg: 80,
    lifts: {
      bench: [56, 75, 98, 124, 151],
      overhead: [33, 46, 62, 81, 101],
      pullup: [78, 94, 113, 134, 155],
      row: [48, 66, 88, 114, 141],
      squat: [75, 101, 132, 168, 206],
      hinge: [89, 119, 155, 196, 239],
    },
  },
  female: {
    bodyweightKg: 62,
    lifts: {
      bench: [19, 33, 51, 72, 97],
      overhead: [13, 21, 33, 46, 61],
      pullup: [46, 57, 70, 85, 100],
      row: [18, 30, 44, 62, 82],
      squat: [32, 51, 76, 105, 137],
      hinge: [41, 63, 91, 124, 160],
    },
  },
};

/**
 * Share of peak strength expected at an age: the site's intermediate standard at that age divided
 * by the one at 25-40, averaged over bench, squat and deadlift. Ages past 70 are extrapolated.
 */
const AGE_CURVE: [age: number, factor: number][] = [
  [15, 0.853],
  [20, 0.977],
  [25, 1],
  [40, 1],
  [45, 0.948],
  [50, 0.885],
  [55, 0.819],
  [60, 0.748],
  [65, 0.677],
  [70, 0.612],
  [80, 0.5],
];

export function ageFactor(age: number | null): number {
  if (age === null) return 1;
  const a = clamp(age, AGE_CURVE[0][0], AGE_CURVE[AGE_CURVE.length - 1][0]);
  for (let i = 1; i < AGE_CURVE.length; i++) {
    const [a1, f1] = AGE_CURVE[i];
    const [a0, f0] = AGE_CURVE[i - 1];
    if (a <= a1) return f0 + ((a - a0) / (a1 - a0)) * (f1 - f0);
  }
  return 1;
}

/** Strength grows with muscle cross-section, i.e. roughly with bodyweight to the power 2/3. */
const BODYWEIGHT_EXPONENT = 0.67;

export interface LifterContext {
  bodyweightKg: number;
  age: number | null;
  reference: StrengthReference;
}

/** The five level thresholds for this lifter's bodyweight and age. */
export function levelsFor(family: StrengthFamily, lifter: LifterContext): Levels {
  const refs = lifter.reference === 'blend' ? (['male', 'female'] as const) : ([lifter.reference] as const);
  const age = ageFactor(lifter.age);
  return [0, 1, 2, 3, 4].map(
    (i) =>
      refs.reduce((sum, ref) => {
        const table = STANDARDS[ref];
        const scale = Math.pow(lifter.bodyweightKg / table.bodyweightKg, BODYWEIGHT_EXPONENT);
        return sum + table.lifts[family][i] * scale * age;
      }, 0) / refs.length,
  ) as Levels;
}

/** Beginner = 200, novice = 400, intermediate = 600, advanced = 800, elite = 1000 (cap). */
export function scoreAgainstLevels(e1rmKg: number, levels: Levels): number {
  if (e1rmKg <= 0) return 0;
  // Below the beginner line, points start at half the beginner weight
  const half = levels[0] / 2;
  if (e1rmKg <= levels[0]) return clamp(((e1rmKg - half) / half) * 200, 0, 200);
  for (let i = 1; i < levels.length; i++) {
    if (e1rmKg <= levels[i]) {
      return i * 200 + ((e1rmKg - levels[i - 1]) / (levels[i] - levels[i - 1])) * 200;
    }
  }
  return 1000;
}

/** Weight needed to reach a score; the inverse of scoreAgainstLevels for 200 and up. */
export function kgForScore(score: number, levels: Levels): number {
  const s = clamp(score, 200, 1000);
  const i = Math.min(3, Math.floor(s / 200) - 1);
  return levels[i] + ((s - (i + 1) * 200) / 200) * (levels[i + 1] - levels[i]);
}

/**
 * Which exercises count toward a family, and how their e1RM converts to the family's main lift.
 * Ratios are conservative rules of thumb and only fill in until the main lift itself is logged.
 */
export const FAMILY_LIFTS: Record<StrengthFamily, { direct: string; proxies: Record<string, number> }> = {
  bench: {
    direct: 'ex_bb_bench',
    proxies: {
      ex_db_bench: 2.35,
      ex_smith_bench: 1,
      ex_bb_incline_bench: 1.15,
      ex_db_incline_press: 2.6,
      ex_mach_chest_press_pin: 0.9,
      ex_mach_chest_press_plate: 0.9,
    },
  },
  overhead: {
    direct: 'ex_bb_ohp',
    proxies: { ex_db_ohp: 2.15, ex_smith_ohp: 0.95, ex_mach_shoulder_press: 0.85 },
  },
  pullup: {
    direct: 'ex_pullup',
    proxies: { ex_lat_pulldown: 1, ex_neutral_pulldown: 0.95, ex_mach_pulldown: 0.9, ex_assisted_pullup: 1 },
  },
  row: {
    direct: 'ex_bb_row',
    proxies: { ex_seated_cable_row: 1, ex_db_one_arm_row: 2, ex_chest_supported_row: 0.9, ex_pin_seated_row: 0.7 },
  },
  squat: {
    direct: 'ex_bb_back_squat',
    proxies: {
      ex_lever_squat: 0.75,
      ex_smith_squat: 1,
      ex_hack_squat: 0.8,
      ex_pendulum_squat: 1.1,
      ex_leg_press: 0.5,
      ex_pin_leg_press: 0.6,
    },
  },
  hinge: {
    direct: 'ex_bb_deadlift',
    proxies: { ex_trap_bar_deadlift: 0.95, ex_bb_rdl: 1.2, ex_db_rdl: 2.4, ex_hip_thrust: 0.95 },
  },
};

export const STRENGTH_FAMILIES = Object.keys(FAMILY_LIFTS) as StrengthFamily[];
