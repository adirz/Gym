import type { BaselineSet } from '../types/domain';
import type { StartingPoint } from './startingPoint';

/** Made-up numbers that show the format. The tests use them too. */

/** `rir` is how many more reps would have been possible. */
const sets = (rir: number, ...pairs: [weightKg: number, reps: number][]): BaselineSet[] =>
  pairs.map(([weightKg, reps]) => ({ weightKg, reps, rir }));

const example: StartingPoint = {
  log: {
    // Push
    ex_bb_bench: sets(1, [60, 8], [60, 8], [60, 7]),
    ex_db_bench: sets(1, [20, 12], [20, 12], [20, 11]),
    ex_db_incline_press: sets(1, [18, 12], [18, 11], [18, 10]),
    ex_db_ohp: sets(1, [14, 12], [14, 10], [14, 10]),
    ex_db_lat_raise: sets(1, [8, 15], [8, 15], [8, 14]),
    ex_tricep_dip: sets(1, [0, 10], [0, 9], [0, 8]),
    ex_ez_skullcrusher: sets(1, [25, 12], [25, 12], [25, 11]),
    // Pull
    ex_pullup: sets(1, [0, 8], [0, 7], [0, 6]),
    ex_lat_pulldown: sets(1, [55, 12], [55, 11], [55, 10]),
    ex_seated_cable_row: sets(1, [50, 12], [50, 12], [50, 12]),
    ex_bb_curl: sets(1, [25, 12], [25, 11], [25, 10]),
    ex_hammer_curl: sets(1, [12, 12], [12, 12], [12, 11]),
    // Legs
    ex_lever_squat: sets(1, [90, 12], [90, 12], [90, 11]),
    ex_hip_thrust: sets(1, [100, 12], [100, 12], [100, 12]),
    ex_leg_extension: sets(1, [50, 12], [50, 12], [50, 12]),
    ex_lying_leg_curl: sets(1, [40, 12], [40, 12], [40, 11]),
    // Core
    ex_plank: sets(1, [0, 45], [0, 45], [0, 45]),
    ex_crunch: sets(1, [0, 20], [0, 20], [0, 20]),
  },
  estimates: {
    ex_bb_rdl: sets(3, [50, 8]),
    ex_cable_crunch: sets(2, [25, 12]),
    ex_pallof_press: sets(2, [10, 12]),
  },
  equipment: {
    ex_bb_bench: { baseWeightKg: 20, baseConfirmed: true },
    ex_lever_squat: { baseWeightKg: 30 },
    ex_leg_extension: { baseWeightKg: 5, incrementKg: 5 },
  },
  dumbbellStepKg: 2,
  cardioSettings: {},
};

export default example;
