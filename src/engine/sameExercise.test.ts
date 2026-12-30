import { describe, expect, it } from 'vitest';
import { SEED_EXERCISES } from '../db/seedExercises';
import { findExisting, freeName, nameTaken } from './sameExercise';

const LEG_PRESS = '45-Degree Plate-Loaded Leg Press';

describe('an exercise that is already there', () => {
  it('is found by its name, however it is written', () => {
    for (const name of [LEG_PRESS, '45° plate loaded leg press machine', 'Leg Press, 45 degree (plate-loaded)', ' leg press ']) {
      expect(findExisting(name, SEED_EXERCISES)?.id, name).toBe('ex_leg_press');
    }
    for (const name of ['', '  ', 'Machine', 'Leg', 'Hammer Strength Leg Press']) expect(findExisting(name, SEED_EXERCISES), name).toBeNull();
  });

  it('is the one the AI recognized, whatever the name', () => {
    expect(findExisting('Technogym Something', SEED_EXERCISES, 'ex_leg_press')?.id).toBe('ex_leg_press');
    expect(findExisting('Technogym Something', SEED_EXERCISES, 'ex_unknown')).toBeNull();
  });

  it('has no built-in namesake', () => {
    for (const e of SEED_EXERCISES) expect(nameTaken(e.name, SEED_EXERCISES.filter((x) => x.id !== e.id)), e.name).toBe(false);
  });

  it('gets a name of its own next to it', () => {
    expect(freeName(['Hammer Strength Leg Press', LEG_PRESS], SEED_EXERCISES)).toBe('Hammer Strength Leg Press');
    expect(freeName([undefined, LEG_PRESS], SEED_EXERCISES)).toBe(`${LEG_PRESS} 2`);
    expect(freeName([LEG_PRESS], [...SEED_EXERCISES, { id: 'x', name: `${LEG_PRESS} 2`, aliases: [] }])).toBe(`${LEG_PRESS} 3`);
  });
});
