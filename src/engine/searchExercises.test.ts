import { beforeAll, describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import type { Exercise } from '../types/domain';
import { inArea, MUSCLE_AREAS, searchExercises } from './searchExercises';

let all: Exercise[];
beforeAll(async () => {
  all = (await GymDatabase.createInMemory()).listExercises();
});
const ids = (q: string, n = 5) => searchExercises(all, q).slice(0, n).map((e) => e.id);

describe('exercise search', () => {
  it.each([
    ['bench', 'ex_bb_bench'],
    ['db bench', 'ex_db_bench'],
    ['bench dumbbell', 'ex_db_bench'],
    ['pullup', 'ex_pullup'],
    ['pull up', 'ex_pullup'],
    ['Pull-Up', 'ex_pullup'],
    ['rdl', 'ex_bb_rdl'],
    ['ohp', 'ex_bb_ohp'],
    ['skullcrusher', 'ex_ez_skullcrusher'],
    ['leg curl lying', 'ex_lying_leg_curl'],
    ['lat pull', 'ex_lat_pulldown'],
    ['side raise', 'ex_db_lat_raise'],
    ['plank', 'ex_plank'],
  ])('puts the obvious exercise near the top for "%s"', (query, id) => {
    expect(ids(query, 4)).toContain(id);
  });

  it.each([
    ['bnech press', 'ex_bb_bench'],
    ['dumbell curl', 'ex_db_incline_curl'],
    ['squta', 'ex_bb_back_squat'],
    ['romainian', 'ex_bb_rdl'],
    ['tricep pushdwon', 'ex_cable_pushdown_single'],
  ])('forgives typing mistakes: "%s"', (query, id) => {
    expect(ids(query, 12)).toContain(id);
  });

  it.each(['chest', 'back', 'biceps', 'חזה'])('lists exercises for the muscle before others with "%s" in the name', (query) => {
    const main = query === 'biceps' ? 'arms' : query === 'back' ? 'back' : 'chest';
    expect(searchExercises(all, query).slice(0, 8).every((e) => inArea(e, main))).toBe(true);
  });

  it('finds by muscle, body area and equipment, and mixes them', () => {
    expect(searchExercises(all, 'calves').every((e) => inArea(e, 'legs'))).toBe(true);
    const shoulderCable = searchExercises(all, 'shoulders cable');
    expect(shoulderCable.length).toBeGreaterThan(0);
    expect(shoulderCable[0].equipmentType).toBe('cable');
    expect(inArea(shoulderCable[0], 'shoulders')).toBe(true);
  });

  it.each([
    ['סקוואט', 'ex_bb_back_squat'],
    ['מתח', 'ex_pullup'],
    ['לחיצת חזה', 'ex_bb_bench'],
    ['משקולות כתפיים', 'ex_db_lat_raise'],
    ['פלאנק', 'ex_plank'],
  ])('understands Hebrew: "%s"', (query, id) => {
    expect(ids(query, 15)).toContain(id);
  });

  it('returns nothing for nonsense and everything for an empty search', () => {
    expect(ids('xqzw')).toEqual([]);
    expect(searchExercises(all, '  ')).toHaveLength(all.length);
  });

  it('filters by body area and prefers exercises the user trains', () => {
    const arms = searchExercises(all, '', { area: 'arms' });
    expect(arms.length).toBeGreaterThan(5);
    expect(arms.every((e) => inArea(e, 'arms'))).toBe(true);
    const preferred = searchExercises(all, 'press', { preferIds: new Set(['ex_smith_incline']) });
    const plain = searchExercises(all, 'press');
    const rank = (list: Exercise[]) => list.findIndex((e) => e.name === 'Smith Machine Incline Press');
    expect(rank(preferred)).toBeLessThanOrEqual(rank(plain));
  });

  it('puts every exercise in some body area', () => {
    for (const ex of all) expect(MUSCLE_AREAS.some((a) => inArea(ex, a.id)), ex.id).toBe(true);
  });
});
