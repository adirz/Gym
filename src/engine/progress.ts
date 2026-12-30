import type { GymDatabase } from '../db/database';
import {
  ALL_MUSCLE_GROUPS,
  CORE_MUSCLES,
  normalizeMuscleGroup,
  type AerobicLog,
  type AerobicZone,
  type Exercise,
  type MuscleGroup,
  type StrengthBaseline,
  type UserProfile,
  type Workout,
  type WorkoutSet,
} from '../types/domain';
import { actualZone, estimateMaxHr } from './cardio';
import { e1rmOfSets, setShare, toSystemLoad, usesStrengthModel } from './load';
import { clamp, computeSetE1rm, sessionE1rmFromSets } from './math';
import {
  FAMILY_LIFTS,
  STRENGTH_FAMILIES,
  kgForScore,
  levelsFor,
  scoreAgainstLevels,
  type LifterContext,
  type StrengthFamily,
} from './standards';
import { MUSCLE_SET_TARGETS_10D } from './volumeTargets';

/**
 * The score is recomputed from logged workouts every time and never stored, so editing, importing
 * or deleting history can not leave it out of step.
 */
export type ProgressSet = WorkoutSet & { workoutId: string; exerciseId: string; startedAt: string };

export interface ProgressInput {
  workouts: Workout[];
  sets: ProgressSet[];
  aerobicLogs: AerobicLog[];
  /** Planned strength sets per workout id. */
  plannedSets: Map<string, number>;
  exercises: Exercise[];
  baselines: Map<string, StrengthBaseline>;
  profile: Pick<
    UserProfile,
    'bodyweightKg' | 'bodyweightConfirmed' | 'birthYear' | 'strengthReference' | 'language'
  >;
  nowIso?: string;
}

export type RankId = 'rookie' | 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond';
export const RANKS: { id: RankId; min: number }[] = [
  { id: 'rookie', min: 0 },
  { id: 'bronze', min: 200 },
  { id: 'silver', min: 400 },
  { id: 'gold', min: 600 },
  { id: 'platinum', min: 800 },
  { id: 'diamond', min: 900 },
];

export interface FamilyScore {
  family: StrengthFamily;
  score: number;
  /** e1RM in terms of the family's main lift; null when nothing was logged. */
  e1rmKg: number | null;
  /** The exercise the number came from. */
  exerciseId: string | null;
  isConverted: boolean;
  /** Beginner, novice, intermediate, advanced, elite in kg for this bodyweight and age. */
  levels: number[];
  /** Weight for the next full 100 points. */
  nextTargetKg: number | null;
  nextTargetScore: number | null;
}

export interface PersonalRecord {
  exerciseId: string;
  workoutId: string;
  date: string;
  kind: 'e1rm' | 'reps' | 'time';
  weightKg: number;
  reps: number;
  /** e1RM in kg, reps or seconds, depending on kind. */
  value: number;
  previous: number;
}

export interface WorkoutXp {
  workoutId: string;
  date: string;
  total: number;
  sets: number;
  core: number;
  cardio: number;
  records: number;
  completion: number;
  prs: PersonalRecord[];
}

export type AchievementId =
  | 'first_workout'
  | 'workouts_10'
  | 'workouts_50'
  | 'workouts_100'
  | 'streak_4'
  | 'streak_12'
  | 'core_100'
  | 'balanced_cycle'
  | 'bench_bw'
  | 'bench_125'
  | 'squat_150'
  | 'pullup_125'
  | 'plank_120'
  | 'records_10'
  | 'volume_100t'
  | 'cardio_600';

export interface Achievement {
  id: AchievementId;
  current: number;
  target: number;
  unlocked: boolean;
}

export interface TimelinePoint {
  date: string;
  strength: number | null;
  e1rm: Partial<Record<StrengthFamily, number>>;
}

