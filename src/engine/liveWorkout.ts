import { uid } from './uid';
import type {
  AerobicZone,
  CardioPlan,
  CardioSettings,
  Exercise,
  GeneratedWorkoutPlan,
  Pace,
  PrescribedExercisePlan,
  SuggestedWork,
} from '../types/domain';
import { recalibrateNextSetLive, type LiveRecalibrationResult } from './adaptive';
import { NO_SETTINGS } from './cardio';
import { isCoreExercise, type LoadSetup } from './load';
import { CARDIO_SETUP_SEC, DEFAULT_PACE, liftingSec } from './pace';

/**
 * The workout while it is being done. Two things are kept apart: `suggested` is what the app
 * proposed and never changes, everything called `actual` is what the user did or is about to do.
 */

export interface LiveSet {
  id: string;
  setNumber: number;
  actualWeightKg: number;
  actualReps: number;
  /** Changed by hand before it was done, so that it does not follow the sets before it. */
  touched: boolean;
  formDegraded: boolean;
  notes: string;
  actualRestSec: number;
  /** Null until the set is done. */
  completedAt: string | null;
}

export interface LiveExercise {
  weId: string;
  slotExerciseId: string | null;
  exercise: Exercise;
  substitutedFromId: string | null;
  isPrimaryLift: boolean;
  /** Range to stay in today, with the user's own changes from before the start. */
  repMin: number;
  repMax: number;
  restSec: number;
  suggested: SuggestedWork;
  adaptationReasons: string[];
  supersetGroup: string | null;
  sets: LiveSet[];
  toast: string | null;
  secPerRep?: number;
  pace?: Pace;
}

export interface LiveCardio {
  id: string;
  exercise: Exercise;
  /** How hard it is meant to be. */
  zone: AerobicZone;
  planned: CardioPlan;
  durationMin: number;
  settings: CardioSettings;
  distanceKm: string;
  avgHr: string;
  /** Pulse checks taken on the machine. */
  pulses: number[];
  /** How hard it was, null while the user has not said so. */
  felt: AerobicZone | null;
  notes: string;
  completedAt: string | null;
}

export const isSetDone = (s: LiveSet): boolean => s.completedAt !== null;
export const doneSets = (b: LiveExercise): number => b.sets.filter(isSetDone).length;
export const isExerciseDone = (b: LiveExercise): boolean => b.sets.every(isSetDone);

const newSet = (setNumber: number, weightKg: number, reps: number): LiveSet => ({
  id: uid('set'),
  setNumber,
  actualWeightKg: weightKg,
  actualReps: reps,
  touched: false,
  formDegraded: false,
  notes: '',
  actualRestSec: 0,
  completedAt: null,
});

export function liveExercise(item: PrescribedExercisePlan): LiveExercise {
  return {
    weId: uid('we'),
    slotExerciseId: item.slotExerciseId === 'extra' ? null : item.slotExerciseId,
    exercise: item.exercise,
    substitutedFromId: item.wasSubstitutedFrom?.id ?? null,
    isPrimaryLift: item.isPrimaryLift,
    repMin: item.prescribedRepMin,
    repMax: item.prescribedRepMax,
    restSec: item.prescribedRestSec,
    suggested: item.suggested,
    adaptationReasons: item.adaptationReasons,
    supersetGroup: item.supersetGroup,
    sets: Array.from({ length: item.prescribedSets }, (_, i) => newSet(i + 1, item.prescribedWeightKg, item.goalReps)),
    toast: null,
    secPerRep: item.secPerRep,
    pace: item.pace,
  };
}

function liveCardio(exercise: Exercise, now: CardioPlan, planned: CardioPlan): LiveCardio {
  return {
    id: uid('aero'),
    exercise,
    zone: now.zone,
    planned,
    durationMin: now.durationMin,
    settings: { inclinePct: now.inclinePct, speedKmh: now.speedKmh, level: now.level },
    distanceKm: '',
    avgHr: '',
    pulses: [],
    felt: null,
    notes: '',
    completedAt: null,
  };
}

