import type {
  BaselineSet,
  EquipmentType,
  Exercise,
  ExerciseCategory,
  GymEquipment,
  LoadMode,
  Side,
  UnitSystem,
} from '../types/domain';
import { computeSetE1rm, kgToDisplay, sessionE1rmFromSets } from './math';

export const STANDARD_BARBELL_KG = 20;

/** Greedy largest-first plate sizes for one side of the bar. */
const PLATES: Record<UnitSystem, number[]> = {
  kg: [25, 20, 15, 10, 5, 2.5, 1.25],
  lb: [45, 35, 25, 10, 5, 2.5],
};

export interface LoadFields {
  loadMode: LoadMode;
  baseWeightKg: number;
  bodyweightFactor: number;
}

export function defaultLoadFields(
  equipmentType: EquipmentType,
  isUnilateral = false,
  category: ExerciseCategory = 'strength',
): LoadFields {
  if (category === 'aerobic') return { loadMode: 'none', baseWeightKg: 0, bodyweightFactor: 0 };
  switch (equipmentType) {
    case 'barbell':
    case 'smith_machine':
      return { loadMode: 'bar_plates', baseWeightKg: STANDARD_BARBELL_KG, bodyweightFactor: 0 };
    case 'plate_loaded_machine':
      // Empty-machine weights differ too much between brands to guess; the user fills it in.
      return { loadMode: 'bar_plates', baseWeightKg: 0, bodyweightFactor: 0 };
    case 'dumbbell':
      return {
        loadMode: isUnilateral ? 'dumbbell_pair' : 'dumbbell_single',
        baseWeightKg: 0,
        bodyweightFactor: 0,
      };
    case 'kettlebell':
      return { loadMode: 'dumbbell_single', baseWeightKg: 0, bodyweightFactor: 0 };
    case 'cable':
    case 'pin_loaded_machine':
      return { loadMode: 'stack', baseWeightKg: 0, bodyweightFactor: 0 };
    case 'bodyweight':
      return { loadMode: 'bodyweight', baseWeightKg: 0, bodyweightFactor: 0 };
    default:
      return { loadMode: 'none', baseWeightKg: 0, bodyweightFactor: 0 };
  }
}

/** confirmed: checked by the user or a standard bar. estimated: plausible guess. unset: unknown. */
export type BaseStatus = 'confirmed' | 'estimated' | 'unset';

export interface LoadSetup {
  mode: LoadMode;
  baseKg: number;
  baseStatus: BaseStatus;
  /** Smallest change of the logged number. For plates this is both sides together. */
  stepKg: number;
}

const LB_PER_KG = 2.20462;
/** Built-in kg steps as the plates and dumbbells of a pound gym: 2.5 kg -> 5 lb, 5 kg -> 10 lb. */
const poundStepKg = (kg: number) => (Math.max(1, Math.round((kg * LB_PER_KG) / 2.5)) * 2.5) / LB_PER_KG;

export function resolveLoadSetup(
  exercise: Pick<Exercise, 'loadMode' | 'baseWeightKg' | 'defaultIncrementKg' | 'equipmentType'>,
  equipment?: Pick<GymEquipment, 'customBaseWeightKg' | 'baseWeightConfirmed' | 'customIncrementKg'> | null,
  unit: UnitSystem = 'kg',
): LoadSetup {
  const mode = exercise.loadMode;
  const hasBase = mode === 'bar_plates' || mode === 'stack';
  const defaultBaseKg =
    unit === 'lb' && exercise.baseWeightKg === STANDARD_BARBELL_KG ? 45 / LB_PER_KG : exercise.baseWeightKg;
  const baseKg = hasBase ? Math.max(0, equipment?.customBaseWeightKg ?? defaultBaseKg) : 0;
  const isStandardBar =
    exercise.equipmentType === 'barbell' &&
    equipment?.customBaseWeightKg == null &&
    exercise.baseWeightKg === STANDARD_BARBELL_KG;

  let baseStatus: BaseStatus = 'confirmed';
  if (mode === 'bar_plates' && !equipment?.baseWeightConfirmed && !isStandardBar) {
    baseStatus = baseKg > 0 ? 'estimated' : 'unset';
  }
  const defaultStepKg = exercise.defaultIncrementKg;
  const stepKg =
    equipment?.customIncrementKg ?? (unit === 'lb' && defaultStepKg > 0 ? poundStepKg(defaultStepKg) : defaultStepKg);
  return { mode, baseKg, baseStatus, stepKg: stepKg > 0 ? stepKg : 0 };
}

