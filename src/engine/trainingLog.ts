import type { GymDatabase } from '../db/database';
import type { AerobicLog, CardioSettings, Exercise, HeartRateLog, PrescribedExercisePlan, Workout } from '../types/domain';
import { actualZone, estimateMaxHr, judgePulse } from './cardio';
import { forecastFromDb, type ForecastDay } from './forecast';
import { bySet, isPerSideExercise, usesStrengthModel } from './load';

/**
 * The training history as a short text that any AI (or a person) can read: what was planned, what
 * was done, notes, pulse checks with their moment, and the coming days. Always in kg and in English.
 * It holds no keys, no name and no age.
 */

const DETAILED_WORKOUTS = 30;

const num = (n: number) => String(Math.round(n * 100) / 100);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
export const localDate = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const localTime = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const weekday = (iso: string) => new Date(iso).toLocaleDateString('en', { weekday: 'short' });

const EFFORT_WORDS: Record<string, string> = { Z1: 'very easy', Z2: 'easy', Z3: 'moderate', Z4: 'hard', Z5: 'all out' };

function weightText(ex: Exercise | undefined, kg: number): string {
  if (!ex) return `${num(kg)} kg`;
  if (ex.loadMode === 'bodyweight') return kg > 0 ? `bodyweight +${num(kg)} kg` : 'bodyweight';
  if (ex.loadMode === 'assisted') return `bodyweight with ${num(kg)} kg of help`;
  if (kg <= 0) return 'no weight';
  return ex.loadMode === 'dumbbell_pair' ? `2 x ${num(kg)} kg` : `${num(kg)} kg`;
}

