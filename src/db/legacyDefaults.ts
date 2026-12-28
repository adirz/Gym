/**
 * The lifting days as shipped with schema v1: [exerciseId, sets, repMin, repMax].
 * The v2 migration swaps in the rebalanced plan only where a day still matches this list exactly,
 * so days the user edited are never overwritten.
 */
export const V1_DEFAULT_SLOT_EXERCISES: Record<string, [string, number, number, number][]> = {
  slot_1_s1_push: [
    ['ex_bb_bench', 4, 4, 6],
    ['ex_bb_ohp', 4, 4, 6],
    ['ex_mach_incline_press', 3, 6, 8],
    ['ex_weighted_dip', 3, 6, 8],
    ['ex_cable_lat_raise', 3, 10, 12],
  ],
  slot_2_s2_pull: [
    ['ex_pullup', 4, 4, 6],
    ['ex_bb_row', 4, 5, 7],
    ['ex_chest_supported_row', 3, 6, 8],
    ['ex_reverse_pec_deck', 3, 10, 12],
    ['ex_ez_bar_curl', 3, 6, 8],
  ],
  slot_4_s3_legs: [
    ['ex_bb_back_squat', 4, 4, 6],
    ['ex_bb_rdl', 4, 5, 7],
    ['ex_leg_press', 3, 6, 8],
    ['ex_standing_calf_raise', 3, 8, 10],
    ['ex_cable_crunch', 3, 8, 12],
  ],
  slot_6_h1_push: [
    ['ex_db_incline_press', 4, 10, 14],
    ['ex_mach_chest_press_pin', 3, 12, 15],
    ['ex_pec_deck', 3, 12, 15],
    ['ex_db_lat_raise', 4, 12, 16],
    ['ex_cable_pushdown', 3, 12, 15],
  ],
  slot_7_h2_pull: [
    ['ex_lat_pulldown', 4, 10, 14],
    ['ex_seated_cable_row', 4, 10, 14],
    ['ex_straight_arm_pulldown', 3, 12, 15],
    ['ex_cable_face_pull', 3, 12, 16],
    ['ex_db_incline_curl', 3, 10, 14],
  ],
  slot_9_h3_legs: [
    ['ex_hack_squat', 4, 10, 14],
    ['ex_seated_leg_curl', 4, 10, 15],
    ['ex_bulgarian_split_squat', 3, 10, 12],
    ['ex_leg_extension', 3, 12, 15],
    ['ex_seated_calf_raise', 3, 12, 16],
    ['ex_hanging_leg_raise', 3, 10, 15],
  ],
};

/** Day names of version 2 that spoke of "Zone 2", with what they are called now. */
export const RENAMED_DAYS: Record<string, string> = {
  'A1 · Zone 2 Aerobic Base': 'A1 · Easy Cardio',
  'A3 · Active Recovery / Z2': 'A3 · Light Recovery Cardio',
  'Zone 2 Cardio': 'Easy Cardio',
};
