import type { GymDatabase } from '../db/database';
import type {
  AerobicLog,
  CycleSlot,
  Exercise,
  ExerciseModelState,
  GeneratedWorkoutPlan,
  GymEquipment,
  Pace,
  PrescribedExercisePlan,
  ReadinessCheckin,
  StrengthBaseline,
  UnitSystem,
  Workout,
  WorkoutExercise,
  WorkoutSet,
  MovementPattern,
} from '../types/domain';
import { findEquivalentAlternatives } from './alternatives';
import { estimateMaxHr, suggestCardio } from './cardio';
import {
  EASY_RIR_MARGIN,
  inferEffort,
  learnFromWorkout,
  targetRirFor,
  transferFromRelated,
  type PredictionNote,
  type WorkoutResult,
} from './learning';
import {
  convertRepRange,
  fromSystemLoad,
  isCoreExercise,
  isIsolationExercise,
  resolveLoadSetup,
  roundToLoadable,
  stepLoad,
  toSystemLoad,
  usesStrengthModel,
  type LoadSetup,
} from './load';
import { clamp, repsAtWeight, weightForTargetReps } from './math';
import { defaultSecPerRep, estimateExerciseSec, supersetSavingSec, totalSec as sumParts, workoutTime } from './pace';
import { updateReadinessWeightsOnline } from './readiness';
import { MAX_SETS_TO_FILL } from './volumeTargets';

/** Extra sets are for normal and good days. */
const FILL_FROM_READINESS = 0.93;

/** The part of a past set that planning needs; both app history and the baseline log fit it. */
interface PastSet {
  /** Weight moved, i.e. including bodyweight for pull-ups and dips. */
  systemKg: number;
  addedKg: number;
  reps: number;
  rir: number;
  hitFailure: boolean;
  formDegraded: boolean;
}

/** The load most sets were done with (heavier one on a tie), so a lighter back-off set does not drag it down. */
function mainLoadSets(sets: PastSet[]): PastSet[] {
  const groups = new Map<number, PastSet[]>();
  for (const s of sets) {
    const key = Math.round(s.systemKg * 100);
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length || b[0] - a[0])[0]?.[1] ?? [];
}

const kgText = (kg: number) => `${Math.round(kg * 100) / 100}kg`;

/** Load for a lift with no data of its own, taken from the most cautious related lift. */
function estimateFromRelatedLifts(
  target: Exercise,
  allExercises: Exercise[],
  exerciseModels: Map<string, ExerciseModelState>,
): { e1rm: number; from: Exercise } | null {
  if (target.conversionFactor <= 0) return null;
  let best: { e1rm: number; from: Exercise } | null = null;
  for (const other of allExercises) {
    if (other.id === target.id || other.movementPattern !== target.movementPattern) continue;
    if (!usesStrengthModel(other) || other.conversionFactor <= 0) continue;
    const model = exerciseModels.get(other.id);
    if (!model || model.currentE1rm <= 0 || model.baselineSource === 'estimate') continue;
    const e1rm = (model.currentE1rm / other.conversionFactor) * target.conversionFactor * 0.9;
    if (!best || e1rm < best.e1rm) best = { e1rm, from: other };
  }
  return best;
}

/** Share of bodyweight a beginner moves, by movement, for lifts nothing is known about. */
const STARTER_SHARE: Partial<Record<MovementPattern, number>> = {
  knee_dominant: 0.65, hip_hinge: 0.65, horizontal_push: 0.5, horizontal_pull: 0.5, vertical_pull: 0.5,
  incline_push: 0.4, vertical_push: 0.35, lateral_raise: 0.07, rear_delt: 0.07,
};

/**
 * Generates an auto-adjusted workout plan for a chosen cycle slot:
 * - Substitutes unavailable machines automatically via biomechanical similarity
 * - Applies double-progression + personal endurance slope + daily readiness multiplier
 * - Starts from the user's own log (baseline) until a lift has been done in the app
 * - Only prescribes weights that can be loaded: bar or machine + whole plate steps
 * - Compresses sets or pairs supersets if user's availableMinutes is tight
 * - Optionally attaches easy cardio at the end to keep the cardio total up
 * - Keeps its own suggestion next to every exercise, so that a later change by the user can be
 *   compared with it
 */
