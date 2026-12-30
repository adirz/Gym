import { beforeEach, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import { PLANS } from '../db/seedPlans';
import type { AerobicLog, Exercise, GeneratedWorkoutPlan, WorkoutExercise, WorkoutSet } from '../types/domain';
import { finalizeAndLearnFromWorkout, generateWorkoutPlan } from './adaptive';
import { judgePulse, suggestCardio } from './cardio';
import { FORECAST_DAYS, forecastFromDb } from './forecast';
import { nextPlanDay } from './harmonizer';
import { fitToTime, followResult, isSetDone, liveFromPlan, secondsLeft, type LiveExercise } from './liveWorkout';
import { resolveLoadSetup } from './load';
import { DEFAULT_PACE, learnPace, liftingSec, plannedMinutes } from './pace';
import { MUSCLE_SET_TARGETS_10D, sumMuscleSets } from './volumeTargets';
import { loadPlanKnowledge } from './planContext';
import { computeReadinessCheckin } from './readiness';
import { buildTrainingLog } from './trainingLog';

const GYM = 'gym_main';
const NOW = '2026-11-14T18:00:00.000Z';
const later = (days: number) => new Date(Date.parse(NOW) + days * 24 * 3600 * 1000).toISOString();

let db: GymDatabase;
beforeEach(async () => {
  db = await GymDatabase.createInMemory();
});

const planOf = (slotIndex = 0, minutes = 75, cardioMin = 15): GeneratedWorkoutPlan =>
  generateWorkoutPlan({
    slot: db.getActiveCycleTemplate().slots[slotIndex],
    readiness: computeReadinessCheckin(
      { hourOfDay: 18, freshness: 3, sleep: 3, soreness: 3, hoursSinceLastWorkout: 48, availableMinutes: minutes },
      db.getReadinessWeights(),
    ),
    recommendedAerobicFinisherMin: cardioMin,
    ...loadPlanKnowledge(db, GYM, NOW),
  });

/** Logs a workout: `change` says what was really lifted, starting from the suggestion. */
function train(
  plan: GeneratedWorkoutPlan,
  options: { id?: string; at?: string; rpe?: number; change?: (exerciseId: string) => { kg?: number; reps?: number } | null; cardio?: AerobicLog[]; note?: string } = {},
) {
  const { id = 'w1', at = NOW, rpe = 8, cardio = [], note = '' } = options;
  const change = options.change ?? (() => ({}));
  const exercises: WorkoutExercise[] = [];
  const sets: WorkoutSet[] = [];
  let clock = Date.parse(at);
  for (const [i, e] of plan.exercises.entries()) {
    const weId = `${id}_${i}`;
    exercises.push({
      id: weId, workoutId: id, exerciseId: e.exercise.id, substitutedFromExerciseId: null, orderIndex: i,
      prescribedSets: e.suggested.sets, prescribedRepMin: e.suggested.repMin, prescribedRepMax: e.suggested.repMax,
      prescribedWeightKg: e.suggested.weightKg, prescribedRestSec: e.prescribedRestSec, adaptationReasons: [], supersetGroup: null,
    });
    const did: { kg?: number; reps?: number } | null = change(e.exercise.id);
    if (!did) continue;
    for (let n = 1; n <= e.prescribedSets; n++) {
      clock += 150_000;
      sets.push({
        id: `${weId}_${n}`, workoutExerciseId: weId, setNumber: n, setType: 'working',
        prescribedWeightKg: e.suggested.weightKg, prescribedReps: e.suggested.goalReps,
        actualWeightKg: did.kg ?? e.suggested.weightKg, actualReps: did.reps ?? e.suggested.goalReps,
        rir: 0, hitFailure: false, formDegraded: false, setDurationSec: 30, actualRestSec: 120, computedE1rm: 0,
        completedAt: new Date(clock).toISOString(), notes: n === 1 ? note : '',
      });
    }
  }
  return finalizeAndLearnFromWorkout(
    db,
    {
      id, gymId: GYM, cycleSlotId: plan.slot.id, checkinId: null, modality: plan.slot.modality, title: plan.slot.label,
      startedAt: at, finishedAt: new Date(clock).toISOString(), durationSec: 4500, status: 'completed', sessionRpe: rpe,
      performanceResidual: null, notes: '', plannedMin: plan.estimatedTotalMin,
    },
    exercises, sets, cardio,
  );
}

const walk = (patch: Partial<AerobicLog> = {}): AerobicLog => ({
  id: 'a1', workoutId: 'w1', exerciseId: 'ex_treadmill_incline', zoneTarget: 'Z2', durationSec: 900, distanceKm: null,
  avgHr: null, maxHr: null, rpe: 5, completedAt: NOW, notes: '', inclinePct: 10, speedKmh: 5, level: null, planned: null,
  ...patch,
});

describe('plan and result are kept apart', () => {
  const setupOf = (blk: LiveExercise) => resolveLoadSetup(blk.exercise, db.getGymEquipmentMap(GYM).get(blk.exercise.id));
  const finish = (blk: LiveExercise, i: number, kg: number, reps: number): LiveExercise => ({
    ...blk,
    sets: blk.sets.map((s, n) => (n === i ? { ...s, actualWeightKg: kg, actualReps: reps, completedAt: NOW } : s)),
  });

  it('lets the next sets follow a heavier set without touching the suggestion', () => {
    const [bench] = liveFromPlan(planOf()).exercises;
    const { suggested } = bench;
    const heavier = suggested.weightKg + 5;
    const { block } = followResult(finish(bench, 0, heavier, suggested.repMax), 0, setupOf(bench), 78);
    expect(block.sets.slice(1).every((s) => s.actualWeightKg === heavier && s.actualReps === suggested.repMax)).toBe(true);
    expect(block.suggested).toEqual(suggested);
  });

  it('leaves a set alone that the user already changed', () => {
    const [bench] = liveFromPlan(planOf()).exercises;
    bench.sets[2] = { ...bench.sets[2], actualWeightKg: 50, touched: true };
    const { block } = followResult(finish(bench, 0, 90, 6), 0, setupOf(bench), 78);
    expect(block.sets.map((s) => s.actualWeightKg)).toEqual([90, 90, 50, 90]);
  });

  it('stores both, and learns that the prediction was too low', () => {
    const plan = planOf();
    const incline = plan.exercises.find((e) => e.exercise.id === 'ex_db_incline_press')!;
    const before = db.getExerciseModelStates().get('ex_db_incline_press')!.currentE1rm;
    const { performanceResidual } = train(plan, {
      rpe: 5,
      change: (id) => (id === 'ex_db_incline_press' ? { kg: incline.suggested.weightKg + 5, reps: 8 } : {}),
    });
    const { exercises, sets } = db.getWorkoutDetails('w1');
    const we = exercises.find((e) => e.exerciseId === 'ex_db_incline_press')!;
    const set = sets.find((s) => s.workoutExerciseId === we.id)!;
    expect(we.prescribedWeightKg).toBe(incline.suggested.weightKg);
    expect(set).toMatchObject({ prescribedWeightKg: incline.suggested.weightKg, actualWeightKg: incline.suggested.weightKg + 5, actualReps: 8 });
    expect(we.predictionError).toBeGreaterThan(0.15);
    expect(performanceResidual).toBeGreaterThan(0);
    expect(db.getExerciseModelStates().get('ex_db_incline_press')!.currentE1rm).toBeGreaterThan(before);
  });

  it('works out the effort by itself: reps left when it was easy, none after a missed set', () => {
    const plan = planOf();
    const bench = plan.exercises[0].suggested;
    train(plan, { rpe: 5, change: (id) => (id === 'ex_bb_bench' ? { reps: bench.repMin - 1 } : {}) });
    const { exercises, sets } = db.getWorkoutDetails('w1');
    const setsOf = (id: string) => sets.filter((s) => s.workoutExerciseId === exercises.find((e) => e.exerciseId === id)!.id);
    expect(setsOf('ex_bb_bench').every((s) => s.hitFailure && s.rir === 0)).toBe(true);
    expect(setsOf('ex_db_incline_press').every((s) => !s.hitFailure && s.rir >= 2)).toBe(true);
  });
});

describe('a first workout with nothing known', () => {
  it('starts light, and lightest on raises to the side', async () => {
    db = await GymDatabase.createInMemory({ baseline: false });
    const kg = new Map(planOf().exercises.map((e) => [e.exercise.id, e.prescribedWeightKg]));
    expect(kg.get('ex_bb_bench')).toBeLessThanOrEqual(45);
    expect(kg.get('ex_db_lat_raise')).toBeLessThanOrEqual(6);
    expect(kg.get('ex_db_incline_press')).toBeGreaterThan(kg.get('ex_db_lat_raise')!);
  });
});

describe('length of a workout', () => {
  it('counts lifting, rests, setting up and cardio, on the Today screen and while training', () => {
    const plan = planOf();
    const { liftSec, restSec, setupSec, cardioSec } = plan.time;
    for (const part of [liftSec, restSec, setupSec, cardioSec]) expect(part).toBeGreaterThan(300);
    expect(plan.estimatedTotalMin).toBe(Math.round((liftSec + restSec + setupSec + cardioSec) / 60));
    const live = liveFromPlan(plan);
    expect(Math.abs(secondsLeft(live.exercises, live.cardio) / 60 - plan.estimatedTotalMin)).toBeLessThanOrEqual(1);
  });

  it('fits the rest of the workout into less time without cutting main lifts', () => {
    const plan = planOf();
    const live = liveFromPlan(plan);
    const fitted = fitToTime(live.exercises, live.cardio, 50 * 60, '');
    expect(fitted.cardio[0].durationMin).toBeLessThan(live.cardio[0].durationMin);
    expect(secondsLeft(fitted.exercises, fitted.cardio)).toBeLessThanOrEqual(50 * 60);
    for (const [i, b] of fitted.exercises.entries()) {
      if (b.isPrimaryLift) expect(b.sets).toHaveLength(live.exercises[i].sets.length);
      expect(b.sets.some(isSetDone)).toBe(false);
    }
  });

  it('learns the pace from the times at which sets were done', () => {
    train(planOf());
    const bench = db.getExerciseById('ex_bb_bench')!;
    const slow = (gapSec: number) => ({
      startedAt: NOW,
      exercises: [{ ...db.getWorkoutDetails('w1').exercises[0], prescribedRestSec: 120 }],
      sets: Array.from({ length: 30 }, (_, i) => ({
        ...db.getWorkoutDetails('w1').sets[0], id: `s${i}`, setNumber: i + 1, actualReps: 5,
        completedAt: new Date(Date.parse(NOW) + i * gapSec * 1000).toISOString(),
      })),
    });
    const exById = new Map<string, Exercise>([[bench.id, bench]]);
    const planned = 120 + liftingSec(bench, 5);
    expect(learnPace([slow(planned + 80)], exById).setOverheadSec).toBeGreaterThan(DEFAULT_PACE.setOverheadSec + 20);
    expect(learnPace([slow(planned - 30)], exById).setOverheadSec).toBeLessThan(DEFAULT_PACE.setOverheadSec);
    expect(learnPace([], exById)).toEqual(DEFAULT_PACE);
  });
});

describe('pulse checks and cardio', () => {
  it('reads the same pulse differently depending on the moment', () => {
    const maxHr = 185;
    expect(judgePulse({ bpm: 135, secondsAfterSet: 20 }, maxHr)).toBe('too_early');
    expect(judgePulse({ bpm: 135, secondsAfterSet: 120 }, maxHr)).toBe('still_high');
    expect(judgePulse({ bpm: 95, secondsAfterSet: 20 }, maxHr)).toBe('recovered');
    expect(judgePulse({ bpm: 135, context: 'cardio' }, maxHr)).toBe('during_cardio');
  });

  it('stores the moment of a pulse check', () => {
    const log = { workoutId: null, bpm: 128, confidence: 1, method: 'manual', context: 'post_set', exerciseId: 'ex_bb_bench', setNumber: 2, secondsAfterSet: 45 } as const;
    db.saveHeartRateLog(log);
    expect(db.listHeartRateLogs(1)[0]).toMatchObject(log);
  });

  it('starts from the settings of the last walk and changes them only when the pulse was off', () => {
    const exercise = db.getExerciseById('ex_treadmill_incline')!;
    const suggest = (avgHr: number | null) =>
      suggestCardio({ exercise, zone: 'Z2', durationMin: 15, last: walk({ avgHr }), maxHr: 185 }).plan;
    expect(suggest(null)).toMatchObject({ inclinePct: 10, speedKmh: 5 });
    expect(suggest(120)).toMatchObject({ inclinePct: 10, speedKmh: 5 });
    expect(suggest(170).inclinePct).toBeLessThan(10);
    expect(suggest(85).inclinePct).toBeGreaterThan(10);
  });
});

describe('the next 10 days', () => {
  it('gives every day a date and real weights, and changes right after a workout', () => {
    const before = forecastFromDb(db, GYM, { nowIso: NOW, availableMinutes: 75 });
    expect(before).toHaveLength(FORECAST_DAYS);
    expect(before[0].slot?.slotOrder).toBe(1);
    // H1 on day 6 has the flat dumbbell press, which is close to the bench press of today
    const pressOf = (days: typeof before) => days.flatMap((d) => d.plan?.exercises ?? []).find((e) => e.exercise.id === 'ex_db_bench')!;
    const today = planOf();
    train(today, { rpe: 5, change: () => ({ reps: 12 }) });
    const after = forecastFromDb(db, GYM, { nowIso: later(0), availableMinutes: 75 });
    expect(after[0].done?.id).toBe('w1');
    expect(after[1].slot?.slotOrder).toBe(2);
    expect(pressOf(after).prescribedWeightKg).toBeGreaterThan(pressOf(before).prescribedWeightKg);
  });

  it.each(PLANS.map((p) => [p.key, p] as const))('keeps the order of plan %s for many rounds, whatever part of the history is known', (_key, plan) => {
    const slots = plan.slots as unknown as Parameters<typeof nextPlanDay>[0];
    const history = plan.slots.flatMap((s, i) => Array.from({ length: 6 }, (_, round) => ({ s, day: round * plan.slots.length + i })))
      .sort((a, b) => a.day - b.day);
    const total = history.length;
    const log = history.filter((h) => h.s.modality !== 'rest').map((h) => ({ cycleSlotId: h.s.id, startedAt: later(h.day), status: 'completed' as const }));
    for (let cut = 0; cut < plan.slots.length; cut++) {
      expect(nextPlanDay(slots, log.slice(cut), later(total))?.id).toBe(plan.slots.find((s) => s.modality !== 'rest')!.id);
    }
  });

  it('brings a skipped day back and does not restart a round because a day was done twice', () => {
    const plan = PLANS.find((p) => p.key === 'ppl6')!;
    const slots = plan.slots as unknown as Parameters<typeof nextPlanDay>[0];
    const after = (...orders: number[]) =>
      nextPlanDay(slots, orders.map((n, i) => ({ cycleSlotId: plan.slots[n - 1].id, startedAt: later(i), status: 'completed' as const })), later(orders.length))?.slotOrder;
    expect(after(1, 2, 4)).toBe(3);
    expect(after(1, 2, 2)).toBe(3);
    expect(after(1, 2, 3, 4, 5, 1)).toBe(2);
  });
});

describe('text for an AI and backups', () => {
  it('shows plan, result, notes, settings and the coming days in a few kilobytes, without keys', () => {
    db.updateUserProfile({ geminiApiKey: 'secret-key-123', birthYear: 1987 });
    train(planOf(), { note: 'Grip slipped', cardio: [walk({ avgHr: 145 })], change: (id) => (id === 'ex_db_lat_raise' ? null : { reps: 9 }) });
    db.saveHeartRateLog({ workoutId: 'w1', bpm: 128, confidence: 1, method: 'manual', context: 'post_set', exerciseId: 'ex_bb_bench', setNumber: 2, secondsAfterSet: 45 });
    const text = buildTrainingLog(db, GYM, { nowIso: NOW });
    for (const part of ['plan: 4 x 4-6 reps', 'x 9, 9, 9, 9', 'Grip slipped', 'pulse 128 45 s after set 2', '10% incline, 5 km/h', 'done: skipped', '# Coming days']) {
      expect(text).toContain(part);
    }
    expect(text).not.toMatch(/secret-key|1987|Z2|Zone 2/);
    expect(text.length).toBeLessThan(10_000);
  });

  it('restores everything from a small backup and leaves keys out', async () => {
    db.updateUserProfile({ geminiApiKey: 'secret-key-123' });
    db.setActivePlan('tpl_ppl6');
    db.updateSlotExercisePrescription(db.getActiveCycleTemplate().slots[0].exercises[0].id, { defaultSets: 5 });
    db.setActivePlan(PLANS[0].id);
    train(planOf(), { note: 'Felt light', cardio: [walk({ planned: { zone: 'Z2', durationMin: 15, inclinePct: 6, speedKmh: 5, level: null } })] });
    const json = db.exportJsonBackup();
    expect(json).not.toContain('secret-key');
    expect(Buffer.from(db.exportSqliteBytes()).includes('secret-key')).toBe(false);
    expect(json.length).toBeLessThan(30_000);

    const copy = await GymDatabase.createInMemory();
    copy.updateUserProfile({ geminiApiKey: 'key-of-this-phone' });
    copy.importJsonBackup(json);
    expect(copy.getUserProfile().geminiApiKey).toBe('key-of-this-phone');
    const comparable = (d: GymDatabase) =>
      Object.fromEntries(
        Object.entries(d.exportTables()).map(([name, rows]) => [
          name,
          rows.map(({ created_at: _c, recorded_at: _r, ...row }) => JSON.stringify(Object.entries(row).sort())).sort(),
        ]),
      );
    expect(comparable(copy)).toEqual(comparable(db));
  });

  it('repairs a workout logged with version 2, where the result had overwritten the plan', async () => {
    const plan = planOf();
    train(plan, { rpe: 5 });
    const tables = db.exportTables();
    const benchId = 'w1_0';
    const planned = Number(tables.workout_exercises.find((r) => r.id === benchId)!.prescribed_weight_kg);
    for (const s of tables.workout_sets) {
      Object.assign(s, { rir: 0, hit_failure: 0 });
      if (s.workout_exercise_id === benchId && Number(s.set_number) > 1) {
        Object.assign(s, { prescribed_weight_kg: planned + 10, actual_weight_kg: planned + 10 });
      }
    }
    const copy = await GymDatabase.createInMemory();
    copy.importJsonBackup(JSON.stringify({ schemaVersion: 2, tables }));
    const sets = copy.getWorkoutDetails('w1').sets.filter((s) => s.workoutExerciseId === benchId);
    expect(sets.every((s) => s.prescribedWeightKg === planned)).toBe(true);
    expect(sets.at(-1)!.actualWeightKg).toBe(planned + 10);
    expect(sets.every((s) => s.rir > 1)).toBe(true);
  });
});

describe('the time the user sets', () => {
  const setsOf = (p: GeneratedWorkoutPlan) => p.exercises.map((e) => e.prescribedSets);
  const total = (p: GeneratedWorkoutPlan) => setsOf(p).reduce((a, b) => a + b, 0);

  it('is what the workout is measured against at the end', () => {
    expect(plannedMinutes(planOf(0, 75))).toBe(75);
    const cardio = db.getActiveCycleTemplate().slots.findIndex((s) => s.modality === 'aerobic_z2');
    const plan = planOf(cardio, 75);
    expect(plannedMinutes(plan)).toBe(plan.estimatedTotalMin);
  });

  it('is used for more sets, but never overrun', () => {
    const { slots } = db.getActiveCycleTemplate();
    slots.forEach((slot, i) => {
      if (slot.modality !== 'strength_heavy' && slot.modality !== 'hypertrophy_high_rep') return;
      const long = planOf(i, 75, 0);
      expect(total(long), slot.label).toBeGreaterThan(slot.exercises.reduce((n, e) => n + e.defaultSets, 0));
      expect(long.estimatedTotalMin, slot.label).toBeLessThanOrEqual(75);
      for (const e of long.exercises) {
        expect(e.suggested.sets, e.exercise.name).toBe(e.prescribedSets);
        const planned = slot.exercises.find((x) => x.id === e.slotExerciseId)!.defaultSets;
        expect(e.prescribedSets - planned, e.exercise.name).toBeLessThanOrEqual(1);
      }
    });
  });

  it('never leads to too much for a muscle over 10 days', () => {
    for (const { id } of PLANS) {
      db.setActivePlan(id);
      const { template, slots } = db.getActiveCycleTemplate();
      const sums = sumMuscleSets(slots.flatMap((_, i) => planOf(i, 110, 0).exercises.map((e) => ({ muscles: e.exercise.muscles, sets: e.prescribedSets }))));
      for (const [muscle, { effective }] of sums) {
        expect((effective * 10) / template.cycleLengthDays, `${id}: ${muscle}`).toBeLessThanOrEqual(MUSCLE_SET_TARGETS_10D[muscle]!.max + 1e-9);
      }
    }
  });

  it('adds nothing on a bad day or to a sore muscle', () => {
    const slot = db.getActiveCycleTemplate().slots[0];
    const plan = (feel: { freshness: number; sleep: number; soreness: number; soreMuscles?: ['triceps'] }) =>
      generateWorkoutPlan({
        slot,
        readiness: computeReadinessCheckin({ hourOfDay: 18, hoursSinceLastWorkout: 48, availableMinutes: 110, ...feel }, db.getReadinessWeights()),
        ...loadPlanKnowledge(db, GYM, NOW),
      });
    const added = (p: GeneratedWorkoutPlan) => p.exercises.filter((e) => e.adaptationReasons.some((r) => r.startsWith('+1 set')));
    expect(added(plan({ freshness: 1, sleep: 1, soreness: 5 }))).toEqual([]);
    const sore = added(plan({ freshness: 4, sleep: 4, soreness: 3, soreMuscles: ['triceps'] }));
    expect(sore.length).toBeGreaterThan(0);
    expect(sore.some((e) => e.exercise.muscles.some((m) => m.role === 'primary' && m.muscleGroup === 'triceps'))).toBe(false);
  });
});
