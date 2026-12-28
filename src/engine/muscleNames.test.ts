import { describe, expect, it } from 'vitest';
import { cleanMuscleNames, mainMuscleFor } from './muscleNames';

describe('muscle names from outside', () => {
  it('turns retired names into current ones and drops unknown names and duplicates', () => {
    expect(cleanMuscleNames(['core', 'abs', 'chest', 'pecs', 7, 'lats'])).toEqual(['abs', 'mid_chest', 'lats']);
    expect(cleanMuscleNames('abs')).toEqual([]);
  });

  it('falls back to the muscle of the movement', () => {
    expect(mainMuscleFor('core_flexion')).toBe('abs');
    expect(mainMuscleFor('calf_raise')).toBe('calves');
  });
});