export function generateWorkoutPlan(params: {
  slot: CycleSlot;
  readiness: ReadinessCheckin;
  allExercises: Exercise[];
  gymEquipmentMap: Map<string, GymEquipment>;
  exerciseModels: Map<string, ExerciseModelState>;
  recentHistoryByExercise: Map<string, WorkoutSet[]>;
  baselines?: Map<string, StrengthBaseline>;
  recommendedAerobicFinisherMin?: number;
  bodyweightKg?: number;
  unitSystem?: UnitSystem;
  /** How fast this user gets through a workout. */
  pace?: Pace;
  /** How wrong the last predictions were, to correct lifts not trained since. */
  predictionNotes?: PredictionNote[];
  /** Exercises whose pulse was still high after the rest last time. */
  slowRecovery?: Set<string>;
  /** Last session on each cardio machine. */
  lastCardio?: Map<string, AerobicLog>;
  maxHr?: number;
  /** Exercises of the plan that may get another set when there is time left. */
  roomForSets?: Set<string>;
}): GeneratedWorkoutPlan {
  const {
    slot,
    readiness,
    allExercises,
    gymEquipmentMap,
    exerciseModels,
    recentHistoryByExercise,
    baselines,
    recommendedAerobicFinisherMin = 0,
    bodyweightKg = 78,
    unitSystem = 'kg',
    pace,
    predictionNotes = [],
    slowRecovery,
    lastCardio,
    roomForSets,
    maxHr = estimateMaxHr(null),
  } = params;

  const exById = new Map(allExercises.map((e) => [e.id, e]));
  const plans: PrescribedExercisePlan[] = [];
  const harmonizerNotes: string[] = [];

  if (readiness.computedMultiplier < 0.93) {
    harmonizerNotes.push(
      `Readiness is ${Math.round(readiness.computedMultiplier * 100)}%: protecting main lift quality while trimming accessory volume.`,
    );
  }

  for (const se of slot.exercises) {
    const originalEx = exById.get(se.exerciseId);
    if (!originalEx) continue;

    let activeEx = originalEx;
    let wasSubstitutedFrom: Exercise | undefined;
    const reasons: string[] = [];

    // Check active gym availability; auto-swap if missing
    const eq = gymEquipmentMap.get(activeEx.id);
    if (eq && !eq.isAvailable) {
      const alts = findEquivalentAlternatives(
        originalEx,
        allExercises,
        gymEquipmentMap,
        exerciseModels,
        0,
        { onlyAvailableInGym: true, targetReps: se.repMin, limit: 1, bodyweightKg, unitSystem },
      );
      if (alts.length > 0) {
        activeEx = alts[0].exercise;
        wasSubstitutedFrom = originalEx;
        reasons.push(`Auto-swapped (unavailable here) -> ${Math.round(alts[0].similarityScore * 100)}% match`);
      }
    }

    const setup = resolveLoadSetup(activeEx, gymEquipmentMap.get(activeEx.id), unitSystem);
    const model = exerciseModels.get(activeEx.id);
    const { repMin, repMax } = convertRepRange(originalEx, activeEx, se.repMin, se.repMax);

    // Aerobic slot exercise
    if (activeEx.category === 'aerobic') {
      const targetMin = Math.min(
        slot.aerobicTargetMin || 30,
        Math.max(15, readiness.availableMinutes - 5),
      );
      const { plan: cardio, reason } = suggestCardio({
        exercise: activeEx,
        zone: slot.modality === 'aerobic_hiit' ? 'Z4' : 'Z2',
        durationMin: targetMin,
        last: lastCardio?.get(activeEx.id),
        maxHr,
      });
      const item = {
        exercise: activeEx,
        slotExerciseId: se.id,
        isPrimaryLift: true,
        prescribedSets: 1,
        prescribedRepMin: targetMin,
        prescribedRepMax: targetMin,
        goalReps: targetMin,
        prescribedWeightKg: 0,
        prescribedRestSec: 0,
        adaptationReasons: [...reasons, ...(reason ? [reason] : [])],
        supersetGroup: null,
        suggested: { sets: 1, repMin: targetMin, repMax: targetMin, goalReps: targetMin, weightKg: 0, cardio },
        cardio,
        wasSubstitutedFrom,
      };
      plans.push({ ...item, estimatedDurationSec: estimateExerciseSec(item) });
      continue;
    }

    // Strength / High-Rep prescription
    const appSets = (recentHistoryByExercise.get(activeEx.id) ?? []).filter(
      (x) => x.setType === 'working' && x.actualReps > 0,
    );
    const baseline = appSets.length === 0 ? baselines?.get(activeEx.id) : undefined;
    const lastSets: PastSet[] =
      appSets.length > 0
        ? appSets.map((x) => ({
            systemKg: toSystemLoad(activeEx, x.actualWeightKg, x.bodyweightKg || bodyweightKg),
            addedKg: x.actualWeightKg,
            reps: x.actualReps,
            rir: x.rir,
            hitFailure: x.hitFailure,
            formDegraded: x.formDegraded,
          }))
        : // An estimate only sets the strength model below; it is not a session to progress from.
          (baseline?.source === 'log' ? baseline.sets : []).map((x) => ({
            systemKg: toSystemLoad(activeEx, x.weightKg, bodyweightKg),
            addedKg: x.weightKg,
            reps: x.reps,
            rir: x.rir,
            hitFailure: false,
            formDegraded: false,
          }));

    let prescribedSets = se.defaultSets;
    const isCore = isCoreExercise(activeEx);
    const targetRepMid = Math.round((repMin + repMax) / 2);
    const targetRir = targetRirFor(slot.modality);
    let prescribedRestSec = se.isPrimaryLift
      ? slot.defaultRestSec
      : Math.max(60, Math.round(slot.defaultRestSec * 0.72));
    if (isCore) prescribedRestSec = Math.min(prescribedRestSec, 60);
    else if (isIsolationExercise(activeEx)) prescribedRestSec = Math.min(prescribedRestSec, 90);

    if (slowRecovery?.has(activeEx.id)) {
      prescribedRestSec += 15;
      reasons.push('+15s rest (pulse was still high after the rest last time)');
    }
    if (baseline) {
      reasons.push(baseline.source === 'log' ? 'Set from your own log' : 'Cautious first guess, not in your log');
    }

    let prescribedWeightKg = 0;
    let targetMin = repMin;
    let targetMax = repMax;
    let goalReps = targetRepMid;

    if (!usesStrengthModel(activeEx)) {
      // Holds and bodyweight core work: progress by time or reps first, by added weight second.
      const unit = activeEx.trackingMode === 'seconds' ? 's' : ' reps';
      if (lastSets.length > 0) {
        prescribedWeightKg = Math.max(...lastSets.map((x) => x.addedKg));
        const jump = activeEx.trackingMode === 'seconds' ? 5 : 1;
        const worst = Math.min(...lastSets.map((x) => x.reps));
        const best = Math.max(...lastSets.map((x) => x.reps));
        const cleanTop = worst >= repMax && lastSets.every((x) => !x.hitFailure && !x.formDegraded);
        if (cleanTop && activeEx.trackingMode === 'reps' && setup.stepKg > 0) {
          prescribedWeightKg = roundToLoadable(prescribedWeightKg + setup.stepKg, setup);
          goalReps = repMin;
          reasons.push(`+${setup.stepKg}kg (hit ${repMax} reps on every set)`);
        } else if (cleanTop) {
          const cap = activeEx.trackingMode === 'seconds' ? 90 : 40;
          targetMin = Math.min(worst, cap);
          targetMax = targetMin + (activeEx.trackingMode === 'seconds' ? 10 : 5);
          goalReps = Math.min(targetMax, worst + jump);
          reasons.push(`Longer target: you already hold ${worst}${unit} on every set`);
        } else {
          goalReps = clamp(worst + jump, repMin, repMax);
          reasons.push(`Last best ${best}${unit}: aim for ${repMin}–${repMax}${unit} on every set`);
        }
      } else {
        goalReps = repMin;
        reasons.push(`First time: stop with 1–2${unit === 's' ? ' good seconds' : ' good reps'} left`);
      }
    } else {
      // Double progression & e1RM load prescription, all in moved weight
      let systemKg = 0;
      const stepKg = setup.stepKg || 2.5;
      /** What the user can lift once, as far as the app knows. */
      let e1rm = model?.currentE1rm ?? 0;
      /** Set when the weight stays: then the aim is one more rep than last time. */
      let repsLastTime: number | null = null;

      if (lastSets.length > 0) {
        const main = mainLoadSets(lastSets);
        const mainKg = main[0].systemKg;
        const clean = main.every((x) => !x.hitFailure && !x.formDegraded);
        const allHitTop = clean && main.every((x) => x.reps >= repMax && x.rir >= 1);
        const wasEasy = clean && main.every((x) => x.reps >= repMin && x.rir >= targetRir + EASY_RIR_MARGIN);
        const failedLow = main.some((x) => x.reps < repMin && x.hitFailure);
        const missedAll = main.every((x) => x.reps < repMin && x.hitFailure);
        const avgReps = lastSets.reduce((sum, x) => sum + x.reps, 0) / lastSets.length;
        const targetFromModel =
          model && model.currentE1rm > 0
            ? weightForTargetReps(model.currentE1rm, targetRepMid, targetRir, model.enduranceSlopeAlpha)
            : 0;

        if (main.some((x) => x.formDegraded)) {
          systemKg = mainKg * 0.95;
          reasons.push('Form got sloppy at this weight -> -5% for clean reps');
        } else if (Math.abs(avgReps - targetRepMid) >= 4 && targetFromModel > 0) {
          // Last time was in another rep zone (e.g. a high-rep day): recalculate for this one,
          // but never contradict what the sets themselves showed.
          systemKg = targetFromModel;
          const tooHeavy = main.some((x) => x.reps < repMin && x.rir <= 1.5);
          if (tooHeavy) systemKg = Math.min(systemKg, mainKg - stepKg);
          else if (allHitTop) {
            const surplus = Math.min(...main.map((x) => x.reps)) - repMax;
            systemKg = Math.max(systemKg, surplus >= 3 ? mainKg + stepKg : mainKg);
          }
          reasons.push(`Worked out from your strength for ${repMin}–${repMax} reps`);
        } else if (wasEasy) {
          // Too light last time: at least one step, more when the estimate allows it, 10% at most
          systemKg = Math.max(mainKg + stepKg, Math.min(targetFromModel, mainKg * 1.1));
          reasons.push(`+${kgText(systemKg - mainKg)}: last time was easier than planned`);
        } else if (allHitTop) {
          systemKg = mainKg + stepKg;
          reasons.push(`+${kgText(stepKg)} progression (hit ${repMax} reps cleanly)`);
        } else if (missedAll) {
          systemKg = mainKg - stepKg;
          reasons.push(`-${kgText(stepKg)}: every set ended below ${repMin} reps`);
        } else if (failedLow && (model?.consecutiveFailures ?? 0) >= 2) {
          systemKg = mainKg * 0.95;
          reasons.push('2× missed target -> -5% micro-deload');
        } else {
          systemKg = mainKg;
          repsLastTime = Math.min(...main.map((x) => x.reps));
          reasons.push(`Same weight, one more rep per set toward ${repMax}`);
        }
      } else if (model && model.currentE1rm > 0) {
        systemKg = weightForTargetReps(model.currentE1rm, targetRepMid, targetRir, model.enduranceSlopeAlpha);
        if (!baseline) reasons.push(`Worked out from your strength (about ${Math.round(model.currentE1rm)}kg for one rep)`);
      } else {
        const related = estimateFromRelatedLifts(activeEx, allExercises, exerciseModels);
        if (related) {
          e1rm = related.e1rm;
          systemKg = weightForTargetReps(related.e1rm, targetRepMid, targetRir);
          reasons.push(`First time: estimated from your ${related.from.name}, -10% to be safe`);
        } else {
          // Friendly starter estimate based on bodyweight & equipment type
          systemKg = bodyweightKg * (STARTER_SHARE[activeEx.movementPattern] ?? 0.22) * activeEx.conversionFactor;
          reasons.push('Starter estimate — adjusts automatically after Set 1');
        }
      }

      const loadable = (moved: number) => roundToLoadable(fromSystemLoad(activeEx, moved, bodyweightKg), setup);

      // What a recent workout taught about lifts like this one
      const transfer = transferFromRelated(
        activeEx,
        appSets.length > 0 ? (model?.lastPerformedAt ?? null) : null,
        model?.baselineSource,
        predictionNotes,
        exById,
      );
      if (transfer.share !== 0) {
        const before = loadable(systemKg);
        systemKg *= 1 + transfer.share;
        e1rm *= 1 + transfer.share;
        const change = loadable(systemKg) - before;
        if (change !== 0 && transfer.from) {
          const easier = transfer.share > 0;
          reasons.push(
            `${change > 0 ? '+' : '-'}${kgText(Math.abs(change))}: ${transfer.from.name} was ${easier ? 'easier' : 'harder'} than predicted`,
          );
        }
      }

      // Daily readiness. A good day may add one step at most, and only on a lift the app has seen
      // before: the first session of a lift should not start above a tested weight.
      const multiplier =
        appSets.length > 0 ? readiness.computedMultiplier : Math.min(1, readiness.computedMultiplier);
      const readinessAdjusted = Math.min(systemKg * multiplier, systemKg + stepKg);
      prescribedWeightKg = loadable(readinessAdjusted);

      if (Math.abs(multiplier - 1.0) >= 0.025) {
        const pct = Math.round((multiplier - 1.0) * 100);
        reasons.push(`Readiness ${pct > 0 ? '+' : ''}${pct}%`);
      }

      const moved = toSystemLoad(activeEx, prescribedWeightKg, bodyweightKg);
      goalReps =
        repsLastTime !== null
          ? clamp(repsLastTime + 1, repMin, repMax)
          : e1rm > 0
            ? repsAtWeight(e1rm * Math.min(1, multiplier), moved, targetRir, repMin, repMax, model?.enduranceSlopeAlpha)
            : targetRepMid;
    }

    // Volume trim for low readiness on accessories
    if (readiness.computedMultiplier < 0.91 && !se.isPrimaryLift && prescribedSets > 2) {
      prescribedSets -= 1;
      reasons.push('-1 set (low readiness volume trim)');
    }

    // Extra soreness guard on specific sore muscles
    const hitsSoreMuscle = activeEx.muscles.some(
      (m) => m.role === 'primary' && readiness.soreMuscles.includes(m.muscleGroup),
    );
    if (hitsSoreMuscle) {
      prescribedSets = Math.max(2, prescribedSets - 1);
      reasons.push('Sore target muscle: -1 set');
    }

    const item = {
      exercise: activeEx,
      slotExerciseId: se.id,
      isPrimaryLift: se.isPrimaryLift,
      prescribedSets,
      prescribedRepMin: targetMin,
      prescribedRepMax: targetMax,
      goalReps,
      prescribedWeightKg,
      prescribedRestSec,
      adaptationReasons: reasons.slice(0, 4),
      supersetGroup: null,
      suggested: {
        sets: prescribedSets,
        repMin: targetMin,
        repMax: targetMax,
        goalReps,
        weightKg: prescribedWeightKg,
      },
      secPerRep: defaultSecPerRep(activeEx, repMax),
      pace,
      wasSubstitutedFrom,
    };
    plans.push({ ...item, estimatedDurationSec: estimateExerciseSec(item) });
  }

  if (plans.some((p) => p.adaptationReasons.some((r) => r.startsWith('Readiness +')))) {
    harmonizerNotes.push(
      `High readiness (${Math.round(readiness.computedMultiplier * 100)}%): nudging top targets slightly upward.`,
    );
  }

  // Time-budget compression if estimated time exceeds user's availableMinutes
  const budgetSec = readiness.availableMinutes * 60;
  let totalSec = plans.reduce((acc, p) => acc + p.estimatedDurationSec, 0);

  if (totalSec > budgetSec && plans.length > 2) {
    // Pass 1: Pair last two accessory exercises as a superset
    const accessories = plans.filter((p) => !p.isPrimaryLift && p.exercise.category === 'strength');
    if (accessories.length >= 2) {
      const a = accessories[accessories.length - 2];
      const b = accessories[accessories.length - 1];
      a.supersetGroup = 'SS-1';
      b.supersetGroup = 'SS-1';
      const saved = supersetSavingSec(b);
      b.estimatedDurationSec -= saved;
      a.adaptationReasons.push('Paired superset to fit time budget');
      totalSec -= saved;
      harmonizerNotes.push(`Supersetted ${a.exercise.name} + ${b.exercise.name} to fit ${readiness.availableMinutes}m.`);
    }

    // Pass 2: Trim sets if still over budget, last accessory first. Core work goes last of all:
    // it sits at the end of every day, so a plain back-to-front trim would remove abs every time.
    const trimOrder = [
      ...accessories.filter((p) => !isCoreExercise(p.exercise)).reverse(),
      ...accessories.filter((p) => isCoreExercise(p.exercise)).reverse(),
    ];
    for (const p of [...trimOrder, ...trimOrder]) {
      if (totalSec <= budgetSec) break;
      if (p.prescribedSets > 2) {
        const second = p.supersetGroup !== null && plans[plans.indexOf(p) - 1]?.supersetGroup === p.supersetGroup;
        p.prescribedSets -= 1;
        p.suggested = { ...p.suggested, sets: p.prescribedSets };
        const shorter = estimateExerciseSec(p, second);
        totalSec -= p.estimatedDurationSec - shorter;
        p.estimatedDurationSec = shorter;
        p.adaptationReasons.push(`Trimmed to ${p.prescribedSets} sets for ${readiness.availableMinutes}m cap`);
      }
    }
  }

  // Easy cardio after lifting, on upper-body days
  let aerobicFinisher: GeneratedWorkoutPlan['aerobicFinisher'] = null;
  if (
    recommendedAerobicFinisherMin > 0 &&
    slot.modality !== 'aerobic_z2' &&
    slot.modality !== 'aerobic_hiit' &&
    totalSec + recommendedAerobicFinisherMin * 60 <= budgetSec + 300
  ) {
    const cardioEx =
      allExercises.find((e) => e.id === 'ex_treadmill_incline') ??
      allExercises.find((e) => e.category === 'aerobic');
    if (cardioEx) {
      const { plan: cardio, reason } = suggestCardio({
        exercise: cardioEx,
        zone: 'Z2',
        durationMin: recommendedAerobicFinisherMin,
        last: lastCardio?.get(cardioEx.id),
        maxHr,
      });
      aerobicFinisher = {
        exercise: cardioEx,
        zone: 'Z2',
        durationMin: recommendedAerobicFinisherMin,
        reason: reason ?? 'Easy cardio that does not get in the way of lifting',
        cardio,
      };
    }
  }

  // Time that is still left goes to one more set for the exercises that can use it, small ones first
  let spareSec = budgetSec - sumParts(workoutTime(plans, aerobicFinisher));
  if (roomForSets && readiness.computedMultiplier >= FILL_FROM_READINESS) {
    const canGrow = plans.filter(
      (p) =>
        roomForSets.has(p.slotExerciseId) &&
        p.supersetGroup === null &&
        p.prescribedSets < MAX_SETS_TO_FILL &&
        !p.exercise.muscles.some((m) => m.role === 'primary' && readiness.soreMuscles.includes(m.muscleGroup)),
    );
    for (const p of [...canGrow.filter((x) => !x.isPrimaryLift), ...canGrow.filter((x) => x.isPrimaryLift)]) {
      const longer = estimateExerciseSec({ ...p, prescribedSets: p.prescribedSets + 1 });
      const extraSec = longer - p.estimatedDurationSec;
      if (extraSec > spareSec) continue;
      spareSec -= extraSec;
      p.prescribedSets += 1;
      p.suggested = { ...p.suggested, sets: p.prescribedSets };
      p.estimatedDurationSec = longer;
      p.adaptationReasons.push(`+1 set: it fits into your ${readiness.availableMinutes} min`);
    }
  }

  const time = workoutTime(plans, aerobicFinisher);
  return {
    slot,
    readiness,
    exercises: plans,
    aerobicFinisher,
    estimatedTotalMin: Math.max(1, Math.round(sumParts(time) / 60)),
    time,
    harmonizerNotes,
  };
}

