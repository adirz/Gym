import {
  ALL_MUSCLE_GROUPS,
  normalizeMuscleGroup,
  type AerobicLog,
  type CycleSlot,
  type Exercise,
  type HarmonizerSlotScore,
  type MuscleFatigueState,
  type MuscleGroup,
  type ReadinessCheckin,
  type SetMuscleWork,
  type Side,
  type Workout,
} from '../types/domain';
import { setShare } from './load';
import { clamp, decayFatigue, getMuscleRecoveryHalfLifeHours } from './math';

export interface CompletedSetSnapshot {
  exerciseId: string;
  completedAt: string;
  rir: number;
  hitFailure: boolean;
  setType: string;
  musclesWorked?: SetMuscleWork[];
  side?: Side | null;
}

/**
 * Replays rolling 10-day sets to compute:
 * - Effective set volume per muscle (direct = 1.0, synergist = 0.5)
 * - Exponentially decayed acute local fatigue in [0, 1]
 */
export function recomputeMuscleFatigueAndVolume(
  exercises: Exercise[],
  recentSets10d: CompletedSetSnapshot[],
  nowIso = new Date().toISOString(),
): MuscleFatigueState[] {
  const nowMs = new Date(nowIso).getTime();
  const exMap = new Map(exercises.map((e) => [e.id, e]));

  const fatigueAcc = new Map<MuscleGroup, number>();
  const volAcc = new Map<MuscleGroup, number>();
  const lastTrained = new Map<MuscleGroup, string>();

  for (const mg of ALL_MUSCLE_GROUPS) {
    fatigueAcc.set(mg, 0);
    volAcc.set(mg, 0);
  }

  for (const s of recentSets10d) {
    if (s.setType === 'warmup') continue;
    const ex = exMap.get(s.exerciseId);
    if (!ex) continue;

    const setMs = new Date(s.completedAt).getTime();
    const elapsedHours = Math.max(0, (nowMs - setMs) / (1000 * 3600));
    if (elapsedHours > 240) continue; // > 10 days

    const proximity = clamp((10 - clamp(s.rir, 0, 5)) / 10, 0.4, 1.0);
    const failureBoost = s.hitFailure ? 1.25 : 1.0;

    const musclesForSet =
      s.musclesWorked && s.musclesWorked.length > 0
        ? s.musclesWorked
        : ex?.muscles ?? [];

    for (const m of musclesForSet) {
      const mg = normalizeMuscleGroup(m.muscleGroup);
      if (mg === 'cardio_system') continue;
      // Volume count (primary 1.0, add-on 0.5, stabilizer 0.25)
      const work = m.activationWeight * setShare(s);
      volAcc.set(mg, (volAcc.get(mg) ?? 0) + work);

      // Acute fatigue contribution decayed to `now`
      const baseCost = work * 0.14 * (0.6 + 0.4 * proximity) * failureBoost;
      const halfLife = getMuscleRecoveryHalfLifeHours(mg);
      const decayed = decayFatigue(baseCost, elapsedHours, halfLife);
      fatigueAcc.set(mg, clamp((fatigueAcc.get(mg) ?? 0) + decayed, 0, 1));

      const prevLast = lastTrained.get(mg);
      if (!prevLast || s.completedAt > prevLast) {
        lastTrained.set(mg, s.completedAt);
      }
    }
  }

  return ALL_MUSCLE_GROUPS.map((mg) => ({
    muscleGroup: mg,
    acuteFatigue: Number((fatigueAcc.get(mg) ?? 0).toFixed(3)),
    effectiveSets10d: Number((volAcc.get(mg) ?? 0).toFixed(1)),
    lastTrainedAt: lastTrained.get(mg) ?? null,
    updatedAt: nowIso,
  }));
}

export function getAerobicMinutesInWindow(
  aerobicLogs: AerobicLog[],
  windowDays: number,
  nowIso = new Date().toISOString(),
): number {
  const cutoffMs = new Date(nowIso).getTime() - windowDays * 24 * 3600 * 1000;
  let totalSec = 0;
  for (const log of aerobicLogs) {
    if (new Date(log.completedAt).getTime() >= cutoffMs) {
      totalSec += log.durationSec;
    }
  }
  return Math.round(totalSec / 60);
}

