import type { GymDatabase } from '../db/database';
import type { AerobicLog, CycleSlot, DayEdit, GeneratedWorkoutPlan, ReadinessCheckin, Workout, WorkoutExercise, WorkoutSet } from '../types/domain';
import { generateWorkoutPlan } from './adaptive';
import { ZONE_RPE } from './cardio';
import { applyDayEdit } from './dayEdits';
import { calendarDaysBetween, finisherMinutes, getAerobicMinutesInWindow, nextPlanDay } from './harmonizer';
import { EFFORT_AS_PLANNED, inferEffort, learnFromWorkout } from './learning';
import { loadPlanKnowledge, type PlanKnowledge } from './planContext';

export interface ForecastDay {
  dateIso: string;
  /** Null when today's workout was not a day of the plan. */
  slot: CycleSlot | null;
  /** Null on rest days and once today is done. */
  plan: GeneratedWorkoutPlan | null;
  /** The same day before the user's own changes; the same object as `plan` when there are none. */
  planned: GeneratedWorkoutPlan | null;
  /** Changes are for the next time a day of the plan comes up, not for the time after that. */
  isNext: boolean;
  /** Workout finished on this day (only today). */
  done: Workout | null;
}

export const FORECAST_DAYS = 10;

/** A normal day: nobody knows yet how next week's sleep will be. */
const neutralReadiness = (dateIso: string, availableMinutes: number): ReadinessCheckin => ({
  id: 'forecast',
  timestamp: dateIso,
  hourOfDay: 12,
  timeBucket: 'midday',
  freshness: 3,
  sleep: 3,
  soreness: 3,
  soreMuscles: [],
  hoursSinceLastWorkout: 48,
  availableMinutes,
  focusOverride: null,
  computedMultiplier: 1,
  explanation: [],
});

/** The same time of day, `days` calendar days later. */
function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/**
 * The coming days with real sets, reps and weights. Every day is planned by the same engine as
 * today, as if the days before it went exactly to plan, so it is worked out again from the real
 * results after every workout.
 */