/** Id of an exercise that the user added and that is not in the plan. */
export const EXTRA_EXERCISE = 'extra';

/** Prescription for one exercise the user adds or swaps in. */
export function prescribeExtraExercise(
  exercise: Exercise,
  context: Omit<Parameters<typeof generateWorkoutPlan>[0], 'recommendedAerobicFinisherMin'>,
  options: { sets?: number; repMin?: number; repMax?: number } = {},
): PrescribedExercisePlan {
  const heavy = context.slot.modality === 'strength_heavy';
  const [defaultMin, defaultMax] =
    exercise.trackingMode === 'seconds'
      ? [30, 45]
      : isCoreExercise(exercise) || isIsolationExercise(exercise)
        ? [10, 15]
        : heavy
          ? [6, 8]
          : [10, 14];
  // The user picked this exercise, so it is here even if the gym list says otherwise
  const equipment = context.gymEquipmentMap.get(exercise.id);
  const gymEquipmentMap = new Map(context.gymEquipmentMap);
  if (equipment) gymEquipmentMap.set(exercise.id, { ...equipment, isAvailable: true });

  return generateWorkoutPlan({
    ...context,
    gymEquipmentMap,
    slot: {
      ...context.slot,
      exercises: [
        {
          id: EXTRA_EXERCISE,
          slotId: context.slot.id,
          exerciseId: exercise.id,
          orderIndex: 0,
          defaultSets: options.sets ?? 3,
          repMin: options.repMin ?? defaultMin,
          repMax: options.repMax ?? defaultMax,
          isPrimaryLift: false,
        },
      ],
    },
  }).exercises[0];
}