export interface Progress {
  /** Null until bodyweight and birth year are entered: without them the comparison is meaningless. */
  ironScore: number | null;
  needsProfile: boolean;
  age: number | null;
  strength: number;
  balance: number;
  consistency: number;
  rank: RankId;
  nextRank: { id: RankId; pointsToGo: number } | null;
  families: FamilyScore[];
  muscleSets10d: Map<MuscleGroup, number>;
  sessions28d: number;
  xpTotal: number;
  level: number;
  xpIntoLevel: number;
  xpForNextLevel: number;
  weekStreak: number;
  sessionsThisWeek: number;
  workoutXp: WorkoutXp[];
  records: PersonalRecord[];
  achievements: Achievement[];
  timeline: TimelinePoint[];
}

export const SCORE_WEIGHTS = { strength: 0.6, balance: 0.2, consistency: 0.2 };
export const SESSIONS_FOR_FULL_CONSISTENCY = 16; // in 28 days, i.e. 4 a week
export const SESSIONS_PER_STREAK_WEEK = 3;

const DAY_MS = 24 * 3600 * 1000;
/** A lift older than this no longer proves current strength. */
const STRENGTH_WINDOW_DAYS = 90;
/** Reps left are an estimate. A record counts at most this many, so that it has to be lifted. */
const PROVEN_RIR = 1;

const ZONE_XP_PER_MIN: Record<AerobicZone, number> = { Z1: 1, Z2: 2, Z3: 2.5, Z4: 3.5, Z5: 4 };

export function ageFromBirthYear(birthYear: number | null, nowIso = new Date().toISOString()): number | null {
  return birthYear === null ? null : clamp(new Date(nowIso).getFullYear() - birthYear, 10, 100);
}

/** Total XP needed to reach a level: 0, 300, 700, 1200, 1800, ... */
export function xpForLevel(level: number): number {
  return 300 * (level - 1) + 50 * (level - 1) * (level - 2);
}

export function levelFromXp(xp: number): number {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level++;
  return level;
}

export function rankForScore(score: number): RankId {
  return [...RANKS].reverse().find((r) => score >= r.min)?.id ?? 'rookie';
}

/** Local calendar week as a running number, so consecutive weeks differ by exactly 1. */
function weekIndex(iso: string, weekStartsOn: 0 | 1): number {
  const d = new Date(iso);
  const dayNumber = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
  // Day 0 (1 Jan 1970) was a Thursday
  return Math.floor((dayNumber + 4 - weekStartsOn) / 7);
}

interface E1rmEntry {
  ms: number;
  e1rm: number;
}

function bestCurrentE1rm(entries: E1rmEntry[] | undefined, atMs: number): number {
  if (!entries) return 0;
  const past = entries.filter((e) => e.ms <= atMs);
  if (past.length === 0) return 0;
  const recent = past.filter((e) => atMs - e.ms <= STRENGTH_WINDOW_DAYS * DAY_MS);
  return recent.length > 0 ? Math.max(...recent.map((e) => e.e1rm)) : past[past.length - 1].e1rm;
}

function scoreFamily(
  family: StrengthFamily,
  e1rmOf: (exerciseId: string) => number,
  lifter: LifterContext,
): FamilyScore {
  const { direct, proxies } = FAMILY_LIFTS[family];
  const levels = levelsFor(family, lifter);
  let best = { kg: e1rmOf(direct), exerciseId: direct, isConverted: false };
  for (const [exerciseId, ratio] of Object.entries(proxies)) {
    // Once the main lift is logged, a converted lift only counts if it is clearly better
    const kg = e1rmOf(exerciseId) * ratio * (e1rmOf(direct) > 0 ? 0.9 : 1);
    if (kg > best.kg) best = { kg, exerciseId, isConverted: true };
  }
  if (best.kg <= 0) {
    return {
      family, score: 0, e1rmKg: null, exerciseId: null, isConverted: false, levels,
      nextTargetKg: null, nextTargetScore: null,
    };
  }
  const score = Math.round(scoreAgainstLevels(best.kg, levels));
  const nextTargetScore = score >= 1000 ? null : Math.max(200, Math.floor(score / 100) * 100 + 100);
  return {
    family,
    score,
    e1rmKg: Number(best.kg.toFixed(1)),
    exerciseId: best.exerciseId,
    isConverted: best.isConverted,
    levels,
    nextTargetScore,
    nextTargetKg: nextTargetScore === null ? null : Number(kgForScore(nextTargetScore, levels).toFixed(1)),
  };
}