const DAY_MS = 24 * 3600 * 1000;
/** Calendar days between two moments, in the user's own time zone. */
export function calendarDaysBetween(fromIso: string, toIso: string): number {
  const day = (iso: string) => {
    const d = new Date(iso);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  };
  return Math.round(day(toIso) - day(fromIso));
}

const isCardioDay = (slot: CycleSlot) => slot.modality === 'aerobic_z2' || slot.modality === 'aerobic_hiit';
/** Walking, cycling and rowing work the legs too. */
export const loadsLegs = (slot: CycleSlot) => trainsLegs(slot) || isCardioDay(slot);

/**
 * The day of the plan that is due: the first one of this round that has not been done. A day that
 * was skipped comes back, instead of being lost until the next round. Cardio only comes back where
 * the legs are free the day before and the day after. Rest days pass by themselves, because nobody
 * logs them: every calendar day without training counts as one.
 */
export function nextPlanDay(
  slots: CycleSlot[],
  workouts: Pick<Workout, 'cycleSlotId' | 'startedAt' | 'status'>[],
  nowIso = new Date().toISOString(),
): CycleSlot | null {
  const ordered = [...slots].sort((a, b) => a.slotOrder - b.slotOrder);
  const training = ordered.filter((s) => s.modality !== 'rest');
  if (training.length === 0) return ordered[0] ?? null;

  const known = new Set(training.map((s) => s.id));
  const inPlan = workouts
    .filter((w) => w.status === 'completed' && known.has(w.cycleSlotId ?? ''))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  // A round left unfinished long ago does not decide what is due today
  const longAgo = (fromIso: string, toIso: string) => calendarDaysBetween(fromIso, toIso) > slots.length * 1.5;
  if (inPlan.length === 0 || longAgo(inPlan[inPlan.length - 1].startedAt, nowIso)) return training[0];

  let done = new Set<string>();
  inPlan.forEach((w, i) => {
    const id = w.cycleSlotId!;
    if (i === 0 || longAgo(inPlan[i - 1].startedAt, w.startedAt)) {
      // Where the known history starts, the user is this far into the round
      done = new Set(training.slice(0, training.findIndex((s) => s.id === id) + 1).map((s) => s.id));
      return;
    }
    // Going on with the next round although a day is missing. Doing a day twice early on is not that.
    const nextRound = done.has(id) && done.size > training.length / 2;
    if (nextRound || done.size === training.length) done = new Set();
    done.add(id);
  });
  if (done.size === training.length) done = new Set();

  const last = inPlan[inPlan.length - 1];
  const lastIndex = ordered.findIndex((s) => s.id === last.cycleSlotId);
  const legsYesterday = loadsLegs(ordered[lastIndex]) && calendarDaysBetween(last.startedAt, nowIso) <= 1;
  const left = training.filter((s) => !done.has(s.id));
  const next =
    left.find((s, i) => {
      const skippedCardio = done.size > 0 && isCardioDay(s) && ordered.indexOf(s) < lastIndex;
      return !skippedCardio || !(legsYesterday || (left[i + 1] && loadsLegs(left[i + 1])));
    }) ?? training[0];
  // Rest days that directly follow the last training day
  const following = [...ordered.slice(lastIndex + 1), ...ordered.slice(0, lastIndex)];
  const nextTraining = following.find((s) => s.modality !== 'rest') ?? training[0];
  const restDays = following.includes(nextTraining) ? following.slice(0, following.indexOf(nextTraining)) : following;
  const daysOff = calendarDaysBetween(last.startedAt, nowIso) - 1;
  // Out of order the user has already chosen to go on, so no rest day is put in between
  return next === nextTraining && daysOff >= 0 && daysOff < restDays.length ? restDays[daysOff] : next;
}

/** Easy cardio to add after an upper-body day while the 10-day total is behind. The day says how much; 0 means none. */
export function finisherMinutes(
  slot: CycleSlot,
  aerobicDone10d: number,
  aerobicTarget10d: number,
  availableMinutes: number,
): number {
  const lifting = slot.modality === 'strength_heavy' || slot.modality === 'hypertrophy_high_rep';
  const behind = (aerobicTarget10d - aerobicDone10d) / Math.max(30, aerobicTarget10d);
  if (!lifting || trainsLegs(slot) || behind <= 0.25 || availableMinutes < 55) return 0;
  return slot.aerobicTargetMin;
}

export const trainsLegs = (slot: CycleSlot) =>
  slot.targetMuscles.includes('quads') || slot.targetMuscles.includes('hamstrings');

