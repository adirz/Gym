import type { MuscleGroup, TimeBucket, UnitSystem } from '../types/domain';

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * RIR-adjusted hybrid Epley / Lombardi e1RM formula.
 * Uses Epley up to 12 effective reps, then smoothly switches to Lombardi damping
 * so high-rep (12-20 rep) sets do not artificially inflate 1RM estimates.
 */
export function computeSetE1rm(weightKg: number, reps: number, rir: number): number {
  if (weightKg <= 0 || reps <= 0) return 0;
  const effReps = Math.max(1, reps + clamp(rir, 0, 4));
  if (effReps <= 12) {
    return weightKg * (1 + effReps / 30);
  }
  const at12 = 1 + 12 / 30; // 1.4
  return weightKg * at12 * Math.pow(effReps / 12, 0.1);
}

/**
 * Inverse of computeSetE1rm scaled by personal per-exercise enduranceSlopeAlpha.
 * alpha > 1 means user performs better at high reps relative to their 1RM;
 * alpha < 1 means user is more fast-twitch (stronger at low reps, steeper drop at high reps).
 */
export function weightForTargetReps(
  e1rmKg: number,
  targetReps: number,
  targetRir: number,
  enduranceSlopeAlpha = 1.0,
): number {
  if (e1rmKg <= 0) return 0;
  const effReps = Math.max(1, targetReps + clamp(targetRir, 0, 4));
  const alpha = clamp(enduranceSlopeAlpha, 0.85, 1.15);
  let divisor: number;
  if (effReps <= 12) {
    divisor = 1 + effReps / 30;
  } else {
    divisor = 1.4 * Math.pow(effReps / 12, 0.1);
  }
  // Apply endurance slope more strongly above 6 reps
  const repSpread = Math.max(0, effReps - 5) / 10;
  const slopeFactor = 1 + (alpha - 1) * repSpread;
  return (e1rmKg / divisor) * slopeFactor;
}

/** Most reps that a weight allows, at least `min` and at most `max`. */
export function repsAtWeight(
  e1rmKg: number,
  weightKg: number,
  rir: number,
  min: number,
  max: number,
  enduranceSlopeAlpha = 1.0,
): number {
  let reps = min;
  while (reps < max && weightForTargetReps(e1rmKg, reps + 1, rir, enduranceSlopeAlpha) >= weightKg * 0.995) reps++;
  return reps;
}

/** One e1RM for a whole session: mostly the best set, tempered by the average. */
export function sessionE1rmFromSets(setE1rms: number[]): number {
  const valid = setE1rms.filter((v) => v > 0);
  if (valid.length === 0) return 0;
  const avg = valid.reduce((a, b) => a + b, 0) / valid.length;
  return 0.65 * Math.max(...valid) + 0.35 * avg;
}

export function roundToEquipmentStep(weightKg: number, incrementKg: number): number {
  if (weightKg <= 0) return 0;
  const step = incrementKg > 0 ? incrementKg : 2.5;
  return Math.max(step, Math.round(weightKg / step) * step);
}

export function kgToDisplay(kg: number, unit: UnitSystem): number {
  if (unit === 'lb') {
    return Math.round(kg * 2.20462 * 2) / 2;
  }
  return Math.round(kg * 4) / 4;
}

export function displayToKg(val: number, unit: UnitSystem): number {
  if (unit === 'lb') {
    return Math.round((val / 2.20462) * 4) / 4;
  }
  return val;
}

export function formatWeight(kg: number, unit: UnitSystem): string {
  const v = kgToDisplay(kg, unit);
  return `${Number.isInteger(v) ? v : v.toFixed(1)} ${unit}`;
}

export function getTimeBucket(hour: number): TimeBucket {
  if (hour >= 5 && hour < 9) return 'early_am';
  if (hour >= 9 && hour < 14) return 'midday';
  if (hour >= 14 && hour < 19) return 'afternoon';
  return 'evening';
}

export function getMuscleRecoveryHalfLifeHours(muscle: MuscleGroup): number {
  switch (muscle) {
    case 'quads':
    case 'hamstrings':
    case 'glutes':
    case 'lower_back':
      return 60;
    case 'chest':
    case 'mid_chest':
    case 'upper_chest':
    case 'lower_chest':
    case 'lats':
    case 'upper_back':
      return 48;
    case 'cardio_system':
      return 20;
    default:
      // Arms, delts, calves, abs recover faster
      return 36;
  }
}

export function decayFatigue(
  fatigue: number,
  elapsedHours: number,
  halfLifeHours: number,
): number {
  if (fatigue <= 0 || elapsedHours <= 0) return clamp(fatigue, 0, 1);
  return clamp(fatigue * Math.pow(0.5, elapsedHours / Math.max(1, halfLifeHours)), 0, 1);
}

export function formatDurationClock(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
