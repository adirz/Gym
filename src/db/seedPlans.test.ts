import { describe, expect, it } from 'vitest';
import { generateWorkoutPlan } from '../engine/adaptive';
import { resolveLoadSetup, roundToLoadable } from '../engine/load';
import {
  finisherMinutes,
  loadsLegs,
  nextPlanDay,
  rankCycleSlotsForToday,
  recomputeMuscleFatigueAndVolume,
  type CompletedSetSnapshot,
} from '../engine/harmonizer';
import { computeReadinessCheckin } from '../engine/readiness';
import { MUSCLE_SET_TARGETS_10D, sumMuscleSets, volumeStatus } from '../engine/volumeTargets';
import { ALL_MUSCLE_GROUPS, CORE_MUSCLES, type AerobicLog, type CycleSlot, type Workout } from '../types/domain';
import { STARTING_POINT } from './startingPoint';
import { GymDatabase } from './database';
import { SEED_EXERCISES } from './seedExercises';
import { DEFAULT_PLAN_ID, PLANS, type PlanDef } from './seedPlans';

const exById = new Map(SEED_EXERCISES.map((e) => [e.id, e]));
const isLifting = (s: Pick<CycleSlot, 'modality'>) =>
  s.modality === 'strength_heavy' || s.modality === 'hypertrophy_high_rep';
const liftingDays = (p: PlanDef) => p.slots.filter(isLifting);

describe('exercise library', () => {
  it('has unique ids and a clear main muscle for every strength exercise', () => {
    expect(exById.size).toBe(SEED_EXERCISES.length);
    for (const ex of SEED_EXERCISES) {
      const names = ex.muscles.map((m) => m.muscleGroup);
      expect(new Set(names).size, ex.id).toBe(names.length);
      if (ex.category !== 'strength') continue;
      expect(ex.muscles.some((m) => m.role === 'primary'), ex.id).toBe(true);
      for (const m of ex.muscles) {
        expect(ALL_MUSCLE_GROUPS, `${ex.id}: ${m.muscleGroup}`).toContain(m.muscleGroup);
        const weight = { primary: 1, secondary: 0.5, stabilizer: 0.25 }[m.role];
        expect(m.activationWeight, `${ex.id}: ${m.muscleGroup}`).toBe(weight);
      }
    }
  });

  it('knows every exercise named in the plans and in the starting log', () => {
    const used = [
      ...PLANS.flatMap((p) => p.slots.flatMap((s) => s.exercises.map((e) => e.exerciseId))),
      ...Object.keys(STARTING_POINT.log),
      ...Object.keys(STARTING_POINT.estimates),
    ];
    for (const id of used) expect(exById.has(id), id).toBe(true);
  });
});