/**
 * Ranks which day of the plan in use fits TODAY best based on:
 * 1) Target muscle recovery (local acute fatigue)
 * 2) Order of the plan and how long ago each day was done
 * 3) Interference guardrails (protects Heavy Legs from HIIT and back-to-back same-muscle lifts)
 * 4) Aerobic quota tracking + optional easy cardio after upper-body lifts
 * 5) User's daily focusOverride & readiness
 */
export function rankCycleSlotsForToday(
  slots: CycleSlot[],
  recentWorkouts: Workout[],
  recentAerobicLogs: AerobicLog[],
  muscleStates: Map<MuscleGroup, MuscleFatigueState>,
  checkin: ReadinessCheckin,
  aerobicTarget10dMin = 160,
  nowIso = new Date().toISOString(),
): HarmonizerSlotScore[] {
  const nowMs = new Date(nowIso).getTime();
  const completedWorkouts = recentWorkouts.filter((w) => w.status === 'completed');
  const slotById = new Map(slots.map((s) => [s.id, s]));

  const lastDoneBySlot = new Map<string, number>();
  for (const w of completedWorkouts) {
    if (!w.cycleSlotId) continue;
    const daysAgo = (nowMs - new Date(w.startedAt).getTime()) / (1000 * 3600 * 24);
    const existing = lastDoneBySlot.get(w.cycleSlotId);
    if (existing === undefined || daysAgo < existing) {
      lastDoneBySlot.set(w.cycleSlotId, daysAgo);
    }
  }

  // Detect recent heavy legs or HIIT for interference guardrails
  const recentHeavyLegsHours = completedWorkouts
    .filter((w) => {
      if (w.modality !== 'strength_heavy') return false;
      // Workouts from another plan are only known by their title
      const slot = slotById.get(w.cycleSlotId ?? '');
      return slot ? trainsLegs(slot) : /leg|squat|deadlift|full body/i.test(w.title);
    })
    .map((w) => (nowMs - new Date(w.startedAt).getTime()) / (1000 * 3600))
    .sort((a, b) => a - b)[0];

  const recentHiitHours = completedWorkouts
    .filter((w) => w.modality === 'aerobic_hiit')
    .map((w) => (nowMs - new Date(w.startedAt).getTime()) / (1000 * 3600))
    .sort((a, b) => a - b)[0];

  // Count recent lifting days in last 3 days
  const liftsLast72h = completedWorkouts.filter((w) => {
    const hrs = (nowMs - new Date(w.startedAt).getTime()) / (1000 * 3600);
    return hrs <= 72 && (w.modality === 'strength_heavy' || w.modality === 'hypertrophy_high_rep');
  }).length;

  const aerobic10dMin = getAerobicMinutesInWindow(recentAerobicLogs, 10, nowIso);
  const aerobicDeficitRatio = clamp((aerobicTarget10dMin - aerobic10dMin) / Math.max(30, aerobicTarget10dMin), 0, 1);

  const naturalNext = nextPlanDay(slots, completedWorkouts, nowIso);
  const focus = checkin.focusOverride?.toLowerCase().trim();

  const results: HarmonizerSlotScore[] = slots.map((slot) => {
    const reasons: string[] = [];
    const daysSinceLastDone = lastDoneBySlot.get(slot.id) ?? null;

    // 1. Target muscle recovery
    const liftMuscles = slot.targetMuscles.filter((m) => m !== 'cardio_system');
    let avgRecovery = 1.0;
    if (liftMuscles.length > 0) {
      const sumRec = liftMuscles.reduce((acc, mg) => {
        const f = muscleStates.get(mg)?.acuteFatigue ?? 0;
        const sorePenalty = checkin.soreMuscles.includes(mg) ? 0.25 : 0;
        return acc + clamp(1 - f - sorePenalty, 0, 1);
      }, 0);
      avgRecovery = sumRec / liftMuscles.length;
    }

    let score = 50;

    // The plan's own order decides, so that the days shown in advance come true. Only a poor day,
    // a tired muscle or the user's own wish changes it.
    if (slot.id === naturalNext?.id && !focus) {
      score += 40;
      reasons.push('Next in your plan');
    }

    // Overdue bonus (caps at +25)
    if (daysSinceLastDone === null) {
      score += 14;
      reasons.push('Not done yet in this plan');
    } else if (daysSinceLastDone >= 7) {
      score += clamp((daysSinceLastDone - 5) * 4, 8, 24);
      reasons.push(`Last done ${Math.round(daysSinceLastDone)}d ago`);
    } else if (daysSinceLastDone < 2.5 && slot.modality !== 'aerobic_z2') {
      score -= 28;
      reasons.push(`Trained recently (${daysSinceLastDone.toFixed(1)}d ago)`);
    }

    // Recovery alignment
    if (liftMuscles.length > 0) {
      score += (avgRecovery - 0.5) * 40;
      if (avgRecovery >= 0.85) {
        reasons.push(`Target muscles ${Math.round(avgRecovery * 100)}% recovered`);
      } else if (avgRecovery < 0.65) {
        reasons.push(`Target muscles still fatigued (${Math.round(avgRecovery * 100)}% ready)`);
      }
    }

    // Readiness modality matching
    if (slot.modality === 'strength_heavy') {
      if (checkin.computedMultiplier >= 0.98) {
        score += 8;
        reasons.push('High readiness fits heavy low-rep strength');
      } else if (checkin.computedMultiplier < 0.91) {
        score -= 14;
        reasons.push('Lower readiness — consider high reps or easy cardio today');
      }
    } else if (slot.modality === 'aerobic_z2') {
      if (aerobicDeficitRatio > 0.35) {
        score += 16 * aerobicDeficitRatio;
        reasons.push(`Aerobic base behind target (${aerobic10dMin}/${aerobicTarget10dMin} min in 10d)`);
      }
      if (checkin.computedMultiplier < 0.92 || liftsLast72h >= 3) {
        score += 14;
        reasons.push('Ideal active-recovery cardio between heavy lifts');
      }
    } else if (slot.modality === 'aerobic_hiit') {
      if (aerobicDeficitRatio > 0.3) {
        score += 10 * aerobicDeficitRatio;
      }
      if (checkin.computedMultiplier < 0.92) {
        score -= 12;
      }
    } else if (slot.modality === 'rest') {
      if (liftsLast72h >= 3 && checkin.computedMultiplier < 0.92) {
        score += 24;
        reasons.push('3 lifting sessions in 72h + low freshness — rest recommended');
      } else if (slot.id !== naturalNext?.id) {
        score -= 15;
      }
    }

    // Interference guardrails
    let interferencePenalty = 0;
    const isLegSlot = trainsLegs(slot);
    if (slot.modality === 'aerobic_hiit' && recentHeavyLegsHours !== undefined && recentHeavyLegsHours < 36) {
      interferencePenalty += 22;
      reasons.push('Interference guard: heavy legs <36h ago');
    }
    if (isLegSlot && slot.modality === 'strength_heavy' && recentHiitHours !== undefined && recentHiitHours < 30) {
      interferencePenalty += 20;
      reasons.push('Interference guard: HIIT <30h ago');
    }
    score -= interferencePenalty;

    // Explicit user focus override
    if (focus) {
      if (focus === 'aerobics' && (slot.modality === 'aerobic_z2' || slot.modality === 'aerobic_hiit')) {
        score += 45;
        reasons.unshift('Matches your focus: Aerobics');
      } else if (focus === 'strength' && slot.modality === 'strength_heavy') {
        score += 38;
        reasons.unshift('Matches your focus: Heavy Strength');
      } else if (focus === 'hypertrophy' && slot.modality === 'hypertrophy_high_rep') {
        score += 38;
        reasons.unshift('Matches your focus: High-Rep Mid-Strength');
      } else if (slot.targetMuscles.some((m) => m.includes(focus))) {
        score += 38;
        reasons.unshift(`Matches your muscle focus: ${focus}`);
      }
    }

    const recommendedAerobicFinisherMin = finisherMinutes(
      slot,
      aerobic10dMin,
      aerobicTarget10dMin,
      checkin.availableMinutes,
    );

    return {
      slot,
      score: Number(score.toFixed(1)),
      avgMuscleRecovery: Number(avgRecovery.toFixed(2)),
      daysSinceLastDone: daysSinceLastDone !== null ? Number(daysSinceLastDone.toFixed(1)) : null,
      interferencePenalty,
      reasons: reasons.slice(0, 3),
      recommendedAerobicFinisherMin,
    };
  });

  return results.sort((a, b) => b.score - a.score);
}
