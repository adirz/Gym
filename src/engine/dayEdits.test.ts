import { beforeEach, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import type { CycleSlot, GeneratedWorkoutPlan, PrescribedExercisePlan } from '../types/domain';
import { finalizeAndLearnFromWorkout, generateWorkoutPlan } from './adaptive';
import { applyDayEdit, prescribePicked, toDayEdit } from './dayEdits';
import { addExercise, editExercise, moveExercise, removeExercise, swapExercise } from './editPlan';
import { forecastFromDb } from './forecast';
import { loadPlanKnowledge } from './planContext';
import { computeReadinessCheckin } from './readiness';

const GYM = 'gym_main';
const NOW = '2026-11-14T18:00:00.000Z';
let db: GymDatabase;
beforeEach(async () => {
  db = await GymDatabase.createInMemory();
});

const context = (slot: CycleSlot, minutes = 60) => ({
  slot,
  readiness: computeReadinessCheckin(
    { hourOfDay: 18, freshness: 3, sleep: 3, soreness: 3, hoursSinceLastWorkout: 48, availableMinutes: minutes },
    db.getReadinessWeights(),
  ),
  ...loadPlanKnowledge(db, GYM, NOW),
});
const slotAt = (i: number) => db.getActiveCycleTemplate().slots[i];
const store = (slot: CycleSlot, items: PrescribedExercisePlan[], planned: GeneratedWorkoutPlan) =>
  db.saveDayEdit(slot.id, toDayEdit(items, planned.exercises));
const ids = (plan: GeneratedWorkoutPlan) => plan.exercises.map((e) => e.exercise.id);

describe('changing a day before it comes', () => {
  it('keeps every kind of change', () => {
    const slot = slotAt(0);
    const planned = generateWorkoutPlan(context(slot));
    let items = editExercise(planned.exercises, 0, { prescribedSets: 6, prescribedWeightKg: 62.5 });
    items = swapExercise(items, 1, prescribePicked(db.getExerciseById('ex_db_bench')!, context(slot), items[1], 27.5));
    items = removeExercise(items, 2);
    items = addExercise(items, prescribePicked(db.getExerciseById('ex_plank')!, context(slot)));
    items = moveExercise(items, items.length - 1, -1);
    store(slot, items, planned);
    const again = applyDayEdit(generateWorkoutPlan(context(slot)), db.getDayEdits().get(slot.id)!, context(slot));
    expect(again.exercises).toEqual(items);
    expect(again.estimatedTotalMin).not.toBe(planned.estimatedTotalMin);
  });

  it('leaves everything else up to date, such as the time and what the plan holds', () => {
    const slot = slotAt(0);
    const planned = generateWorkoutPlan(context(slot, 60));
    store(slot, editExercise(planned.exercises, 0, { prescribedWeightKg: 50 }), planned);
    const added = db.addExerciseToSlot(slot.id, 'ex_plank', 3, 30, 45);
    const now = slotAt(0);
    const longer = applyDayEdit(generateWorkoutPlan(context(now, 90)), db.getDayEdits().get(slot.id)!, context(now, 90));
    expect(longer.exercises[0]).toMatchObject({ prescribedWeightKg: 50 });
    expect(longer.exercises.at(-1)!.slotExerciseId).toBe(added);
    const sets = (p: GeneratedWorkoutPlan) => p.exercises.slice(0, planned.exercises.length).reduce((n, e) => n + e.prescribedSets, 0);
    expect(sets(longer)).toBeGreaterThan(sets(planned));
  });

  it('survives an exercise that no longer exists', () => {
    const slot = slotAt(0);
    const planned = generateWorkoutPlan(context(slot));
    const { source: _s, createdAt: _c, id: _i, ...draft } = db.getExerciseById('ex_db_bench')!;
    const mine = db.addExercise({ ...draft, name: 'Mine', source: 'custom' });
    let items = swapExercise(planned.exercises, 0, prescribePicked(mine, context(slot), planned.exercises[0]));
    items = addExercise(items, prescribePicked(mine, context(slot)));
    store(slot, items, planned);
    db.deleteExerciseById(mine.id);
    const again = applyDayEdit(generateWorkoutPlan(context(slot)), db.getDayEdits().get(slot.id)!, context(slot));
    expect(ids(again)).toEqual(ids(planned));
  });

  it('shows in the coming days once, for the next time only', () => {
    db.setActivePlan('tpl_short5');
    const days = forecastFromDb(db, GYM, { nowIso: NOW, days: 14 });
    const slot = days.slice(1).find((d) => d.plan && d.isNext)!.slot!;
    const first = days.findIndex((d) => d.slot?.id === slot.id);
    const second = days.findIndex((d, i) => i > first && d.slot?.id === slot.id);
    expect(second).toBeGreaterThan(first);
    store(slot, removeExercise(days[first].planned!.exercises, 0), days[first].planned!);
    const changed = forecastFromDb(db, GYM, { nowIso: NOW, days: 14 });
    expect(ids(changed[first].plan!)).toEqual(ids(days[first].plan!).slice(1));
    expect(changed[first].plan).not.toBe(changed[first].planned);
    expect(changed[second]).toMatchObject({ isNext: false });
    expect(changed[second].plan).toBe(changed[second].planned);
    expect(ids(changed[second].plan!)).toHaveLength(ids(days[first].plan!).length);
  });

  it('is over when the workout is saved, the plan is reset or the user takes it back', () => {
    const [a, b] = [slotAt(0), slotAt(1)];
    const edit = { exercises: [], removed: [] };
    db.saveDayEdit(a.id, edit);
    db.saveDayEdit(b.id, edit);
    finalizeAndLearnFromWorkout(db, {
      id: 'w1', gymId: GYM, cycleSlotId: a.id, checkinId: null, modality: a.modality, title: a.label, startedAt: NOW, finishedAt: NOW,
      durationSec: 60, status: 'completed', sessionRpe: 8, performanceResidual: null, notes: '',
    }, [], [], []);
    expect([...db.getDayEdits().keys()]).toEqual([b.id]);
    db.saveDayEdit(b.id, null);
    expect(db.getDayEdits().size).toBe(0);
    db.saveDayEdit(b.id, edit);
    db.resetPlanToDefault();
    expect(db.getDayEdits().size).toBe(0);
  });

  it('is part of both kinds of backup', async () => {
    const slot = slotAt(1);
    const planned = generateWorkoutPlan(context(slot));
    store(slot, removeExercise(planned.exercises, 0), planned);
    const fromJson = await GymDatabase.createInMemory();
    fromJson.importJsonBackup(db.exportJsonBackup());
    expect(fromJson.getDayEdits()).toEqual(db.getDayEdits());
    const fromFile = await GymDatabase.createInMemory();
    await fromFile.importSqliteBytes(db.exportSqliteBytes());
    expect(fromFile.getDayEdits()).toEqual(db.getDayEdits());
  });
});