export interface LiveRecalibrationResult {
  nextWeightKg: number;
  /** What to expect in the next set. */
  nextReps: number;
  recommendedRestSec: number;
  message: string | null;
}

/** Reps past the top of the range that call for more weight in the next set. */
const FAR_PAST_RANGE = 2;

/**
 * What the next set should be, from nothing but the weight and reps just done.
 * Without `exercise` and `setup` it falls back to plain increments. It never touches the plan.
 */
export function recalibrateNextSetLive(params: {
  completedSet: Pick<WorkoutSet, 'actualWeightKg' | 'actualReps' | 'prescribedWeightKg' | 'formDegraded'>;
  targetRepMin: number;
  targetRepMax: number;
  baseRestSec: number;
  incrementKg: number;
  exercise?: Exercise;
  setup?: LoadSetup;
  bodyweightKg?: number;
}): LiveRecalibrationResult {
  const { completedSet, targetRepMin, targetRepMax, baseRestSec, incrementKg, exercise, bodyweightKg = 78 } = params;
  const setup: LoadSetup =
    params.setup ?? { mode: 'stack', baseKg: 0, baseStatus: 'confirmed', stepKg: incrementKg };
  const { actualWeightKg: current, actualReps: reps, formDegraded } = completedSet;
  const moved = (kg: number) => (exercise ? toSystemLoad(exercise, kg, bodyweightKg) : kg);
  const same = { nextWeightKg: current, nextReps: reps, recommendedRestSec: baseRestSec, message: null };

  if (exercise?.trackingMode === 'seconds') {
    if (!formDegraded && reps >= targetRepMin) return same;
    return {
      ...same,
      recommendedRestSec: baseRestSec + 20,
      message: `Short of ${targetRepMin}s: +20s rest, then hold clean form again.`,
    };
  }

  const lighter = (fraction: number): number => {
    if (exercise && !usesStrengthModel(exercise)) {
      return current > 0 ? roundToLoadable(current * fraction, setup) : 0;
    }
    const target = exercise ? fromSystemLoad(exercise, moved(current) * fraction, bodyweightKg) : current * fraction;
    const rounded = roundToLoadable(target, setup);
    // Coarse steps can round straight back to the same weight; go one step down instead.
    return exercise?.loadMode === 'assisted'
      ? Math.max(rounded, stepLoad(current, setup, 1))
      : Math.min(rounded, stepLoad(current, setup, -1));
  };
  const nothingToRemove = (kg: number) => moved(kg) >= moved(current);

  if (formDegraded) {
    const next = lighter(0.95);
    return {
      nextWeightKg: next,
      nextReps: Math.max(reps, targetRepMin),
      recommendedRestSec: baseRestSec + 30,
      message: nothingToRemove(next)
        ? 'Form got sloppy: +30s rest, then fewer but clean reps.'
        : `Form got sloppy: ${kgText(next)} next and +30s rest for clean reps.`,
    };
  }

  if (reps < targetRepMin) {
    // Heavier than planned for fewer reps is the user's own choice: leave it alone
    if (moved(current) > moved(completedSet.prescribedWeightKg)) return same;
    const next = lighter(0.93);
    return {
      nextWeightKg: next,
      nextReps: nothingToRemove(next) ? reps : targetRepMin,
      recommendedRestSec: baseRestSec + 45,
      message: nothingToRemove(next)
        ? `Below ${targetRepMin} reps: +45s rest before the next set.`
        : `Below ${targetRepMin} reps: ${kgText(next)} next and +45s rest.`,
    };
  }

  if (reps >= targetRepMax + FAR_PAST_RANGE && setup.stepKg > 0) {
    const harder = exercise?.loadMode === 'assisted' ? -1 : 1;
    let next = stepLoad(current, setup, harder);
    if (reps >= targetRepMax + 3 * FAR_PAST_RANGE) next = stepLoad(next, setup, harder);
    if (next !== current) {
      return {
        nextWeightKg: next,
        nextReps: Math.max(targetRepMin, targetRepMax),
        recommendedRestSec: baseRestSec,
        message: `${reps} reps is well past ${targetRepMax}: ${kgText(next)} next.`,
      };
    }
  }

  return same;
}

