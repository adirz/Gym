import { describe, expect, it } from 'vitest';
import type { Exercise } from '../types/domain';
import {
  breakDownLoad,
  convertRepRange,
  fromSystemLoad,
  resolveLoadSetup,
  roundToLoadable,
  stepLoad,
  toSystemLoad,
  usesStrengthModel,
} from './load';

const barbell = { loadMode: 'bar_plates', baseWeightKg: 20, defaultIncrementKg: 2.5, equipmentType: 'barbell' } as const;
const machine = { ...barbell, equipmentType: 'plate_loaded_machine', baseWeightKg: 0 } as const;
const stack = { loadMode: 'stack', baseWeightKg: 0, defaultIncrementKg: 5, equipmentType: 'cable' } as const;
const pullup = { category: 'strength', trackingMode: 'reps', loadMode: 'bodyweight', bodyweightFactor: 1 } as Exercise;

describe('bar, machine and added weight', () => {
  it('splits a barbell weight into bar and plates per side', () => {
    const b = breakDownLoad(82.5, resolveLoadSetup(barbell), 'kg');
    expect(b).toMatchObject({ base: 20, added: 62.5, perSide: 31.25, plates: [25, 5, 1.25], leftover: 0 });
    expect(b.baseStatus).toBe('confirmed');
  });

  it('uses the empty machine weight the user entered and says when it is unknown', () => {
    expect(resolveLoadSetup(machine).baseStatus).toBe('unset');
    const guessed = resolveLoadSetup(machine, { customBaseWeightKg: 23.5, baseWeightConfirmed: false, customIncrementKg: null });
    expect(guessed.baseStatus).toBe('estimated');
    const setup = resolveLoadSetup(machine, { customBaseWeightKg: 23.5, baseWeightConfirmed: true, customIncrementKg: null });
    expect(setup.baseStatus).toBe('confirmed');
    expect(breakDownLoad(143.5, setup, 'kg')).toMatchObject({ base: 23.5, added: 120, perSide: 60, plates: [25, 25, 10] });
  });

  it('reports what standard plates cannot make', () => {
    expect(breakDownLoad(22, resolveLoadSetup(barbell), 'kg')).toMatchObject({ perSide: 1, plates: [], leftover: 1 });
  });

  it('shows both dumbbells in the total but one in the hand', () => {
    const setup = resolveLoadSetup({ ...barbell, loadMode: 'dumbbell_pair', equipmentType: 'dumbbell', baseWeightKg: 0 });
    expect(breakDownLoad(12.5, setup, 'kg')).toMatchObject({ total: 25, added: 12.5 });
  });

  it('rounds and steps only to weights that can be loaded', () => {
    const bar = resolveLoadSetup(barbell);
    expect(roundToLoadable(81.4, bar)).toBe(82.5);
    expect(roundToLoadable(5, bar)).toBe(20);
    expect(stepLoad(81, bar, 1)).toBe(82.5);
    expect(stepLoad(81, bar, -1)).toBe(80);
    expect(roundToLoadable(1, resolveLoadSetup(stack))).toBe(5);
    const odd = resolveLoadSetup(machine, { customBaseWeightKg: 23.5, baseWeightConfirmed: true, customIncrementKg: 5 });
    expect(roundToLoadable(145, odd)).toBe(143.5);
  });

  it('uses a 45 lb bar and pound plates in lb', () => {
    const setup = resolveLoadSetup(barbell, null, 'lb');
    const kg = 185 / 2.20462;
    const b = breakDownLoad(roundToLoadable(kg, setup), setup, 'lb');
    expect(b.base).toBeCloseTo(45, 1);
    expect(b.total).toBeCloseTo(185, 1);
    expect(b.plates).toEqual([45, 25]);
  });
});

describe('bodyweight lifts', () => {
  it('counts the body in and takes it out again', () => {
    expect(toSystemLoad(pullup, 10, 80)).toBe(90);
    expect(fromSystemLoad(pullup, 90, 80)).toBe(10);
    expect(fromSystemLoad(pullup, 70, 80)).toBe(0);
    expect(toSystemLoad({ ...pullup, loadMode: 'assisted' }, 20, 80)).toBe(60);
  });

  it('does not estimate a max for timed holds or crunches', () => {
    expect(usesStrengthModel(pullup)).toBe(true);
    expect(usesStrengthModel({ ...pullup, trackingMode: 'seconds' })).toBe(false);
    expect(usesStrengthModel({ ...pullup, bodyweightFactor: 0 })).toBe(false);
  });

  it('turns reps into seconds when a swap changes how the set is counted', () => {
    const reps = { trackingMode: 'reps' } as const;
    const seconds = { trackingMode: 'seconds' } as const;
    expect(convertRepRange(reps, seconds, 12, 15)).toEqual({ repMin: 30, repMax: 45 });
    expect(convertRepRange(seconds, reps, 30, 45)).toEqual({ repMin: 10, repMax: 15 });
    expect(convertRepRange(reps, reps, 8, 10)).toEqual({ repMin: 8, repMax: 10 });
  });
});
