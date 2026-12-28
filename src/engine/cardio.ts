import type { AerobicLog, AerobicZone, CardioPlan, CardioSettings, Exercise } from '../types/domain';
import { clamp } from './math';

export const ZONES: AerobicZone[] = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'];

/** Share of the highest heart rate, the usual five steps. */
const ZONE_SHARE: Record<AerobicZone, [from: number, to: number]> = {
  Z1: [0.5, 0.6],
  Z2: [0.6, 0.7],
  Z3: [0.7, 0.8],
  Z4: [0.8, 0.9],
  Z5: [0.9, 1],
};
/** How hard each step feels, 1 to 10. */
export const ZONE_RPE: Record<AerobicZone, number> = { Z1: 3, Z2: 5, Z3: 6.5, Z4: 8, Z5: 9.5 };

/** Highest heart rate from age (Tanaka: 208 - 0.7 x age). Good to about 10 beats. */
export function estimateMaxHr(birthYear: number | null, nowIso = new Date().toISOString()): number {
  const age = birthYear ? clamp(new Date(nowIso).getFullYear() - birthYear, 10, 95) : 35;
  return Math.round(208 - 0.7 * age);
}

export const zonePulse = (zone: AerobicZone, maxHr: number): [number, number] => [
  Math.round(ZONE_SHARE[zone][0] * maxHr),
  Math.round(ZONE_SHARE[zone][1] * maxHr),
];

export const zoneOfPulse = (bpm: number, maxHr: number): AerobicZone =>
  ZONES.find((z) => bpm < ZONE_SHARE[z][1] * maxHr) ?? 'Z5';

/** How hard it really was: from the pulse if there is one, or else how it felt. */
export function actualZone(log: Pick<AerobicLog, 'avgHr' | 'rpe' | 'zoneTarget'>, maxHr: number): AerobicZone {
  if (log.avgHr) return zoneOfPulse(log.avgHr, maxHr);
  if (log.rpe <= 0) return log.zoneTarget;
  return ZONES.reduce((best, z) => (Math.abs(ZONE_RPE[z] - log.rpe) < Math.abs(ZONE_RPE[best] - log.rpe) ? z : best));
}

export type CardioControl = 'treadmill' | 'level' | 'none';

/** Which settings the machine has. */
export function cardioControl(ex: Pick<Exercise, 'name' | 'equipmentType' | 'aliases'>): CardioControl {
  if (/treadmill/i.test(`${ex.name} ${ex.aliases.join(' ')}`)) return 'treadmill';
  return ex.equipmentType === 'cardio_machine' ? 'level' : 'none';
}

export const NO_SETTINGS: CardioSettings = { inclinePct: null, speedKmh: null, level: null };

/** Oxygen use of walking up a slope, ml/kg/min (ACSM). */
const walkingVo2 = (speedKmh: number, inclinePct: number): number => {
  const metersPerMin = (speedKmh * 1000) / 60;
  return 3.5 + 0.1 * metersPerMin + 1.8 * metersPerMin * (inclinePct / 100);
};
/** Share of the highest oxygen use that belongs to a share of the highest pulse (Swain). */
const vo2Share = (pulseShare: number): number => clamp((pulseShare - 0.37) / 0.64, 0.1, 1);

const half = (n: number) => Math.round(n * 2) / 2;

/**
 * What to set on the machine. Starts from the last time. The settings only change when the pulse
 * was clearly outside of what the session is for. One step higher than planned is left alone,
 * because the pulse is higher after lifting and the user chose those settings, unless the session
 * is much longer this time.
 */
export function suggestCardio(params: {
  exercise: Exercise;
  zone: AerobicZone;
  durationMin: number;
  /** The most recent session on this machine. */
  last?: AerobicLog;
  maxHr: number;
}): { plan: CardioPlan; reason: string | null } {
  const { exercise, zone, durationMin, last, maxHr } = params;
  const control = cardioControl(exercise);
  const base: CardioPlan = { ...NO_SETTINGS, zone, durationMin };

  const knownLast = last && (last.speedKmh !== null || last.level !== null);
  if (!knownLast) {
    if (control !== 'treadmill') return { plan: base, reason: null };
    // Brisk walk uphill for an easy day; harder days are for running, where only the user knows the speed
    const easy = zone === 'Z1' || zone === 'Z2';
    return { plan: easy ? { ...base, inclinePct: 6, speedKmh: 5 } : base, reason: null };
  }

  const plan: CardioPlan = { ...base, inclinePct: last.inclinePct, speedKmh: last.speedKmh, level: last.level };
  if (last.zoneTarget !== zone || !last.avgHr) return { plan, reason: 'Same settings as last time' };

  const steps = ZONES.indexOf(zoneOfPulse(last.avgHr, maxHr)) - ZONES.indexOf(zone);
  const muchLonger = durationMin * 60 > last.durationSec * 1.5;
  if (steps === 0 || (steps === 1 && !muchLonger)) {
    return { plan, reason: `Same settings as last time (pulse ${last.avgHr})` };
  }

  const [low, high] = zonePulse(zone, maxHr);
  const harder = steps < 0;
  if (control === 'treadmill' && last.speedKmh && last.inclinePct !== null && last.speedKmh <= 7.5) {
    const wanted = (harder ? (low + high) / 2 : high) / maxHr;
    const target = walkingVo2(last.speedKmh, last.inclinePct) * (vo2Share(wanted) / vo2Share(last.avgHr / maxHr));
    const flat = walkingVo2(last.speedKmh, 0);
    const slope = (target - flat) / (walkingVo2(last.speedKmh, 1) - flat);
    plan.inclinePct = clamp(half(clamp(slope, last.inclinePct - 4, last.inclinePct + 3)), 0, 15);
  } else if (control === 'treadmill' && last.speedKmh) {
    plan.speedKmh = half(last.speedKmh * (harder ? 1.07 : 0.92));
  } else if (last.level !== null) {
    plan.level = Math.max(1, last.level + (harder ? 1 : -1));
  }
  return {
    plan,
    reason: harder
      ? `A little harder: pulse was ${last.avgHr} last time, the aim is ${low}-${high}`
      : `A little easier${steps === 1 ? ', because it is longer' : ''}: pulse was ${last.avgHr} last time, the aim is ${low}-${high}`,
  };
}

// ==================== PULSE BETWEEN SETS ====================

export type PulseVerdict = 'recovered' | 'too_early' | 'still_high' | 'during_cardio' | 'no_moment';

/**
 * Reads a pulse by the moment it was taken. Right after a set a high pulse is normal; the same
 * number a minute and a half later means the body has not recovered yet.
 */
export function judgePulse(
  log: { bpm: number; secondsAfterSet?: number | null; context?: string },
  maxHr: number,
): PulseVerdict {
  if (log.context === 'cardio') return 'during_cardio';
  const share = log.bpm / maxHr;
  if (share <= 0.6) return 'recovered';
  if (log.secondsAfterSet == null) return 'no_moment';
  if (log.secondsAfterSet < 60) return 'too_early';
  return share >= 0.67 ? 'still_high' : 'recovered';
}
