import { beforeAll, describe, expect, it } from 'vitest';
import { pickQuestionText, askForExercises } from '../ai/recommend';
import { GymDatabase } from '../db/database';
import { isCoreExercise } from './load';
import { recommendExercises, setsIn10Days, type RecommendInput } from './recommend';

let db: GymDatabase;
const dayOf = (id: string, change: Partial<RecommendInput> = {}): RecommendInput => {
  const { slots } = db.getActiveCycleTemplate();
  const at = slots.findIndex((s) => s.id === id);
  const exercises = db.listExercises();
  const byId = new Map(exercises.map((e) => [e.id, e]));
  return {
    slots, slot: slots[at], exercises, done10d: null, known: new Set(), gym: db.getGymEquipmentMap('gym_main'),
    nextSlot: slots[(at + 1) % slots.length],
    items: slots[at].exercises.map((e) => ({ exercise: byId.get(e.exerciseId)!, sets: e.defaultSets })),
    ...change,
  };
};

beforeAll(async () => {
  db = await GymDatabase.createInMemory();
});

describe('recommended exercises', () => {
  it('fit the day, are not in it yet, and leave the muscles of the next day alone', () => {
    const input = dayOf('slot_2_s2_pull');
    const list = recommendExercises(input);
    expect(list).toHaveLength(6);
    const legs = ['quads', 'hamstrings', 'glutes', 'calves'];
    for (const { exercise } of list) {
      expect(exercise.category).toBe('strength');
      expect(input.items.some((i) => i.exercise.id === exercise.id), exercise.name).toBe(false);
      expect(exercise.muscles.some((m) => m.role === 'primary' && legs.includes(m.muscleGroup)), exercise.name).toBe(false);
    }
    expect(new Set(list.map((r) => r.exercise.movementPattern)).size).toBeGreaterThan(3);
  });

  it('go for the muscle that was skipped', () => {
    const planned = setsIn10Days(dayOf('slot_1_s1_push'));
    const done10d = new Map([...planned].map(([m, n]) => [m, m === 'side_delts' ? 0 : n]));
    const input = dayOf('slot_1_s1_push', { done10d });
    input.items = input.items.filter((i) => !i.exercise.muscles.some((m) => m.muscleGroup === 'side_delts'));
    const [first] = recommendExercises(input);
    expect(first.muscle).toBe('side_delts');
    expect(first.sets).toBeLessThan(first.min);
  });

  it('leave out what the gym does not have, and work for an empty workout', () => {
    const all = recommendExercises(dayOf('slot_1_s1_push'));
    const gym = new Map(db.getGymEquipmentMap('gym_main'));
    const missing = all[0].exercise.id;
    gym.set(missing, { ...gym.get(missing)!, isAvailable: false });
    expect(recommendExercises(dayOf('slot_1_s1_push', { gym })).map((r) => r.exercise.id)).not.toContain(missing);
    expect(recommendExercises(dayOf('slot_1_s1_push', { items: [], nextSlot: null }))).toHaveLength(6);
  });
});

describe('asking the AI for an exercise', () => {
  const question = () => {
    const { slot, slots, items, exercises } = dayOf('slot_2_s2_pull');
    return { slot, items, coming: slots.slice(3, 5), pool: exercises.filter((e) => isCoreExercise(e)), allExercises: exercises, wish: 'no cables', language: 'en' as const, sets10d: null, lastWorkouts: null };
  };
  const reply = (picks: unknown): typeof fetch => async () =>
    new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ picks }) }] } }] }));
  const ai = { provider: 'gemini' as const, apiKey: 'k', model: 'gemini-3.8-flash' };

  it('tells it the wish, the workout, the next days and the catalog, and nothing the user does not share', () => {
    const text = pickQuestionText(question());
    for (const part of ['no cables', 'S2 · Heavy Pull', 'S3 · Heavy Legs', 'ex_crunch']) expect(text).toContain(part);
    expect(text).not.toMatch(/Done lately|Sets per muscle/);
  });

  it('takes only exercises that exist, each one once', async () => {
    const picks = await askForExercises(ai, question(), {
      fetchFn: reply([{ exerciseId: 'ex_crunch', reason: 'Abs' }, { exerciseId: 'made_up', reason: '' }, { exerciseId: 'ex_crunch', reason: 'again' }]),
    });
    expect(picks.map((p) => [p.exercise.id, p.reason])).toEqual([['ex_crunch', 'Abs']]);
    await expect(askForExercises(ai, question(), { fetchFn: reply([{ exerciseId: 'made_up', reason: '' }]) })).rejects.toThrow(/no usable answer/);
  });
});