describe.each(PLANS.map((p) => [p.key, p] as const))('plan %s', (_key, plan) => {
  it('keeps every muscle inside its target range over 10 days', () => {
    const totals = sumMuscleSets(
      liftingDays(plan).flatMap((s) =>
        s.exercises.map((e) => ({ muscles: exById.get(e.exerciseId)!.muscles, sets: e.defaultSets })),
      ),
    );
    const per10Days = 10 / plan.slots.length;
    for (const mg of ALL_MUSCLE_GROUPS) {
      const sets = (totals.get(mg)?.effective ?? 0) * per10Days;
      const target = MUSCLE_SET_TARGETS_10D[mg]!;
      expect(volumeStatus(mg, sets), `${mg}: ${sets.toFixed(1)} sets, target ${target.min}-${target.max}`).toBe('ok');
    }
  });

  it('trains abs or obliques directly on every lifting day', () => {
    for (const s of liftingDays(plan)) {
      const direct = s.exercises.some((e) =>
        exById
          .get(e.exerciseId)!
          .muscles.some((m) => m.role === 'primary' && CORE_MUSCLES.includes(m.muscleGroup)),
      );
      expect(direct, s.label).toBe(true);
    }
  });

  it('names no exercise twice in a day and numbers its days in order', () => {
    for (const s of plan.slots) {
      const ids = s.exercises.map((e) => e.exerciseId);
      expect(new Set(ids).size, s.label).toBe(ids.length);
    }
    expect(plan.slots.map((s) => s.slotOrder)).toEqual(plan.slots.map((_, i) => i + 1));
  });

  it('prescribes loadable weights and fits its stated length untrimmed', async () => {
    const db = await GymDatabase.createInMemory();
    db.setActivePlan(plan.id);
    for (const slot of db.getActiveCycleTemplate().slots.filter(isLifting)) {
      const workout = planFor(db, slot, plan.minutes);
      expect(workout.estimatedTotalMin, slot.label).toBeLessThanOrEqual(plan.minutes);
      expect(workout.exercises.map((e) => e.prescribedSets), slot.label).toEqual(
        slot.exercises.map((e) => e.defaultSets),
      );
      const gym = db.getGymEquipmentMap('gym_main');
      for (const e of workout.exercises) {
        const setup = resolveLoadSetup(e.exercise, gym.get(e.exercise.id));
        expect(roundToLoadable(e.prescribedWeightKg, setup), e.exercise.name).toBeCloseTo(e.prescribedWeightKg, 2);
      }
    }
  });

  it('suggests the training days in turn to someone who trains when the plan does', async () => {
    const db = await GymDatabase.createInMemory();
    db.setActivePlan(plan.id);
    const { slots } = db.getActiveCycleTemplate();
    const rounds = 4;
    const suggested = simulate(db, slots, rounds);
    const inOrder = slots.filter((s) => s.modality !== 'rest').map((s) => s.id);
    expect(suggested).toEqual(Array.from({ length: rounds }, () => inOrder).flat());
  });
});

describe('the 10-day balance', () => {
  const DAY = 24 * 3600 * 1000;
  const on = (day: number) => new Date(Date.parse('2026-12-01T18:00:00.000Z') + day * DAY).toISOString();
  const OLD_ORDER = ['slot_1_s1_push', 'slot_2_s2_pull', 'slot_3_a1_z2', 'slot_4_s3_legs', 'slot_5_rest', 'slot_6_h1_push', 'slot_7_h2_pull', 'slot_8_a2_hiit', 'slot_9_h3_legs', 'slot_10_a3_recovery'];

  it('never works the legs two days in a row, cardio included', async () => {
    const { slots } = (await GymDatabase.createInMemory()).getActiveCycleTemplate();
    slots.forEach((s, i) => {
      const next = slots[(i + 1) % slots.length];
      expect(loadsLegs(s) && loadsLegs(next), `${s.label}, then ${next.label}`).toBe(false);
    });
  });

  it('also keeps that promise to someone who skipped the first cardio day', async () => {
    const { slots } = (await GymDatabase.createInMemory()).getActiveCycleTemplate();
    const log = ['slot_1_s1_push', 'slot_2_s2_pull'].map((id, i) => ({ cycleSlotId: id, startedAt: on(i), status: 'completed' as const }));
    const days: CycleSlot[] = [];
    for (let day = 2; day < 22; day++) {
      const due = nextPlanDay(slots, log, on(day))!;
      days.push(due);
      if (due.modality !== 'rest') log.push({ cycleSlotId: due.id, startedAt: on(day), status: 'completed' });
    }
    expect(days.slice(0, 3).map((s) => s.label)).toEqual(['S3 · Heavy Legs & Core', 'Rest & Mobility', 'A2 · Conditioning Intervals']);
    days.slice(1).forEach((s, i) => expect(loadsLegs(days[i]) && loadsLegs(s), `${days[i].label}, then ${s.label}`).toBe(false));
    // Its turn comes with the next round
    const first = (id: string) => days.findIndex((s) => s.id === id);
    expect(first('slot_3_a1_z2')).toBeGreaterThan(first('slot_1_s1_push'));
  });

  it('gives the new order to data and backups that still have the old one, and keeps the edits', async () => {
    const old = await GymDatabase.createInMemory();
    old.updateSlotMeta('slot_1_s1_push', { aerobicTargetMin: 0 });
    const backup = { schemaVersion: 3, tables: old.exportTables() };
    for (const row of backup.tables.cycle_slots) {
      const at = OLD_ORDER.indexOf(String(row.id));
      if (at >= 0) row.slot_order = at + 1;
    }
    const db = await GymDatabase.createInMemory();
    db.importJsonBackup(JSON.stringify(backup));
    const { slots } = db.getActiveCycleTemplate();
    expect(slots.map((s) => s.id)).toEqual(PLANS[0].slots.map((s) => s.id));
    expect(slots[0].aerobicTargetMin).toBe(0);
  });

  it('adds no cardio to a day whose cardio was set to 0', async () => {
    const db = await GymDatabase.createInMemory();
    const push = () => db.getActiveCycleTemplate().slots[0];
    expect(finisherMinutes(push(), 0, 171, 75)).toBe(15);
    db.updateSlotMeta(push().id, { aerobicTargetMin: 0 });
    expect(finisherMinutes(push(), 0, 171, 75)).toBe(0);
  });
});

