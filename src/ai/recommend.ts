import { MUSCLE_SET_TARGETS_10D } from '../engine/volumeTargets';
import type { CycleSlot, Exercise, MuscleGroup } from '../types/domain';
import type { AppLanguage } from '../types/domain';
import type { WorkoutItem } from '../engine/recommend';
import { AI_PROVIDERS, type AiConnection } from './providers';
import { askPatiently, NO_ANSWER, type Json, type Patience } from './askAi';

/** Asks the user's AI which exercise to add to a workout. */

export interface AiPick {
  exercise: Exercise;
  reason: string;
}

export interface PickQuestion {
  slot: CycleSlot;
  items: WorkoutItem[];
  /** The days of the plan that follow, soonest first. */
  coming: CycleSlot[];
  /** What the user may add. */
  pool: Exercise[];
  allExercises: Exercise[];
  /** What the user typed, if anything. */
  wish: string;
  language: AppLanguage;
  /** Left out when the user does not share it with the AI. */
  sets10d: Map<MuscleGroup, number> | null;
  lastWorkouts: string[] | null;
}

const SCHEMA: Json = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { exerciseId: { type: 'string', description: 'ID from the catalog' }, reason: { type: 'string', description: 'One short sentence' } },
        required: ['exerciseId', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['picks'],
  additionalProperties: false,
};

export function pickQuestionText({ slot, items, coming, pool, allExercises, wish, language, sets10d, lastWorkouts }: PickQuestion): string {
  const nameOf = new Map(allExercises.map((e) => [e.id, e.name]));
  const day = (s: CycleSlot) => `${s.label}: ${s.exercises.map((e) => nameOf.get(e.exerciseId)).filter(Boolean).join(', ') || 'rest'}`;
  const main = (e: Exercise) => e.muscles.filter((m) => m.role === 'primary').map((m) => m.muscleGroup).join(', ');
  return [
    `The user wants to add an exercise to the workout "${slot.label}". Recommend 3 or 4 from the catalog, best first.`,
    wish.trim() ? `What the user asks for, which comes first: ${wish.trim().slice(0, 500)}` : 'The user has no special wish: go by the plan.',
    `In the workout now:\n${items.map((i) => `- ${i.exercise.name}, ${i.sets} sets`).join('\n') || '- nothing yet'}`,
    `The next days of the plan:\n${coming.map((s) => `- ${day(s)}`).join('\n')}`,
    lastWorkouts && lastWorkouts.length > 0 && `Done lately:\n${lastWorkouts.map((w) => `- ${w}`).join('\n')}`,
    sets10d &&
      `Sets per muscle in 10 days as planned, with the goal:\n${[...sets10d]
        .map(([m, n]) => `- ${m}: ${Math.round(n)} (${MUSCLE_SET_TARGETS_10D[m]!.min}-${MUSCLE_SET_TARGETS_10D[m]!.max})`)
        .join('\n')}`,
    `Catalog (ID: name [main muscles]):\n${pool.map((e) => `${e.id}: ${e.name} [${main(e)}]`).join('\n')}`,
    `Give each one reason of one short sentence in ${language === 'he' ? 'Hebrew' : 'English'}, in plain words.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function askForExercises(ai: AiConnection, question: PickQuestion, patience?: Patience): Promise<AiPick[]> {
  const answer = (await askPatiently(
    ai,
    {
      system:
        'You are the strength coach inside a workout tracking app. You help choose one more exercise for a workout. Prefer muscles that belong to this day or get too few sets, avoid tiring what the next day trains, and use only IDs from the catalog.',
      text: pickQuestionText(question),
      schema: SCHEMA,
      timeoutMs: 45_000,
    },
    patience,
  )) as { picks?: { exerciseId?: unknown; reason?: unknown }[] } | null;
  const byId = new Map(question.pool.map((e) => [e.id, e]));
  const picks: AiPick[] = [];
  for (const p of Array.isArray(answer?.picks) ? answer.picks : []) {
    const exercise = byId.get(String(p?.exerciseId));
    // Every exercise at most once
    if (exercise && byId.delete(exercise.id)) picks.push({ exercise, reason: String(p.reason ?? '') });
  }
  if (picks.length === 0) throw NO_ANSWER(AI_PROVIDERS[ai.provider].name);
  return picks;
}