const averageScore = (families: FamilyScore[]) => {
  const measured = families.filter((f) => f.e1rmKg !== null);
  return measured.length ? Math.round(measured.reduce((a, f) => a + f.score, 0) / measured.length) : 0;
};

function balanceScore(sets10d: Map<MuscleGroup, number>): number {
  const parts = ALL_MUSCLE_GROUPS.map((mg) => {
    const target = MUSCLE_SET_TARGETS_10D[mg];
    const done = sets10d.get(mg) ?? 0;
    if (!target || done <= 0) return 0;
    return done > target.max ? Math.max(0.7, target.max / done) : Math.min(1, done / target.min);
  });
  return Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 1000);
}

export function computeProgress(input: ProgressInput): Progress {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const { profile } = input;
  const exById = new Map(input.exercises.map((e) => [e.id, e]));
  const age = ageFromBirthYear(profile.birthYear, nowIso);
  const maxHr = estimateMaxHr(profile.birthYear, nowIso);
  const needsProfile = !profile.bodyweightConfirmed || age === null;
  const lifter: LifterContext = {
    bodyweightKg: profile.bodyweightKg,
    age,
    reference: profile.strengthReference,
  };

  const workouts = input.workouts
    .filter((w) => w.status === 'completed')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const setsByWorkout = new Map<string, ProgressSet[]>();
  for (const s of input.sets) {
    if (s.setType === 'warmup' || s.actualReps <= 0) continue;
    const list = setsByWorkout.get(s.workoutId);
    if (list) list.push(s);
    else setsByWorkout.set(s.workoutId, [s]);
  }
  const aerobicsByWorkout = new Map<string, AerobicLog[]>();
  for (const a of input.aerobicLogs) {
    aerobicsByWorkout.set(a.workoutId, [...(aerobicsByWorkout.get(a.workoutId) ?? []), a]);
  }

  // Starting point: the user's own log. Estimates are guesses and never count as achievements.
  const e1rmHistory = new Map<string, E1rmEntry[]>();
  const bestE1rm = new Map<string, number>();
  const bestReps = new Map<string, { weightKg: number; reps: number }[]>();
  let baselineMs = Infinity;
  // The log is where strength starts. Workouts saved before the log was added would otherwise show
  // up as a jump from the few lifts they contain to the full picture.
  const firstWorkoutMs = workouts.length > 0 ? new Date(workouts[0].startedAt).getTime() : Infinity;
  for (const b of input.baselines.values()) {
    const ex = exById.get(b.exerciseId);
    if (!ex || b.source !== 'log') continue;
    const ms = Math.min(new Date(b.recordedAt).getTime(), firstWorkoutMs);
    baselineMs = Math.min(baselineMs, ms);
    const e1rm = e1rmOfSets(ex, b.sets, profile.bodyweightKg);
    if (e1rm > 0) {
      e1rmHistory.set(ex.id, [{ ms, e1rm }]);
      bestE1rm.set(
        ex.id,
        Math.max(
          ...b.sets.map((s) => computeSetE1rm(toSystemLoad(ex, s.weightKg, profile.bodyweightKg), s.reps, Math.min(s.rir, PROVEN_RIR))),
        ),
      );
    } else {
      bestReps.set(ex.id, b.sets.map((s) => ({ weightKg: s.weightKg, reps: s.reps })));
    }
  }

  // Replay every workout in order: XP, records, e1RM history
  const workoutXp: WorkoutXp[] = [];
  const records: PersonalRecord[] = [];
  let coreSets = 0;
  let tonnageKg = 0;
  let cardioMin = 0;
  let longestPlankSec = 0;
  for (const b of input.baselines.values()) {
    if (b.exerciseId === 'ex_plank' && b.source === 'log') {
      longestPlankSec = Math.max(0, ...b.sets.map((s) => s.reps));
    }
  }

  for (const w of workouts) {
    const wSets = setsByWorkout.get(w.id) ?? [];
    const prs: PersonalRecord[] = [];
    let setXp = 0;
    let workoutCoreSets = 0;
    const byExercise = new Map<string, ProgressSet[]>();
    for (const s of wSets) {
      const effort = s.rir <= 2 ? 1 : s.rir <= 3 ? 0.8 : 0.6;
      setXp += 10 * effort * (s.formDegraded ? 0.7 : 1) * setShare(s);
      const ex = exById.get(s.exerciseId);
      if (!ex) continue;
      if (ex.muscles.some((m) => m.role === 'primary' && CORE_MUSCLES.includes(normalizeMuscleGroup(m.muscleGroup)))) {
        workoutCoreSets += setShare(s);
      }
      if (ex.trackingMode === 'reps') {
        const hands = ex.loadMode === 'dumbbell_pair' ? 2 : 1;
        tonnageKg += toSystemLoad(ex, s.actualWeightKg, s.bodyweightKg || profile.bodyweightKg) * hands * s.actualReps;
      }
      if (ex.id === 'ex_plank') longestPlankSec = Math.max(longestPlankSec, s.actualReps);
      byExercise.set(ex.id, [...(byExercise.get(ex.id) ?? []), s]);
    }

    for (const [exerciseId, exSets] of byExercise) {
      const ex = exById.get(exerciseId)!;
      if (usesStrengthModel(ex)) {
        const clean = exSets.filter((s) => s.computedE1rm > 0);
        if (clean.length === 0) continue;
        const session = sessionE1rmFromSets(clean.map((s) => (s.formDegraded ? s.computedE1rm * 0.94 : s.computedE1rm)));
        e1rmHistory.set(exerciseId, [
          ...(e1rmHistory.get(exerciseId) ?? []),
          { ms: new Date(w.startedAt).getTime(), e1rm: session },
        ]);
        const top = clean
          .filter((s) => !s.formDegraded)
          .map((s) => ({
            ...s,
            proven: computeSetE1rm(
              toSystemLoad(ex, s.actualWeightKg, s.bodyweightKg || profile.bodyweightKg),
              s.actualReps,
              Math.min(s.rir, PROVEN_RIR),
            ),
          }))
          .sort((a, b) => b.proven - a.proven)[0];
        const prev = bestE1rm.get(exerciseId);
        if (top && prev !== undefined && top.proven > prev * 1.005) {
          prs.push({
            exerciseId, workoutId: w.id, date: w.startedAt, kind: 'e1rm',
            weightKg: top.actualWeightKg, reps: top.actualReps, value: Number(top.proven.toFixed(2)), previous: prev,
          });
        }
        bestE1rm.set(exerciseId, Math.max(prev ?? 0, top?.proven ?? 0));
      } else {
        // More reps (or seconds) than ever before at this added weight or more
        const prev = bestReps.get(exerciseId) ?? [];
        const top = exSets
          .filter((s) => !s.formDegraded)
          .sort((a, b) => b.actualWeightKg - a.actualWeightKg || b.actualReps - a.actualReps)[0];
        if (top) {
          const comparable = prev.filter((p) => p.weightKg >= top.actualWeightKg);
          const previousReps = Math.max(0, ...comparable.map((p) => p.reps));
          if (prev.length > 0 && top.actualReps > previousReps && (comparable.length > 0 || top.actualReps >= 5)) {
            prs.push({
              exerciseId, workoutId: w.id, date: w.startedAt,
              kind: ex.trackingMode === 'seconds' ? 'time' : 'reps',
              weightKg: top.actualWeightKg, reps: top.actualReps, value: top.actualReps, previous: previousReps,
            });
          }
        }
        bestReps.set(exerciseId, [...prev, ...exSets.map((s) => ({ weightKg: s.actualWeightKg, reps: s.actualReps }))]);
      }
    }

    const cardio = (aerobicsByWorkout.get(w.id) ?? []).reduce((sum, a) => {
      const min = a.durationSec / 60;
      cardioMin += min;
      return sum + Math.min(min, 90) * (ZONE_XP_PER_MIN[actualZone(a, maxHr)] ?? 2);
    }, 0);
    const planned = input.plannedSets.get(w.id) ?? 0;
    const xp: WorkoutXp = {
      workoutId: w.id,
      date: w.startedAt,
      sets: Math.round(setXp),
      core: workoutCoreSets >= 3 ? 15 : 0,
      cardio: Math.round(cardio),
      records: Math.min(prs.length, 3) * 50,
      completion: planned > 0 && wSets.reduce((n, s) => n + setShare(s), 0) >= planned ? 25 : 0,
      total: 0,
      prs,
    };
    xp.total = xp.sets + xp.core + xp.cardio + xp.records + xp.completion;
    coreSets += workoutCoreSets;
    records.push(...prs);
    workoutXp.push(xp);
  }

  // Strength now
  const familiesAt = (atMs: number) =>
    STRENGTH_FAMILIES.map((f) => scoreFamily(f, (id) => bestCurrentE1rm(e1rmHistory.get(id), atMs), lifter));
  // The baseline may carry today's date; include it even if `now` is a moment earlier
  const families = familiesAt(Number.isFinite(baselineMs) ? Math.max(nowMs, baselineMs) : nowMs);
  const strength = averageScore(families);

  // Balance: effective sets per muscle in the last 10 days
  const muscleSets10d = new Map<MuscleGroup, number>();
  for (const s of input.sets) {
    const ms = new Date(s.completedAt ?? s.startedAt).getTime();
    if (s.setType === 'warmup' || s.actualReps <= 0 || nowMs - ms > 10 * DAY_MS) continue;
    const muscles = s.musclesWorked?.length ? s.musclesWorked : exById.get(s.exerciseId)?.muscles ?? [];
    for (const m of muscles) {
      const mg = normalizeMuscleGroup(m.muscleGroup);
      muscleSets10d.set(mg, (muscleSets10d.get(mg) ?? 0) + m.activationWeight * setShare(s));
    }
  }
  const balance = balanceScore(muscleSets10d);

  // Consistency and weekly streak
  const sessions28d = workouts.filter((w) => nowMs - new Date(w.startedAt).getTime() <= 28 * DAY_MS).length;
  const consistency = Math.round(Math.min(1, sessions28d / SESSIONS_FOR_FULL_CONSISTENCY) * 1000);
  const weekStartsOn = profile.language === 'he' ? 0 : 1;
  const perWeek = new Map<number, number>();
  for (const w of workouts) {
    const wk = weekIndex(w.startedAt, weekStartsOn);
    perWeek.set(wk, (perWeek.get(wk) ?? 0) + 1);
  }
  const thisWeek = weekIndex(nowIso, weekStartsOn);
  const isFull = (wk: number) => (perWeek.get(wk) ?? 0) >= SESSIONS_PER_STREAK_WEEK;
  // The running week can extend the streak but not break it before it is over
  let weekStreak = isFull(thisWeek) ? 1 : 0;
  for (let wk = thisWeek - 1; isFull(wk); wk--) weekStreak++;
  let bestStreak = 0;
  for (const wk of perWeek.keys()) {
    if (!isFull(wk) || isFull(wk - 1)) continue;
    let len = 1;
    while (isFull(wk + len)) len++;
    bestStreak = Math.max(bestStreak, len);
  }

  const ironScore = needsProfile
    ? null
    : Math.round(
        strength * SCORE_WEIGHTS.strength + balance * SCORE_WEIGHTS.balance + consistency * SCORE_WEIGHTS.consistency,
      );
  const rank = rankForScore(ironScore ?? 0);
  const next = RANKS[RANKS.findIndex((r) => r.id === rank) + 1];

  const xpTotal = workoutXp.reduce((a, x) => a + x.total, 0);
  const level = levelFromXp(xpTotal);

  // Only lifts really done count for the milestone badges, no conversions between machines
  const bestLift = (id: string) => bestE1rm.get(id) ?? 0;
  const perBw = (kg: number) =>
    profile.bodyweightConfirmed ? Number((kg / profile.bodyweightKg).toFixed(2)) : 0;
  const goal = (id: AchievementId, current: number, target: number): Achievement => ({
    id,
    current: Math.min(current, target),
    target,
    unlocked: current >= target,
  });
  const musclesOnTarget = ALL_MUSCLE_GROUPS.filter(
    (mg) => (muscleSets10d.get(mg) ?? 0) >= (MUSCLE_SET_TARGETS_10D[mg]?.min ?? 0),
  ).length;
  const achievements: Achievement[] = [
    goal('first_workout', workouts.length, 1),
    goal('workouts_10', workouts.length, 10),
    goal('workouts_50', workouts.length, 50),
    goal('workouts_100', workouts.length, 100),
    goal('streak_4', bestStreak, 4),
    goal('streak_12', bestStreak, 12),
    goal('core_100', Math.floor(coreSets), 100),
    goal('balanced_cycle', musclesOnTarget, ALL_MUSCLE_GROUPS.length),
    goal('bench_bw', perBw(bestLift('ex_bb_bench')), 1),
    goal('bench_125', perBw(bestLift('ex_bb_bench')), 1.25),
    goal('squat_150', perBw(Math.max(bestLift('ex_bb_back_squat'), bestLift('ex_lever_squat') * 0.75)), 1.5),
    goal('pullup_125', perBw(bestLift('ex_pullup')), 1.25),
    goal('plank_120', longestPlankSec, 120),
    goal('records_10', records.length, 10),
    goal('volume_100t', Math.round(tonnageKg / 1000), 100),
    goal('cardio_600', Math.round(cardioMin), 600),
  ];

  // One point per training day, starting at the baseline
  const timeline: TimelinePoint[] = [];
  const stamps = [...(baselineMs < firstWorkoutMs ? [baselineMs] : []), ...workouts.map((w) => new Date(w.startedAt).getTime())]
    .sort((a, b) => a - b)
    .slice(-60);
  for (const ms of stamps) {
    const fam = familiesAt(ms);
    const e1rm: TimelinePoint['e1rm'] = {};
    for (const f of fam) if (f.e1rmKg !== null) e1rm[f.family] = f.e1rmKg;
    timeline.push({ date: new Date(ms).toISOString(), strength: needsProfile ? null : averageScore(fam), e1rm });
  }

  return {
    ironScore,
    needsProfile,
    age,
    strength,
    balance,
    consistency,
    rank,
    nextRank: next && ironScore !== null ? { id: next.id, pointsToGo: next.min - ironScore } : null,
    families,
    muscleSets10d,
    sessions28d,
    xpTotal,
    level,
    xpIntoLevel: xpTotal - xpForLevel(level),
    xpForNextLevel: xpForLevel(level + 1) - xpForLevel(level),
    weekStreak,
    sessionsThisWeek: perWeek.get(thisWeek) ?? 0,
    workoutXp,
    records,
    achievements,
    timeline,
  };
}

export function computeProgressFromDb(db: GymDatabase, nowIso?: string): Progress {
  return computeProgress({
    workouts: db.listWorkouts(5000),
    sets: db.listCompletedSets(),
    aerobicLogs: db.listRecentAerobicLogs(''),
    plannedSets: db.getPlannedSetsByWorkout(),
    exercises: db.listExercises(),
    baselines: db.getStrengthBaselines(),
    profile: db.getUserProfile(),
    nowIso,
  });
}