export function forecast(params: {
  slots: CycleSlot[];
  knowledge: PlanKnowledge;
  workouts: Workout[];
  aerobicLogs: AerobicLog[];
  availableMinutes: number;
  aerobicTarget10d: number;
  /** What the Today screen shows, with the user's own choices. */
  today?: { slot: CycleSlot; plan: GeneratedWorkoutPlan; planned?: GeneratedWorkoutPlan };
  /** The user's own changes to coming days, by day of the plan. */
  dayEdits?: Map<string, DayEdit>;
  nowIso?: string;
  days?: number;
}): ForecastDay[] {
  const { slots, knowledge, availableMinutes, aerobicTarget10d, today, dayEdits, days = FORECAST_DAYS } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const exById = new Map(knowledge.allExercises.map((e) => [e.id, e]));
  const bodyweightKg = knowledge.bodyweightKg ?? 78;
  const state: PlanKnowledge = {
    ...knowledge,
    exerciseModels: new Map(knowledge.exerciseModels),
    recentHistoryByExercise: new Map(knowledge.recentHistoryByExercise),
  };
  const workouts = params.workouts.filter((w) => w.status === 'completed');
  const cardio = [...params.aerobicLogs];
  const result: ForecastDay[] = [];
  const seen = new Set<string>();

  for (let d = 0; d < days; d++) {
    const dateIso = addDays(nowIso, d);
    if (d === 0) {
      const done = workouts.find((w) => calendarDaysBetween(w.startedAt, nowIso) === 0);
      if (done) {
        result.push({ dateIso, slot: slots.find((s) => s.id === done.cycleSlotId) ?? null, plan: null, planned: null, isNext: false, done });
        continue;
      }
    }
    const chosen = d === 0 ? today : undefined;
    const slot = chosen?.slot ?? nextPlanDay(slots, workouts, dateIso);
    if (!slot || slot.modality === 'rest') {
      result.push({ dateIso, slot, plan: null, planned: null, isNext: false, done: null });
      continue;
    }
    const context = { ...state, slot, readiness: neutralReadiness(dateIso, availableMinutes) };
    const planned =
      chosen?.planned ??
      chosen?.plan ??
      generateWorkoutPlan({
        ...context,
        recommendedAerobicFinisherMin: finisherMinutes(
          slot,
          getAerobicMinutesInWindow(cardio, 10, dateIso),
          aerobicTarget10d,
          availableMinutes,
        ),
      });
    const isNext = !seen.has(slot.id);
    seen.add(slot.id);
    const edit = isNext ? dayEdits?.get(slot.id) : undefined;
    const plan = chosen?.plan ?? (edit ? applyDayEdit(planned, edit, context) : planned);
    result.push({ dateIso, slot, plan, planned, isNext, done: null });

    // Carry on as if this day had gone to plan
    const workoutId = `forecast_${d}`;
    const exercises: WorkoutExercise[] = [];
    const sets: WorkoutSet[] = [];
    const cardioParts = plan.aerobicFinisher
      ? [{ exerciseId: plan.aerobicFinisher.exercise.id, minutes: plan.aerobicFinisher.durationMin }]
      : [];
    plan.exercises.forEach((e, i) => {
      if (e.exercise.category === 'aerobic') {
        cardioParts.push({ exerciseId: e.exercise.id, minutes: e.prescribedRepMin });
        return;
      }
      const id = `${workoutId}_${i}`;
      exercises.push({
        id,
        workoutId,
        exerciseId: e.exercise.id,
        substitutedFromExerciseId: null,
        orderIndex: i,
        prescribedSets: e.prescribedSets,
        prescribedRepMin: e.prescribedRepMin,
        prescribedRepMax: e.prescribedRepMax,
        prescribedWeightKg: e.prescribedWeightKg,
        prescribedRestSec: e.prescribedRestSec,
        adaptationReasons: [],
        supersetGroup: null,
      });
      for (let n = 1; n <= e.prescribedSets; n++) {
        sets.push({
          id: `${id}_${n}`,
          workoutExerciseId: id,
          setNumber: n,
          setType: 'working',
          prescribedWeightKg: e.prescribedWeightKg,
          prescribedReps: e.goalReps,
          actualWeightKg: e.prescribedWeightKg,
          actualReps: e.goalReps,
          rir: 1,
          hitFailure: false,
          formDegraded: false,
          setDurationSec: 30,
          actualRestSec: e.prescribedRestSec,
          computedE1rm: 0,
          bodyweightKg,
          completedAt: dateIso,
        });
      }
    });
    const asPlanned = { modality: slot.modality, sessionRpe: EFFORT_AS_PLANNED, finishedAt: dateIso, exercises, sets };
    const learned = learnFromWorkout(
      state.exerciseModels,
      { ...asPlanned, sets: inferEffort(asPlanned, exById, bodyweightKg) },
      exById,
      bodyweightKg,
    );
    for (const s of learned.states) state.exerciseModels.set(s.exerciseId, s);
    for (const we of exercises) {
      state.recentHistoryByExercise.set(we.exerciseId, learned.sets.filter((s) => s.workoutExerciseId === we.id));
    }
    // Pulse checks belong to the last real workout
    state.slowRecovery = new Set([...(state.slowRecovery ?? [])].filter((id) => !exercises.some((we) => we.exerciseId === id)));
    workouts.push({
      id: workoutId, gymId: '', cycleSlotId: slot.id, checkinId: null, modality: slot.modality, title: slot.label,
      startedAt: dateIso, finishedAt: dateIso, durationSec: 0, status: 'completed', sessionRpe: EFFORT_AS_PLANNED,
      performanceResidual: 0, notes: '',
    });
    cardioParts.forEach((c, i) => {
      cardio.push({
        id: `${workoutId}_c${i}`, workoutId, exerciseId: c.exerciseId, zoneTarget: 'Z2', durationSec: c.minutes * 60,
        distanceKm: null, avgHr: null, maxHr: null, rpe: ZONE_RPE.Z2, completedAt: dateIso, notes: '',
        inclinePct: null, speedKmh: null, level: null, planned: null,
      });
    });
  }
  return result;
}

export const aerobicTarget10d = (weeklyMin: number): number => Math.round((weeklyMin * 10) / 7);

/** The coming days straight from the stored data. */
export function forecastFromDb(
  db: GymDatabase,
  gymId: string,
  options: {
    availableMinutes?: number;
    nowIso?: string;
    knowledge?: PlanKnowledge;
    today?: Parameters<typeof forecast>[0]['today'];
    dayEdits?: Map<string, DayEdit>;
    days?: number;
  } = {},
): ForecastDay[] {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const tenDaysAgo = new Date(Date.parse(nowIso) - 10 * 24 * 3600 * 1000).toISOString();
  return forecast({
    slots: db.getActiveCycleTemplate().slots,
    knowledge: options.knowledge ?? loadPlanKnowledge(db, gymId, nowIso),
    workouts: db.listWorkouts(60),
    aerobicLogs: db.listRecentAerobicLogs(tenDaysAgo),
    availableMinutes: options.availableMinutes ?? db.getLatestReadinessCheckin()?.availableMinutes ?? 60,
    aerobicTarget10d: aerobicTarget10d(db.getUserProfile().aerobicWeeklyTargetMin),
    today: options.today,
    dayEdits: options.dayEdits ?? db.getDayEdits(),
    nowIso,
    days: options.days,
  });
}