export function liveCardioFromItem(item: PrescribedExercisePlan): LiveCardio {
  const now: CardioPlan = {
    ...(item.cardio ?? { ...NO_SETTINGS, zone: 'Z2' }),
    durationMin: item.prescribedRepMin || 30,
  };
  return liveCardio(item.exercise, now, item.suggested.cardio ?? now);
}

export function liveFromPlan(plan: GeneratedWorkoutPlan): { exercises: LiveExercise[]; cardio: LiveCardio[] } {
  const isCardio = (item: PrescribedExercisePlan) => item.exercise.category === 'aerobic';
  const finisher = plan.aerobicFinisher;
  return {
    exercises: plan.exercises.filter((i) => !isCardio(i)).map(liveExercise),
    cardio: [
      ...plan.exercises.filter(isCardio).map(liveCardioFromItem),
      ...(finisher ? [liveCardio(finisher.exercise, finisher.cardio, finisher.cardio)] : []),
    ],
  };
}

/** The set finished last, over all exercises. */
export function lastFinishedSet(exercises: LiveExercise[]): { exercise: LiveExercise; set: LiveSet } | null {
  let last: { exercise: LiveExercise; set: LiveSet } | null = null;
  for (const exercise of exercises) {
    for (const set of exercise.sets) {
      if (set.completedAt && (!last || set.completedAt > last.set.completedAt!)) last = { exercise, set };
    }
  }
  return last;
}

/** Works out what comes after a finished set and lets the sets that are still open follow it. */
export function followResult(
  block: LiveExercise,
  setIndex: number,
  setup: LoadSetup,
  bodyweightKg: number,
): { block: LiveExercise; next: LiveRecalibrationResult } {
  const done = block.sets[setIndex];
  const next = recalibrateNextSetLive({
    completedSet: { ...done, prescribedWeightKg: block.suggested.weightKg },
    targetRepMin: block.repMin,
    targetRepMax: block.repMax,
    baseRestSec: block.restSec,
    incrementKg: setup.stepKg,
    exercise: block.exercise,
    setup,
    bodyweightKg,
  });
  // An earlier set that is corrected later on says nothing new about the sets to come
  if (block.sets.some((s, i) => i > setIndex && isSetDone(s))) return { block, next };
  return {
    next,
    block: {
      ...block,
      toast: next.message,
      sets: block.sets.map((s, i) =>
        i > setIndex && !isSetDone(s) && !s.touched
          ? { ...s, actualWeightKg: next.nextWeightKg, actualReps: next.nextReps }
          : s,
      ),
    },
  };
}

export function addSet(block: LiveExercise): LiveExercise {
  const last = block.sets[block.sets.length - 1];
  return {
    ...block,
    sets: [
      ...block.sets,
      newSet(block.sets.length + 1, last?.actualWeightKg ?? block.suggested.weightKg, last?.actualReps ?? block.suggested.goalReps),
    ],
  };
}

export const removeSet = (block: LiveExercise, setIndex: number): LiveExercise =>
  block.sets.length <= 1
    ? block
    : { ...block, sets: block.sets.filter((_, i) => i !== setIndex).map((s, i) => ({ ...s, setNumber: i + 1 })) };

/** Replaces the open part of an exercise. Sets that are done stay with the exercise they were done on. */
export function swapLive(block: LiveExercise, item: PrescribedExercisePlan): LiveExercise[] {
  const done = block.sets.filter(isSetDone);
  const open = Math.max(1, block.sets.length - done.length);
  const fresh: LiveExercise = {
    ...liveExercise({ ...item, prescribedSets: open, supersetGroup: block.supersetGroup }),
    slotExerciseId: block.slotExerciseId,
    isPrimaryLift: block.isPrimaryLift,
    substitutedFromId: block.substitutedFromId ?? block.exercise.id,
    suggested: { ...item.suggested, sets: open },
  };
  if (done.length === 0) return [fresh];
  return [{ ...block, sets: done, suggested: { ...block.suggested, sets: done.length } }, fresh];
}

