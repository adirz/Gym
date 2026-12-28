import { beforeAll, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import type { Exercise, StrengthBaseline, UserProfile, Workout } from '../types/domain';
import { toSystemLoad } from './load';
import { computeSetE1rm } from './math';
import { computeProgress, levelFromXp, rankForScore, xpForLevel, type ProgressInput, type ProgressSet } from './progress';
import { levelsFor, scoreAgainstLevels } from './standards';

const NOW = '2026-11-14T12:00:00.000Z';
const daysAgo = (d: number) => new Date(new Date(NOW).getTime() - d * 24 * 3600 * 1000).toISOString();

let exercises: Exercise[];
let baselines: Map<string, StrengthBaseline>;
beforeAll(async () => {
  const db = await GymDatabase.createInMemory();
  exercises = db.listExercises();
  baselines = new Map([...db.getStrengthBaselines()].map(([id, b]) => [id, { ...b, recordedAt: daysAgo(30) }]));
});

const profile = (patch: Partial<UserProfile> = {}): ProgressInput['profile'] => ({
  bodyweightKg: 80,
  bodyweightConfirmed: true,
  birthYear: 1990,
  strengthReference: 'male',
  language: 'en',
  ...patch,
});

type SetSpec = [exerciseId: string, weightKg: number, reps: number];

/** One finished workout per entry; planned sets match the sets done unless given. */
function history(entries: { ago: number; sets: SetSpec[]; planned?: number }[]) {
  const workouts: Workout[] = [];
  const sets: ProgressSet[] = [];
  const plannedSets = new Map<string, number>();
  entries.forEach((e, i) => {
    const id = `w${i}`;
    const startedAt = daysAgo(e.ago);
    workouts.push({
      id, gymId: 'gym_main', cycleSlotId: null, checkinId: null, modality: 'strength_heavy', title: id, startedAt,
      finishedAt: startedAt, durationSec: 3000, status: 'completed', sessionRpe: 8, performanceResidual: 0, notes: '',
    });
    plannedSets.set(id, e.planned ?? e.sets.length);
    e.sets.forEach(([exerciseId, weightKg, reps], n) => {
      const ex = exercises.find((x) => x.id === exerciseId)!;
      sets.push({
        id: `${id}_${n}`, workoutId: id, workoutExerciseId: `${id}_${exerciseId}`, exerciseId, startedAt, setNumber: n + 1,
        setType: 'working', prescribedWeightKg: weightKg, prescribedReps: reps, actualWeightKg: weightKg,
        actualReps: reps, rir: 1, hitFailure: false, formDegraded: false, setDurationSec: 30, actualRestSec: 90,
        computedE1rm: computeSetE1rm(toSystemLoad(ex, weightKg, 80), reps, 1), completedAt: startedAt,
      });
    });
  });
  return { workouts, sets, plannedSets };
}

const run = (entries: Parameters<typeof history>[0] = [], patch: Partial<ProgressInput> = {}) =>
  computeProgress({ ...history(entries), aerobicLogs: [], exercises, baselines, profile: profile(), nowIso: NOW, ...patch });

describe('Iron Score', () => {
  it('waits for bodyweight and birth year', () => {
    for (const p of [profile({ bodyweightConfirmed: false }), profile({ birthYear: null })]) {
      const r = run([], { profile: p });
      expect(r.needsProfile).toBe(true);
      expect(r.ironScore).toBeNull();
    }
    expect(run().ironScore).toBeGreaterThan(0);
  });

  it('asks more of a heavier lifter and less of an older one for the same lifts', () => {
    const base = run().strength;
    expect(run([], { profile: profile({ bodyweightKg: 100 }) }).strength).toBeLessThan(base);
    expect(run([], { profile: profile({ birthYear: 1966 }) }).strength).toBeGreaterThan(base);
  });

  it('scores the published standard of an 80 kg man at exactly its level', () => {
    const levels = levelsFor('bench', { bodyweightKg: 80, age: 30, reference: 'male' });
    expect(levels.map(Math.round)).toEqual([56, 75, 98, 124, 151]);
    const scores = levels.map((kg) => scoreAgainstLevels(kg, levels));
    expect([...scores].sort((a, b) => a - b)).toEqual(scores);
    expect(scoreAgainstLevels(0, levels)).toBe(0);
    expect(scoreAgainstLevels(1000, levels)).toBe(1000);
  });

  it('marks a lift converted from another exercise', () => {
    const fam = new Map(run().families.map((f) => [f.family, f]));
    expect(fam.get('bench')).toMatchObject({ isConverted: false, exerciseId: 'ex_bb_bench' });
    expect(fam.get('squat')).toMatchObject({ isConverted: true, exerciseId: 'ex_lever_squat' });
  });

  it('starts the chart from the log, not from the few lifts of an earlier workout', () => {
    const r = run([{ ago: 40, sets: [['ex_bb_bench', 45, 8]] }, { ago: 2, sets: [['ex_bb_bench', 60, 8]] }]);
    const first = r.timeline[0];
    expect(Object.keys(first.e1rm).length).toBeGreaterThanOrEqual(5);
    expect(Math.abs(r.timeline[r.timeline.length - 1].strength! - first.strength!)).toBeLessThan(30);
  });
});

describe('XP, records and streaks', () => {
  it('pays for sets, finishing the plan and core work', () => {
    const crunch: SetSpec = ['ex_cable_crunch', 30, 12];
    const bench: SetSpec = ['ex_bb_bench', 50, 8];
    const full = run([{ ago: 1, sets: [bench, crunch, crunch, crunch] }]).workoutXp[0];
    expect(full).toMatchObject({ sets: 40, core: 15, completion: 25, records: 0, total: 80 });
    expect(run([{ ago: 1, sets: [bench], planned: 4 }]).workoutXp[0]).toMatchObject({ core: 0, completion: 0 });
  });

  it('counts a record only when it beats the starting log', () => {
    expect(run([{ ago: 1, sets: [['ex_bb_bench', 60, 8]] }]).records).toHaveLength(0);
    const r = run([{ ago: 1, sets: [['ex_bb_bench', 70, 7], ['ex_plank', 0, 75]] }]);
    expect(r.records.map((x) => [x.exerciseId, x.kind])).toEqual([
      ['ex_bb_bench', 'e1rm'],
      ['ex_plank', 'time'],
    ]);
    expect(r.records[1]).toMatchObject({ value: 75, previous: 45 });
  });

  it('does not call the first try of an unlogged exercise a record', () => {
    expect(run([{ ago: 1, sets: [['ex_bb_back_squat', 100, 5]] }]).records).toHaveLength(0);
  });

  it('counts weeks with three workouts and lets the running week finish', () => {
    // 14 Nov 2026 is a Saturday. Mon 9 - Sun 15 is the running week.
    const set: SetSpec[] = [['ex_bb_bench', 50, 8]];
    const lastTwoWeeks = [6, 8, 10, 13, 15, 17].map((ago) => ({ ago, sets: set }));
    expect(run(lastTwoWeeks).weekStreak).toBe(2);
    expect(run([...lastTwoWeeks, ...[1, 2, 3].map((ago) => ({ ago, sets: set }))]).weekStreak).toBe(3);
  });

  it('has growing levels and fixed ranks', () => {
    expect([1, 2, 3, 4].map(xpForLevel)).toEqual([0, 300, 700, 1200]);
    expect([0, 299, 300, 700].map(levelFromXp)).toEqual([1, 1, 2, 3]);
    expect([0, 199, 400, 1000].map(rankForScore)).toEqual(['rookie', 'rookie', 'silver', 'diamond']);
  });
});