/**
 * Post-workout learning loop:
 * 1) Works out the effort of each set from plan, result and how the workout felt
 * 2) Compares the result with the suggestion and updates the strength of every lift
 * 3) Saves the workout with plan, result and prediction error side by side
 * 4) Updates the readiness weights
 */
export function finalizeAndLearnFromWorkout(
  db: GymDatabase,
  workout: Workout,
  workoutExercises: WorkoutExercise[],
  sets: WorkoutSet[],
  aerobicLogs: AerobicLog[],
): {
  performanceResidual: number | null;
  updatedExercises: number;
} {
  const finishedAt = workout.finishedAt ?? new Date().toISOString();
  const bodyweightKg = db.getUserProfile().bodyweightKg;
  const exById = new Map(db.listExercises().map((e) => [e.id, e]));
  const result: WorkoutResult = {
    modality: workout.modality,
    sessionRpe: workout.sessionRpe,
    finishedAt,
    exercises: workoutExercises,
    sets,
  };
  const learned = learnFromWorkout(
    db.getExerciseModelStates(),
    { ...result, sets: inferEffort(result, exById, bodyweightKg) },
    exById,
    bodyweightKg,
  );

  db.saveCompletedWorkoutBundle(
    { ...workout, status: 'completed', finishedAt, performanceResidual: learned.performanceResidual },
    learned.exercises,
    learned.sets,
    aerobicLogs,
  );
  for (const state of learned.states) db.upsertExerciseModelState(state);

  const checkin = workout.checkinId ? db.getCheckinById(workout.checkinId) : null;
  if (checkin && learned.readinessResidual !== null) {
    db.saveReadinessWeights(updateReadinessWeightsOnline(db.getReadinessWeights(), checkin, learned.readinessResidual));
  }

  return { performanceResidual: learned.performanceResidual, updatedExercises: learned.states.length };
}