/** Rounds to a weight that can really be loaded: base + whole steps, never below the empty bar. */
export function roundToLoadable(
  weightKg: number,
  setup: LoadSetup,
  direction: 'nearest' | 'up' | 'down' = 'nearest',
): number {
  if (setup.mode === 'none') return 0;
  if (setup.stepKg <= 0) return setup.mode === 'bodyweight' ? 0 : Math.max(0, weightKg);
  // One dumbbell or one pin position is the least you can pick; plates and added weight can be zero.
  const minSteps =
    setup.mode === 'bar_plates' || setup.mode === 'bodyweight' || setup.mode === 'assisted' ? 0 : 1;
  const raw = (weightKg - setup.baseKg) / setup.stepKg;
  const eps = 1e-6;
  const steps =
    direction === 'up' ? Math.ceil(raw - eps) : direction === 'down' ? Math.floor(raw + eps) : Math.round(raw);
  return Number((setup.baseKg + Math.max(minSteps, steps) * setup.stepKg).toFixed(3));
}

/** One stepper press. Snaps an off-grid number (e.g. typed by hand) back onto the grid. */
export function stepLoad(weightKg: number, setup: LoadSetup, delta: 1 | -1): number {
  if (setup.stepKg <= 0) return weightKg;
  const next = roundToLoadable(weightKg + delta * setup.stepKg, setup, delta > 0 ? 'down' : 'up');
  return delta > 0 ? Math.max(next, weightKg) : Math.min(next, weightKg);
}

export interface LoadBreakdown {
  mode: LoadMode;
  baseStatus: BaseStatus;
  /** All numbers below are in the display unit. */
  total: number;
  base: number;
  added: number;
  perSide: number;
  plates: number[];
  /** Part of perSide that standard plates cannot make. */
  leftover: number;
}