describe('plans as a set', () => {
  it('has unique plan and day ids, with the original plan first', () => {
    const ids = PLANS.map((p) => p.id);
    const slotIds = PLANS.flatMap((p) => p.slots.map((s) => s.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(slotIds).size).toBe(slotIds.length);
    expect(ids[0]).toBe(DEFAULT_PLAN_ID);
  });

  it('starts bench press from the logged weight', async () => {
    const db = await GymDatabase.createInMemory();
    const slot = db.getActiveCycleTemplate().slots.find((s) => s.id === 'slot_1_s1_push')!;
    const bench = planFor(db, slot, 60).exercises.find((e) => e.exercise.id === 'ex_bb_bench')!;
    expect(bench.prescribedWeightKg).toBeGreaterThanOrEqual(60);
    expect(bench.prescribedWeightKg).toBeLessThanOrEqual(67.5);
  });
});

describe('choosing a plan', () => {
  it('has one plan in use and keeps edits made to the others', async () => {
    const db = await GymDatabase.createInMemory();
    expect(db.listPlans().map((p) => p.template.id)).toEqual(PLANS.map((p) => p.id));
    expect(db.getActiveCycleTemplate().template.id).toBe(DEFAULT_PLAN_ID);

    const edited = db.getActiveCycleTemplate().slots[0].exercises[0];
    db.updateSlotExercisePrescription(edited.id, { defaultSets: 7 });
    db.setActivePlan('tpl_ppl6');
    expect(db.listPlans().filter((p) => p.template.isActive).map((p) => p.template.id)).toEqual(['tpl_ppl6']);
    db.resetPlanToDefault();
    db.setActivePlan('no_such_plan');
    expect(db.getActiveCycleTemplate().template).toMatchObject({ id: 'tpl_ppl6', cycleLengthDays: 7 });

    db.setActivePlan(DEFAULT_PLAN_ID);
    expect(db.getActiveCycleTemplate().slots[0].exercises[0].defaultSets).toBe(7);
    db.resetPlanToDefault();
    expect(db.getActiveCycleTemplate().slots[0].exercises[0].defaultSets).toBe(PLANS[0].slots[0].exercises[0].defaultSets);
  });

  it('adds the new plans and their exercises to data from the previous version', async () => {
    const old = await GymDatabase.createInMemory();
    const backup = { schemaVersion: 2, tables: old.exportTables() };
    const t = backup.tables;
    t.cycle_templates = t.cycle_templates.filter((r) => r.id === DEFAULT_PLAN_ID);
    t.cycle_slots = t.cycle_slots.filter((r) => r.template_id === DEFAULT_PLAN_ID);
    const slots = new Set(t.cycle_slots.map((r) => r.id));
    t.cycle_slot_exercises = t.cycle_slot_exercises.filter((r) => slots.has(r.slot_id));
    t.cycle_slot_exercises[0].default_sets = 6;
    t.exercises = t.exercises.filter((r) => r.id !== 'ex_db_calf_raise');
    t.exercise_muscles = t.exercise_muscles.filter((r) => r.exercise_id !== 'ex_db_calf_raise');
    t.gym_equipment = t.gym_equipment.filter((r) => r.exercise_id !== 'ex_db_calf_raise');

    const db = await GymDatabase.createInMemory();
    db.importJsonBackup(JSON.stringify(backup));
    expect(db.listPlans()).toHaveLength(PLANS.length);
    const active = db.getActiveCycleTemplate();
    expect(active.template.id).toBe(DEFAULT_PLAN_ID);
    expect(active.slots.flatMap((s) => s.exercises).some((e) => e.defaultSets === 6)).toBe(true);
    expect(db.getExerciseById('ex_db_calf_raise')?.muscles.length).toBeGreaterThan(0);
    const gym = db.getGymEquipmentMap('gym_main');
    expect(gym.get('ex_db_calf_raise')?.customIncrementKg).toBe(gym.get('ex_db_bench')?.customIncrementKg);
  });
});

/** Always takes the top suggestion, on the days the plan has training, with the fatigue and cardio that follow. */
function simulate(db: GymDatabase, slots: CycleSlot[], rounds: number): string[] {
  const DAY = 24 * 3600 * 1000;
  const start = Date.parse('2026-12-01T18:00:00.000Z');
  const exercises = db.listExercises();
  const suggested: string[] = [];
  const workouts: Workout[] = [];
  const cardio: AerobicLog[] = [];
  const sets: CompletedSetSnapshot[] = [];
  for (let day = 0; day < slots.length * rounds; day++) {
    if (slots[day % slots.length].modality === 'rest') continue;
    const now = new Date(start + day * DAY).toISOString();
    const fatigue = new Map(recomputeMuscleFatigueAndVolume(exercises, sets, now).map((m) => [m.muscleGroup, m]));
    const [top] = rankCycleSlotsForToday(slots, workouts, cardio, fatigue, readinessFor(db, 60), 171, now);
    suggested.push(top.slot.id);
    workouts.unshift({
      id: `w${day}`, gymId: 'gym_main', cycleSlotId: top.slot.id, checkinId: null, modality: top.slot.modality,
      title: top.slot.label, startedAt: now, finishedAt: now, durationSec: 3000, status: 'completed',
      sessionRpe: 8, performanceResidual: 0, notes: '',
    });
    const minutes = isLifting(top.slot) ? top.recommendedAerobicFinisherMin : top.slot.aerobicTargetMin;
    if (minutes > 0) {
      cardio.push({
        id: `a${day}`, workoutId: `w${day}`, exerciseId: 'ex_treadmill_incline', zoneTarget: 'Z2',
        durationSec: minutes * 60, distanceKm: null, avgHr: null, maxHr: null, rpe: 5, completedAt: now,
        notes: '', inclinePct: null, speedKmh: null, level: null, planned: null,
      });
    }
    if (!isLifting(top.slot)) continue;
    for (const e of top.slot.exercises) {
      for (let i = 0; i < e.defaultSets; i++) {
        sets.push({ exerciseId: e.exerciseId, completedAt: now, rir: 1.5, hitFailure: false, setType: 'working' });
      }
    }
  }
  return suggested;
}

function readinessFor(db: GymDatabase, availableMinutes: number) {
  return computeReadinessCheckin(
    { hourOfDay: 18, freshness: 4, sleep: 4, soreness: 2, hoursSinceLastWorkout: 48, availableMinutes },
    db.getReadinessWeights(),
  );
}

function planFor(db: GymDatabase, slot: CycleSlot, minutes: number) {
  return generateWorkoutPlan({
    slot,
    readiness: readinessFor(db, minutes),
    allExercises: db.listExercises(),
    gymEquipmentMap: db.getGymEquipmentMap('gym_main'),
    exerciseModels: db.getExerciseModelStates(),
    recentHistoryByExercise: db.getLatestSetsByExercise(),
    baselines: db.getStrengthBaselines(),
    bodyweightKg: 78,
  });
}
