import { describe, expect, it } from 'vitest';
import { estimateBpmFromPpg } from '../components/HeartRateModal';
import { GymDatabase, uid } from '../db/database';
import { getMuscleLabel } from '../types/domain';
import {
  finalizeAndLearnFromWorkout,
  generateWorkoutPlan,
  recalibrateNextSetLive,
} from './adaptive';
import { findEquivalentAlternatives } from './alternatives';
import { rankCycleSlotsForToday, recomputeMuscleFatigueAndVolume } from './harmonizer';
import { computeSetE1rm, roundToEquipmentStep, weightForTargetReps } from './math';
import { computeReadinessCheckin, updateReadinessWeightsOnline } from './readiness';

describe('IronPulse Core SQLite + Adaptive Engine', () => {
  it('initializes SQLite WASM, seeds exercises and 10-day cycle, and round-trips JSON backup', async () => {
    const db = await GymDatabase.createInMemory();
    const exercises = db.listExercises();
    expect(exercises.length).toBeGreaterThanOrEqual(55);

    const { template, slots } = db.getActiveCycleTemplate();
    expect(template.cycleLengthDays).toBe(10);
    expect(slots).toHaveLength(10);
    expect(slots.filter((s) => s.modality === 'strength_heavy')).toHaveLength(3);
    expect(slots.filter((s) => s.modality === 'hypertrophy_high_rep')).toHaveLength(3);
    expect(slots.filter((s) => s.modality === 'aerobic_z2' || s.modality === 'aerobic_hiit')).toHaveLength(3);

    const backup = db.exportJsonBackup();
    db.updateUserProfile({ bodyweightKg: 91.5 });
    expect(db.getUserProfile().bodyweightKg).toBe(91.5);

    db.importJsonBackup(backup);
    expect(db.getUserProfile().bodyweightKg).toBe(78);
  });

  it('computes RIR-adjusted e1RM and calibrates weights across low-rep and high-rep zones', () => {
    const e1rm = computeSetE1rm(100, 5, 2); // 7 effective reps -> ~123.33 kg
    expect(e1rm).toBeCloseTo(123.33, 1);

    const highRep = weightForTargetReps(e1rm, 14, 1, 1.0);
    const lowRep = weightForTargetReps(e1rm, 5, 1.5, 1.0);
    expect(lowRep).toBeGreaterThan(highRep);
    expect(roundToEquipmentStep(lowRep, 2.5)).toBe(102.5);

    // Higher endurance slope alpha yields heavier high-rep prescription
    const highEndurance = weightForTargetReps(e1rm, 14, 1, 1.1);
    expect(highEndurance).toBeGreaterThan(highRep);
  });

  it('learns personal circadian/readiness weights online from performance residuals', async () => {
    const db = await GymDatabase.createInMemory();
    let weights = db.getReadinessWeights();

    const earlyAmBefore = weights.find((w) => w.featureKey === 'time_early_am')!.learnedWeight;
    // Simulate 8 early-AM workouts where user consistently outperforms predictions (+8%)
    for (let i = 0; i < 8; i++) {
      const checkin = computeReadinessCheckin(
        {
          hourOfDay: 6,
          freshness: 3,
          sleep: 3,
          soreness: 3,
          hoursSinceLastWorkout: 48,
          availableMinutes: 60,
        },
        weights,
      );
      weights = updateReadinessWeightsOnline(weights, checkin, 0.08);
    }
    const earlyAmAfter = weights.find((w) => w.featureKey === 'time_early_am')!.learnedWeight;
    expect(earlyAmAfter).toBeGreaterThan(earlyAmBefore);
  });

  it('finds biomechanically equivalent alternatives and translates weights safely', async () => {
    const db = await GymDatabase.createInMemory({ baseline: false });
    const exercises = db.listExercises();
    const bench = exercises.find((e) => e.id === 'ex_bb_bench')!;
    const hotelEquip = db.getGymEquipmentMap('gym_hotel');

    const alts = findEquivalentAlternatives(
      bench,
      exercises,
      hotelEquip,
      db.getExerciseModelStates(),
      100,
      { onlyAvailableInGym: true, targetReps: 8 },
    );

    expect(alts.length).toBeGreaterThan(0);
    // Barbell bench is unavailable in hotel gym; Dumbbell Bench or Cable Press should top the list
    expect(alts[0].isAvailableInGym).toBe(true);
    expect(alts[0].exercise.movementPattern).toBe('horizontal_push');
    expect(alts[0].translatedWeightKg).toBeGreaterThan(0);
    expect(alts[0].weightSource).toBe('converted');
  });

  it('harmonizes 10-day cycle with fatigue decay and heavy-legs vs HIIT interference guardrail', async () => {
    const db = await GymDatabase.createInMemory();
    const { slots } = db.getActiveCycleTemplate();
    const now = new Date('2026-12-26T18:00:00Z');
    const twelveHoursAgo = new Date(now.getTime() - 12 * 3600 * 1000).toISOString();

    // Simulate Heavy Legs workout 12h ago
    const recentWorkouts = [
      {
        id: 'w_legs_recent',
        gymId: 'gym_main',
        cycleSlotId: 'slot_4_s3_legs',
        checkinId: null,
        modality: 'strength_heavy' as const,
        title: 'S3 · Heavy Legs & Core',
        startedAt: twelveHoursAgo,
        finishedAt: twelveHoursAgo,
        durationSec: 3600,
        status: 'completed' as const,
        sessionRpe: 8.5,
        performanceResidual: 0,
        notes: '',
      },
    ];

    const muscleStatesArr = recomputeMuscleFatigueAndVolume(
      db.listExercises(),
      [
        { exerciseId: 'ex_bb_back_squat', completedAt: twelveHoursAgo, rir: 1, hitFailure: false, setType: 'working' },
        { exerciseId: 'ex_bb_back_squat', completedAt: twelveHoursAgo, rir: 1, hitFailure: false, setType: 'working' },
        { exerciseId: 'ex_bb_back_squat', completedAt: twelveHoursAgo, rir: 0, hitFailure: true, setType: 'working' },
        { exerciseId: 'ex_bb_rdl', completedAt: twelveHoursAgo, rir: 1, hitFailure: false, setType: 'working' },
      ],
      now.toISOString(),
    );
    const muscleStates = new Map(muscleStatesArr.map((m) => [m.muscleGroup, m]));
    expect(muscleStates.get('quads')!.acuteFatigue).toBeGreaterThan(0.35);

    const checkin = computeReadinessCheckin(
      {
        timestamp: now.toISOString(),
        hourOfDay: 18,
        freshness: 4,
        sleep: 4,
        soreness: 2,
        hoursSinceLastWorkout: 12,
        availableMinutes: 60,
      },
      db.getReadinessWeights(),
    );

    const ranked = rankCycleSlotsForToday(
      slots,
      recentWorkouts,
      [],
      muscleStates,
      checkin,
      160,
      now.toISOString(),
    );

    const hiitScore = ranked.find((r) => r.slot.modality === 'aerobic_hiit')!;
    expect(hiitScore.interferencePenalty).toBeGreaterThan(0);

    // Legs slot should rank below fresh upper-body / Z2 slots
    const legsRank = ranked.findIndex((r) => r.slot.id === 'slot_4_s3_legs');
    expect(legsRank).toBeGreaterThan(2);
  });

  it('auto-adjusts workout plan for unavailable machines, tight time budgets, live sets, and post-workout learning', async () => {
    const db = await GymDatabase.createInMemory();
    const { slots } = db.getActiveCycleTemplate();
    const pushSlot = slots[0]; // S1 Heavy Push (includes Barbell Bench & Incline Machine)
    const checkin = computeReadinessCheckin(
      {
        hourOfDay: 16,
        freshness: 4,
        sleep: 4,
        soreness: 2,
        hoursSinceLastWorkout: 48,
        availableMinutes: 40, // Tight budget triggers supersetting / trimming
      },
      db.getReadinessWeights(),
    );
    db.saveReadinessCheckin(checkin);

    // Plan in Minimal / Travel Gym (no barbell bench -> auto-swaps!)
    const plan = generateWorkoutPlan({
      slot: pushSlot,
      readiness: checkin,
      allExercises: db.listExercises(),
      gymEquipmentMap: db.getGymEquipmentMap('gym_hotel'),
      exerciseModels: db.getExerciseModelStates(),
      recentHistoryByExercise: new Map(),
      recommendedAerobicFinisherMin: 0,
    });

    expect(plan.exercises[0].wasSubstitutedFrom?.id).toBe('ex_bb_bench');
    expect(plan.exercises.some((e) => e.supersetGroup !== null)).toBe(true);

    // Live intra-workout recalibration on early failure
    const liveDrop = recalibrateNextSetLive({
      completedSet: {
        prescribedWeightKg: 80,
        actualWeightKg: 80,
        actualReps: 3,
        formDegraded: false,
      },
      targetRepMin: 4,
      targetRepMax: 6,
      baseRestSec: 180,
      incrementKg: 2.5,
    });
    expect(liveDrop.nextWeightKg).toBeLessThan(80);
    expect(liveDrop.recommendedRestSec).toBe(225);

    // Complete workout & verify closed-loop learning updates e1RM + muscle fatigue
    const wId = uid('w');
    const weId = uid('we');
    const exId = plan.exercises[0].exercise.id;
    const result = finalizeAndLearnFromWorkout(
      db,
      {
        id: wId,
        gymId: 'gym_hotel',
        cycleSlotId: pushSlot.id,
        checkinId: checkin.id,
        modality: pushSlot.modality,
        title: pushSlot.label,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationSec: 2200,
        status: 'completed',
        sessionRpe: 8,
        performanceResidual: null,
        notes: 'Felt solid',
      },
      [
        {
          id: weId,
          workoutId: wId,
          exerciseId: exId,
          substitutedFromExerciseId: 'ex_bb_bench',
          orderIndex: 0,
          prescribedSets: 3,
          prescribedRepMin: 4,
          prescribedRepMax: 6,
          prescribedWeightKg: 30,
          prescribedRestSec: 180,
          adaptationReasons: [],
          supersetGroup: null,
        },
      ],
      [
        {
          id: uid('set'),
          workoutExerciseId: weId,
          setNumber: 1,
          setType: 'working',
          prescribedWeightKg: 30,
          prescribedReps: 6,
          actualWeightKg: 32,
          actualReps: 6,
          rir: 2,
          hitFailure: false,
          formDegraded: false,
          setDurationSec: 22,
          actualRestSec: 170,
          computedE1rm: 0,
          completedAt: new Date().toISOString(),
        },
      ],
      [],
    );

    expect(result.updatedExercises).toBe(1);
    const learnedModel = db.getExerciseModelStates().get(exId)!;
    expect(learnedModel.currentE1rm).toBeGreaterThan(32); // 32 kg moved 6 times
    expect(db.getMuscleFatigueStates().get('mid_chest')!.effectiveSets10d).toBeGreaterThanOrEqual(1);
    // Verify per-set anatomical muscle breakdown was persisted on the set itself
    const savedDetails = db.getWorkoutDetails(wId);
    expect(savedDetails.sets[0].musclesWorked?.some((m) => m.muscleGroup === 'mid_chest')).toBe(true);
    expect(savedDetails.sets[0].musclesWorked?.some((m) => m.role === 'secondary')).toBe(true);
  });

  it('tracks upper chest vs lower chest separately per set, stores HR logs & language prefs, and estimates PPG BPM accurately', async () => {
    const db = await GymDatabase.createInMemory();
    db.updateUserProfile({ language: 'he', audioCoachEnabled: false });
    expect(db.getUserProfile().language).toBe('he');
    expect(db.getUserProfile().audioCoachEnabled).toBe(false);
    expect(getMuscleLabel('upper_chest', 'he')).toBe('חזה עליון');
    expect(getMuscleLabel('lower_chest', 'he')).toBe('חזה תחתון');

    // Incline press hits upper_chest primary, while dips hit lower_chest primary
    const incline = db.getExerciseById('ex_bb_incline_bench')!;
    const dips = db.getExerciseById('ex_weighted_dip')!;
    expect(incline.muscles.find((m) => m.role === 'primary')?.muscleGroup).toBe('upper_chest');
    expect(dips.muscles.some((m) => m.role === 'primary' && m.muscleGroup === 'lower_chest')).toBe(true);

    // Save camera PPG heart rate log
    db.saveHeartRateLog({ workoutId: null, bpm: 132, confidence: 0.91, method: 'camera_ppg', context: 'mid_workout' });
    expect(db.listHeartRateLogs(5)[0].bpm).toBe(132);

    // Verify PPG peak detector on a synthetic 90 BPM (1.5 Hz) pulsatile red-channel signal at 30 fps
    const syntheticSamples = Array.from({ length: 240 }, (_, i) => {
      const tMs = i * (1000 / 30);
      const tSec = tMs / 1000;
      const red = 180 + 8 * Math.sin(2 * Math.PI * 1.5 * tSec) + 0.3 * tSec;
      return { t: tMs, r: red };
    });
    const ppg = estimateBpmFromPpg(syntheticSamples);
    expect(ppg.bpm).not.toBeNull();
    expect(Math.abs((ppg.bpm ?? 0) - 90)).toBeLessThanOrEqual(3);
  });
});
