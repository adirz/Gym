import type {
  Exercise,
  GeneratedWorkoutPlan,
  Pace,
  PrescribedExercisePlan,
  Side,
  TimeParts,
  WorkoutExercise,
  WorkoutSet,
} from '../types/domain';
import { isCoreExercise, isPerSideExercise } from './load';
import { clamp } from './math';

/** Typical for a busy gym; replaced step by step by what the user's own workouts show. */
export const DEFAULT_PACE: Pace = { setOverheadSec: 20, changeoverSec: 150, workouts: 0 };

/** Turning around or changing hands between the left and the right side of a set. */
export const SWITCH_SIDES_SEC = 15;

/** Walking over and setting up a machine; no plates and no warm-up sets. */
export const CARDIO_SETUP_SEC = 120;

/** How many default samples one's own data has to outweigh. */
const PRIOR_SETS = 12;
const PRIOR_CHANGES = 4;
/** Older workouts say little about today's pace. */
const RECENT_WORKOUTS = 8;

type TimedExercise = Pick<Exercise, 'trackingMode' | 'isUnilateral' | 'loadMode' | 'movementPattern'>;

/** Twists and other fast core reps take far less than a slow 3.2 s lifting rep. */
export const defaultSecPerRep = (ex: Pick<Exercise, 'movementPattern'>, repMax: number): number =>
  repMax >= 20 && isCoreExercise(ex) ? 1.5 : 3.2;

/** Time under the weight for one set: every rep, on both sides unless it is about one of them. */
export function liftingSec(ex: TimedExercise, reps: number, secPerRep = defaultSecPerRep(ex, reps), side: Side | null = null): number {
  const oneSide = ex.trackingMode === 'seconds' ? reps : reps * secPerRep;
  return Math.round(oneSide * (isPerSideExercise(ex) && !side ? 2 : 1));
}

type Timed = Pick<
  PrescribedExercisePlan,
  'exercise' | 'prescribedSets' | 'prescribedRepMin' | 'prescribedRepMax' | 'prescribedRestSec' | 'secPerRep' | 'pace'
>;

/** Resting on two exercises at once saves most of the second one's rest. */
export const supersetSavingSec = (second: Pick<Timed, 'prescribedRestSec' | 'prescribedSets'>): number =>
  Math.round(second.prescribedRestSec * Math.max(0, second.prescribedSets - 1) * 0.65);

export function exerciseTime(item: Timed, secondOfSuperset = false): TimeParts {
  if (item.exercise.category === 'aerobic') {
    return { liftSec: 0, restSec: 0, setupSec: CARDIO_SETUP_SEC, cardioSec: item.prescribedRepMin * 60 };
  }
  const { setOverheadSec, changeoverSec } = item.pace ?? DEFAULT_PACE;
  const sets = item.prescribedSets;
  const reps = Math.round((item.prescribedRepMin + item.prescribedRepMax) / 2);
  return {
    liftSec: sets * liftingSec(item.exercise, reps, item.secPerRep),
    restSec:
      Math.max(0, sets - 1) * item.prescribedRestSec -
      (secondOfSuperset ? supersetSavingSec(item) : 0) +
      (isPerSideExercise(item.exercise) ? sets * SWITCH_SIDES_SEC : 0),
    setupSec: sets * setOverheadSec + changeoverSec,
    cardioSec: 0,
  };
}

export const totalSec = (t: TimeParts): number => t.liftSec + t.restSec + t.setupSec + t.cardioSec;

export const estimateExerciseSec = (item: Timed, secondOfSuperset = false): number =>
  Math.round(totalSec(exerciseTime(item, secondOfSuperset)));

/** Where the time of a whole workout goes. */
export function workoutTime(
  exercises: (Timed & Pick<PrescribedExercisePlan, 'supersetGroup'>)[],
  finisher: GeneratedWorkoutPlan['aerobicFinisher'],
): TimeParts {
  const sum: TimeParts = { liftSec: 0, restSec: 0, setupSec: 0, cardioSec: 0 };
  exercises.forEach((item, i) => {
    const second = item.supersetGroup !== null && exercises[i - 1]?.supersetGroup === item.supersetGroup;
    const t = exerciseTime(item, second);
    sum.liftSec += t.liftSec;
    sum.restSec += t.restSec;
    sum.setupSec += t.setupSec;
    sum.cardioSec += t.cardioSec;
  });
  if (finisher) {
    sum.setupSec += CARDIO_SETUP_SEC;
    sum.cardioSec += finisher.durationMin * 60;
  }
  return sum;
}

/** The length the user counts on: the time they set. A cardio day has a length of its own. */
export function plannedMinutes(plan: GeneratedWorkoutPlan): number | null {
  if (plan.estimatedTotalMin <= 0) return null;
  const lifting = plan.exercises.some((e) => e.exercise.category !== 'aerobic');
  return lifting ? plan.readiness.availableMinutes : plan.estimatedTotalMin;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const shrink = (samples: number[], prior: number, priorCount: number): number =>
  samples.length === 0
    ? prior
    : Math.round((median(samples) * samples.length + prior * priorCount) / (samples.length + priorCount));

export interface PacedWorkout {
  startedAt: string;
  exercises: WorkoutExercise[];
  sets: WorkoutSet[];
}

/** Learns the user's pace from the times at which sets were finished, newest workouts first. */
export function learnPace(workouts: PacedWorkout[], exById: Map<string, Exercise>): Pace {
  const extraPerSet: number[] = [];
  const changes: number[] = [];
  let used = 0;

  for (const w of [...workouts].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, RECENT_WORKOUTS)) {
    const weById = new Map(w.exercises.map((we) => [we.id, we]));
    const done = w.sets
      .filter((s) => s.completedAt && weById.has(s.workoutExerciseId))
      .sort((a, b) => a.completedAt!.localeCompare(b.completedAt!));
    const before = extraPerSet.length + changes.length;
    for (let i = 1; i < done.length; i++) {
      const we = weById.get(done[i].workoutExerciseId)!;
      const ex = exById.get(we.exerciseId);
      // Supersets mix two rests, so they say nothing about either
      if (!ex || we.supersetGroup) continue;
      const { side = null, setNumber } = done[i];
      const sameExercise = done[i - 1].workoutExerciseId === we.id;
      if (isPerSideExercise(ex)) {
        // Without a side it is not known whether one or both were done; between two sides there is no rest
        if (!side || (sameExercise && done[i - 1].setNumber === setNumber)) continue;
      }
      const gap = (Date.parse(done[i].completedAt!) - Date.parse(done[i - 1].completedAt!)) / 1000;
      const besidesLifting = gap - liftingSec(ex, done[i].actualReps, undefined, side);
      // Sets ticked off together afterwards, or a long break, are not a pace
      if (gap < 20 || gap > 900) continue;
      if (sameExercise) {
        extraPerSet.push(clamp(besidesLifting - we.prescribedRestSec, -60, 180));
      } else {
        changes.push(clamp(besidesLifting - DEFAULT_PACE.setOverheadSec, 0, 480));
      }
    }
    if (extraPerSet.length + changes.length > before) used++;
  }

  return {
    // Someone who skips rests is faster than planned, but a set never takes less than its lifting
    setOverheadSec: clamp(shrink(extraPerSet, DEFAULT_PACE.setOverheadSec, PRIOR_SETS), -45, 120),
    changeoverSec: clamp(shrink(changes, DEFAULT_PACE.changeoverSec, PRIOR_CHANGES), 30, 420),
    workouts: used,
  };
}