export function platesPerSide(perSide: number, unit: UnitSystem): { plates: number[]; leftover: number } {
  const plates: number[] = [];
  let rest = perSide;
  for (const p of PLATES[unit]) {
    while (rest >= p - 1e-6) {
      plates.push(p);
      rest -= p;
    }
  }
  return { plates, leftover: Math.max(0, Number(rest.toFixed(2))) };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Splits a logged weight into what is already there (bar, machine) and what has to be added. */
export function breakDownLoad(weightKg: number, setup: LoadSetup, unit: UnitSystem): LoadBreakdown {
  const conv = (kg: number) => (unit === 'lb' ? kgToDisplay(kg, 'lb') : round2(kg));
  const total = conv(weightKg);
  if (setup.mode !== 'bar_plates') {
    return {
      mode: setup.mode,
      baseStatus: setup.baseStatus,
      total: setup.mode === 'dumbbell_pair' ? round2(total * 2) : total,
      base: conv(setup.baseKg),
      added: total,
      perSide: total,
      plates: [],
      leftover: 0,
    };
  }
  const base = conv(setup.baseKg);
  const added = Math.max(0, round2(total - base));
  const perSide = round2(added / 2);
  return {
    mode: 'bar_plates',
    baseStatus: setup.baseStatus,
    total,
    base,
    added,
    perSide,
    ...platesPerSide(perSide, unit),
  };
}

// ==================== WHAT THE MUSCLES REALLY MOVE ====================

type LoadedExercise = Pick<Exercise, 'category' | 'trackingMode' | 'loadMode' | 'bodyweightFactor'>;

/** Logged weight -> weight moved, so a bodyweight pull-up counts as ~80 kg and not as 0 kg. */
export function toSystemLoad(ex: LoadedExercise, weightKg: number, bodyweightKg: number): number {
  if (ex.loadMode === 'bodyweight') return bodyweightKg * ex.bodyweightFactor + weightKg;
  if (ex.loadMode === 'assisted') return Math.max(0, bodyweightKg * ex.bodyweightFactor - weightKg);
  return weightKg;
}

export function fromSystemLoad(ex: LoadedExercise, systemKg: number, bodyweightKg: number): number {
  if (ex.loadMode === 'bodyweight') return Math.max(0, systemKg - bodyweightKg * ex.bodyweightFactor);
  if (ex.loadMode === 'assisted') return Math.max(0, bodyweightKg * ex.bodyweightFactor - systemKg);
  return systemKg;
}

/** False for timed holds and for moves like crunches, where kg says nothing about 1RM. */
export function usesStrengthModel(ex: LoadedExercise): boolean {
  if (ex.category !== 'strength' || ex.trackingMode === 'seconds' || ex.loadMode === 'none') return false;
  if (ex.loadMode === 'bodyweight' || ex.loadMode === 'assisted') return ex.bodyweightFactor > 0;
  return true;
}

/** Single-arm and single-leg work done one side after the other: every set is done once per side. */
export function isPerSideExercise(ex: Pick<Exercise, 'isUnilateral' | 'loadMode'>): boolean {
  return ex.isUnilateral && ex.loadMode !== 'dumbbell_pair';
}

/** Left and right are logged one by one and make up one set together. */
export const setShare = (s: { side?: Side | null }): number => (s.side ? 0.5 : 1);

/** Puts left and right of the same set next to each other, unless their weights differ. */
export function bySet<T extends { setNumber: number; side?: Side | null; actualWeightKg: number }>(sets: T[]): { kg: number; sets: T[] }[] {
  const groups: { kg: number; sets: T[] }[] = [];
  for (const s of sets) {
    const last = groups[groups.length - 1];
    if (s.side && last?.kg === s.actualWeightKg && last.sets[0].side && last.sets[0].setNumber === s.setNumber) last.sets.push(s);
    else groups.push({ kg: s.actualWeightKg, sets: [s] });
  }
  return groups;
}

export function isCoreExercise(ex: Pick<Exercise, 'movementPattern'>): boolean {
  return ex.movementPattern === 'core_flexion' || ex.movementPattern === 'core_stability';
}

export function isIsolationExercise(ex: Pick<Exercise, 'movementPattern'>): boolean {
  return [
    'lateral_raise',
    'rear_delt',
    'elbow_flexion',
    'elbow_extension',
    'calf_raise',
    'quad_isolation',
    'hamstring_isolation',
  ].includes(ex.movementPattern);
}

/** Keeps "3 x 12" sensible when a swap moves between counted reps and timed holds. */
export function convertRepRange(
  from: Pick<Exercise, 'trackingMode'>,
  to: Pick<Exercise, 'trackingMode'>,
  repMin: number,
  repMax: number,
): { repMin: number; repMax: number } {
  if (from.trackingMode === to.trackingMode) return { repMin, repMax };
  return to.trackingMode === 'seconds' ? { repMin: 30, repMax: 45 } : { repMin: 10, repMax: 15 };
}

/** e1RM (in moved weight) of the sets in a baseline or a session. 0 when kg is not meaningful. */
export function e1rmOfSets(ex: LoadedExercise, sets: BaselineSet[], bodyweightKg: number): number {
  if (!usesStrengthModel(ex)) return 0;
  return sessionE1rmFromSets(
    sets.map((s) => computeSetE1rm(toSystemLoad(ex, s.weightKg, bodyweightKg), s.reps, s.rir)),
  );
}

/** Weight without the quarter-kg rounding used for estimates: a machine can read 41.3 kg. */
export function exactWeight(kg: number, unit: UnitSystem): number {
  return unit === 'lb' ? kgToDisplay(kg, 'lb') : round2(kg);
}