function settingsText(s: CardioSettings): string {
  return [
    s.inclinePct !== null ? `${num(s.inclinePct)}% incline` : null,
    s.speedKmh !== null ? `${num(s.speedKmh)} km/h` : null,
    s.level !== null ? `level ${num(s.level)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

const repsText = (ex: Exercise | undefined, min: number, max: number) =>
  `${min === max ? min : `${min}-${max}`}${ex?.trackingMode === 'seconds' ? ' s' : ' reps'}${ex && isPerSideExercise(ex) ? ' per side' : ''}`;

function pulseText(p: HeartRateLog, maxHr: number): string {
  const when =
    p.context === 'cardio'
      ? 'during cardio'
      : p.secondsAfterSet != null && p.setNumber != null
        ? `${p.secondsAfterSet} s after set ${p.setNumber}`
        : `at ${localTime(p.recordedAt)}`;
  const verdict = { recovered: 'recovered', too_early: 'normal so soon', still_high: 'still high', during_cardio: '', no_moment: '' }[
    judgePulse(p, maxHr)
  ];
  return `pulse ${p.bpm} ${when}${verdict ? ` (${verdict})` : ''}`;
}

function cardioText(log: AerobicLog, ex: Exercise | undefined, maxHr: number): string[] {
  const did = [
    `${Math.round(log.durationSec / 60)} min`,
    settingsText(log),
    log.distanceKm !== null ? `${num(log.distanceKm)} km` : null,
    log.avgHr !== null ? `average pulse ${log.avgHr}` : null,
    `effort: ${EFFORT_WORDS[actualZone(log, maxHr)]}`,
  ];
  const plan = log.planned
    ? [`${log.planned.durationMin} min`, settingsText(log.planned), `effort: ${EFFORT_WORDS[log.planned.zone]}`]
    : [`effort: ${EFFORT_WORDS[log.zoneTarget]}`];
  return [
    `- Cardio, ${ex?.name ?? log.exerciseId}`,
    `  plan: ${plan.filter(Boolean).join(', ')}`,
    `  done: ${did.filter(Boolean).join(', ')}`,
    ...(log.notes ? [`  note: ${oneLine(log.notes)}`] : []),
  ];
}

function workoutText(db: GymDatabase, w: Workout, exById: Map<string, Exercise>, pulses: HeartRateLog[], maxHr: number): string[] {
  const { exercises, sets, aerobicLogs } = db.getWorkoutDetails(w.id);
  const head = [
    `${localDate(w.startedAt)} ${weekday(w.startedAt)} ${localTime(w.startedAt)}`,
    w.title,
    `${Math.round(w.durationSec / 60)} min${w.plannedMin ? ` (planned ${w.plannedMin})` : ''}`,
    w.sessionRpe !== null ? `effort ${num(w.sessionRpe)}/10` : null,
  ];
  const lines = [`## ${head.filter(Boolean).join(' | ')}`];
  if (w.notes) lines.push(`Note: ${oneLine(w.notes)}`);
  const checkin = w.checkinId ? db.getCheckinById(w.checkinId) : null;
  if (checkin) {
    lines.push(
      `Before: energy ${checkin.freshness}/5, sleep ${checkin.sleep}/5, soreness ${checkin.soreness}/5` +
        `${checkin.soreMuscles.length > 0 ? ` (${checkin.soreMuscles.join(', ')})` : ''}, ${checkin.availableMinutes} min available`,
    );
  }
  const placed = new Set<string>();
  for (const we of exercises) {
    const ex = exById.get(we.exerciseId);
    const done = sets.filter((s) => s.workoutExerciseId === we.id);
    const goal = done[0]?.prescribedReps;
    lines.push(`- ${ex?.name ?? we.exerciseId}${we.supersetGroup ? ` [superset ${we.supersetGroup}]` : ''}`);
    lines.push(
      `  plan: ${we.prescribedSets} x ${repsText(ex, we.prescribedRepMin, we.prescribedRepMax)} at ${weightText(ex, we.prescribedWeightKg)}` +
        `${goal ? `, expected ${goal}` : ''}, rest ${we.prescribedRestSec} s`,
    );
    if (done.length === 0) {
      lines.push('  done: skipped');
      continue;
    }
    // Sets in a row with the same weight share it: "85 kg x 4, 4, 4", with sides "12/11, 12/10"
    const groups: { kg: number; reps: string[] }[] = [];
    for (const { kg, sets: same } of bySet(done)) {
      const broke = same.some((s) => s.formDegraded) ? ' (form broke)' : '';
      const reps = same.map((s) => (same.length === 1 && s.side ? `${s.actualReps} ${s.side} only` : s.actualReps)).join('/') + broke;
      const last = groups[groups.length - 1];
      if (last && last.kg === kg) last.reps.push(reps);
      else groups.push({ kg, reps: [reps] });
    }
    const error = we.predictionError;
    const guess = error == null && ex !== undefined && usesStrengthModel(ex);
    lines.push(
      `  done: ${groups.map((g) => `${weightText(ex, g.kg)} x ${g.reps.join(', ')}`).join('; ')}` +
        `${error != null && Math.abs(error) >= 0.01 ? ` -> ${error > 0 ? '+' : ''}${Math.round(error * 100)}% against the plan` : ''}` +
        `${guess ? ' (the planned weight was only a first guess)' : ''}`,
    );
    for (const s of done) if (s.notes) lines.push(`  set ${s.setNumber}${s.side ? ` ${s.side}` : ''} note: ${oneLine(s.notes)}`);
    for (const p of pulses.filter((x) => x.exerciseId === we.exerciseId && x.context !== 'cardio')) {
      placed.add(p.id);
      lines.push(`  ${pulseText(p, maxHr)}`);
    }
  }
  for (const log of aerobicLogs) lines.push(...cardioText(log, exById.get(log.exerciseId), maxHr));
  for (const p of pulses) if (!placed.has(p.id)) lines.push(`- ${pulseText(p, maxHr)}`);
  return lines;
}

/** "4 x 4-6 reps at 87.5 kg" */
function plannedText(e: PrescribedExercisePlan): string {
  if (e.exercise.category === 'aerobic') {
    return [`${e.prescribedRepMin} min`, e.cardio ? settingsText(e.cardio) : ''].filter(Boolean).join(', ');
  }
  return `${e.prescribedSets} x ${repsText(e.exercise, e.prescribedRepMin, e.prescribedRepMax)} at ${weightText(e.exercise, e.prescribedWeightKg)}`;
}

function forecastText(day: ForecastDay): string[] {
  const date = `${localDate(day.dateIso)} ${weekday(day.dateIso)}`;
  if (day.done) return [`${date}: done, ${day.done.title}`];
  if (!day.plan) return [`${date}: rest`];
  const finisher = day.plan.aerobicFinisher;
  return [
    `${date}: ${day.slot?.label ?? ''}, about ${day.plan.estimatedTotalMin} min`,
    ...day.plan.exercises.map((e) => `- ${e.exercise.name}: ${plannedText(e)}`),
    ...(finisher
      ? [`- ${[`${finisher.exercise.name}: ${finisher.durationMin} min`, settingsText(finisher.cardio)].filter(Boolean).join(', ')}`]
      : []),
  ];
}

export function buildTrainingLog(
  db: GymDatabase,
  gymId: string,
  options: { nowIso?: string; detailed?: number; withForecast?: boolean; days?: ForecastDay[] } = {},
): string {
  const { nowIso = new Date().toISOString(), detailed = DETAILED_WORKOUTS, withForecast = true } = options;
  const profile = db.getUserProfile();
  const maxHr = estimateMaxHr(profile.birthYear, nowIso);
  const exById = new Map(db.listExercises().map((e) => [e.id, e]));
  const workouts = db.listWorkouts(1000).filter((w) => w.status === 'completed');
  const pulses = new Map<string, HeartRateLog[]>();
  for (const p of db.listHeartRateLogs(2000).reverse()) {
    if (p.workoutId) pulses.set(p.workoutId, [...(pulses.get(p.workoutId) ?? []), p]);
  }

  const lines = [
    `# IronPulse training log, ${localDate(nowIso)}`,
    '"plan" is what the app suggested before the workout, "done" is what was lifted. The plan is never changed by the result.',
    'Weights are in kg. Barbell and plate machine weights include the bar or empty machine; "2 x 20 kg" is two dumbbells of 20 kg.',
    '"expected" is the number of reps per set the app predicted. "against the plan" compares estimated strength: +5% means the plan was about 5% too light.',
    'For exercises done one side at a time, a set is both sides: "12/11" is 12 reps on the left and 11 on the right.',
    'Workout effort: 5 = far too easy, 8 = as planned, 10 = all out.',
    `Bodyweight ${num(profile.bodyweightKg)} kg. Plan in use: ${db.getActiveCycleTemplate().template.name}. Weekly cardio goal: ${profile.aerobicWeeklyTargetMin} min.`,
    '',
    `# Workouts, newest first (${workouts.length})`,
  ];
  if (workouts.length === 0) lines.push('None yet.');
  for (const w of workouts.slice(0, detailed)) {
    lines.push(...workoutText(db, w, exById, pulses.get(w.id) ?? [], maxHr), '');
  }
  const older = workouts.slice(detailed);
  if (older.length > 0) {
    lines.push('# Older workouts, best set of each exercise');
    for (const w of older) {
      const { exercises, sets, aerobicLogs } = db.getWorkoutDetails(w.id);
      const best = exercises.flatMap((we) => {
        const top = sets
          .filter((s) => s.workoutExerciseId === we.id)
          .sort((a, b) => b.computedE1rm - a.computedE1rm || b.actualReps - a.actualReps)[0];
        const ex = exById.get(we.exerciseId);
        return top ? [`${ex?.name ?? we.exerciseId} ${weightText(ex, top.actualWeightKg)} x ${top.actualReps}`] : [];
      });
      const cardio = aerobicLogs.map((a) => `${exById.get(a.exerciseId)?.name ?? a.exerciseId} ${Math.round(a.durationSec / 60)} min`);
      lines.push(`${localDate(w.startedAt)} ${w.title}: ${[...best, ...cardio].join('; ')}`);
    }
    lines.push('');
  }

  const lifts = [...db.getExerciseModelStates().values()]
    .filter((m) => m.lastPerformedAt && m.currentE1rm > 0)
    .sort((a, b) => b.currentE1rm - a.currentE1rm);
  if (lifts.length > 0) {
    lines.push('# Estimated one-rep max now (weight moved, so bodyweight counts for dips and pull-ups)');
    lines.push(lifts.map((m) => `${exById.get(m.exerciseId)?.name ?? m.exerciseId} ${num(m.currentE1rm)}`).join('; '), '');
  }

  if (withForecast) {
    lines.push('# Coming days, as planned now');
    for (const day of options.days ?? forecastFromDb(db, gymId, { nowIso })) lines.push(...forecastText(day));
  }
  return `${lines.join('\n').trim()}\n`;
}
