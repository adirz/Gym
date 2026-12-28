import type { BaselineSet } from '../types/domain';
import example from './startingPoint.example';

/**
 * Strength and machine weights from before the app had any history. Without them the app starts
 * with careful weights and learns from the first workouts.
 *
 * To start from your own training log, copy startingPoint.example.ts to startingPoint.local.ts and
 * fill in your numbers before building. Git ignores that file, so it stays on your computer.
 */
export interface StartingPoint {
  /**
   * Working sets by exercise id. Barbell and machine numbers are totals including the bar or
   * machine, dumbbell numbers are per hand, bodyweight numbers are added kg, and timed holds store
   * seconds as reps. This only seeds exercises without history and never creates workouts.
   */
  log: Record<string, BaselineSet[]>;
  /** Lifts the log does not cover: deliberately light guesses, which never count as achievements. */
  estimates: Record<string, BaselineSet[]>;
  /** Bars and machines at the main gym. */
  equipment: Record<string, BaselineEquipment>;
  /** Steps between the dumbbells on the rack; null = the default of each exercise. */
  dumbbellStepKg: number | null;
  /** Incline and speed of cardio logged before the app had fields for them, by the id of the entry. */
  cardioSettings: Record<string, { inclinePct: number; speedKmh: number }>;
}

export interface BaselineEquipment {
  baseWeightKg?: number;
  /** Without this the app shows the weight as an estimate until the user confirms it. */
  baseConfirmed?: boolean;
  incrementKg?: number;
}

const NOTHING_KNOWN: StartingPoint = { log: {}, estimates: {}, equipment: {}, dumbbellStepKg: null, cardioSettings: {} };

const own = Object.values(import.meta.glob<StartingPoint>('./startingPoint.local.ts', { eager: true, import: 'default' }))[0];

/** Tests use the example, so that they give the same result on every computer. */
export const STARTING_POINT: StartingPoint = import.meta.env.MODE === 'test' ? example : (own ?? NOTHING_KNOWN);