/** Seconds until the end, worked out the same way as the length on the Today screen. */
export function secondsLeft(exercises: LiveExercise[], cardio: LiveCardio[]): number {
  let sec = 0;
  exercises.forEach((b, i) => {
    const open = b.sets.length - doneSets(b);
    if (open === 0) return;
    const started = open < b.sets.length;
    const pace = b.pace ?? DEFAULT_PACE;
    const reps = Math.round((b.repMin + b.repMax) / 2);
    const rests = started ? open : open - 1;
    const second = b.supersetGroup !== null && exercises[i - 1]?.supersetGroup === b.supersetGroup;
    sec +=
      open * (liftingSec(b.exercise, reps, b.secPerRep) + pace.setOverheadSec) +
      rests * b.restSec * (second ? 0.35 : 1) +
      (started ? 0 : pace.changeoverSec);
  });
  for (const c of cardio) {
    if (c.completedAt === null) sec += CARDIO_SETUP_SEC + c.durationMin * 60;
  }
  return Math.max(0, Math.round(sec));
}

const GOOD_CARDIO_MIN = 10;
/** Only when nothing else is left to cut. */
const SHORTEST_CARDIO_MIN = 5;
const SHORTEST_REST_SEC = 45;

/** Fits what is left into the time: first shorter cardio, then shorter rests, then fewer sets. Main lifts stay. */
export function fitToTime(
  exercises: LiveExercise[],
  cardio: LiveCardio[],
  budgetSec: number,
  note: string,
): { exercises: LiveExercise[]; cardio: LiveCardio[] } {
  const next = exercises.map((b) => ({ ...b, sets: [...b.sets] }));
  const nextCardio = cardio.map((c) => ({ ...c }));
  const over = () => secondsLeft(next, nextCardio) - budgetSec;

  const shortenCardio = (atLeastMin: number) => {
    for (const c of nextCardio) {
      if (c.completedAt === null && over() > 0) {
        const wanted = c.durationMin - Math.ceil(over() / 60);
        c.durationMin = Math.min(c.durationMin, Math.max(atLeastMin, wanted));
      }
    }
  };

  shortenCardio(GOOD_CARDIO_MIN);
  for (const b of next) {
    if (!b.isPrimaryLift && over() > 0) b.restSec = Math.min(b.restSec, Math.max(SHORTEST_REST_SEC, b.restSec - 20));
  }
  // Core work closes every day, so it is trimmed last or it would always be the first to go
  const fromTheEnd = [...next].reverse();
  for (const b of [
    ...fromTheEnd.filter((x) => !isCoreExercise(x.exercise)),
    ...fromTheEnd.filter((x) => isCoreExercise(x.exercise)),
  ]) {
    while (!b.isPrimaryLift && over() > 0) {
      const lastOpen = b.sets.map(isSetDone).lastIndexOf(false);
      if (lastOpen <= 1) break;
      b.sets.splice(lastOpen, 1);
      b.sets = b.sets.map((s, i) => ({ ...s, setNumber: i + 1 }));
      b.toast = note;
    }
  }
  shortenCardio(SHORTEST_CARDIO_MIN);
  return { exercises: next, cardio: nextCardio };
}

/** The average of the pulse checks on the machine, unless the user typed the machine's own average. */
export const cardioPulse = (c: LiveCardio): number | null =>
  Number(c.avgHr) > 0
    ? Math.round(Number(c.avgHr))
    : c.pulses.length > 0
      ? Math.round(c.pulses.reduce((a, b) => a + b, 0) / c.pulses.length)
      : null;

/** Kilometres, from speed and time when the user did not type them. */
export function cardioDistance(c: LiveCardio): number | null {
  if (Number(c.distanceKm) > 0) return Number(c.distanceKm);
  const { speedKmh } = c.settings;
  return speedKmh && c.durationMin > 0 ? Math.round(((speedKmh * c.durationMin) / 60) * 100) / 100 : null;
}
