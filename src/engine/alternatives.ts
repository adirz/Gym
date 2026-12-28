import type {
  AlternativeCandidate,
  Exercise,
  ExerciseModelState,
  GymEquipment,
  MovementPattern,
  UnitSystem,
} from '../types/domain';
import { fromSystemLoad, resolveLoadSetup, roundToLoadable, toSystemLoad, usesStrengthModel } from './load';
import { weightForTargetReps } from './math';

const RELATED_PATTERNS: Partial<Record<MovementPattern, MovementPattern[]>> = {
  horizontal_push: ['incline_push'],
  incline_push: ['horizontal_push', 'vertical_push'],
  vertical_push: ['incline_push', 'lateral_raise'],
  horizontal_pull: ['vertical_pull', 'rear_delt'],
  vertical_pull: ['horizontal_pull'],
  knee_dominant: ['quad_isolation', 'glute_isolation'],
  hip_hinge: ['hamstring_isolation', 'glute_isolation'],
  quad_isolation: ['knee_dominant'],
  hamstring_isolation: ['hip_hinge'],
  glute_isolation: ['hip_hinge', 'knee_dominant'],
  aerobic_low_impact: ['aerobic_full_body', 'aerobic_high_impact'],
  aerobic_full_body: ['aerobic_low_impact', 'aerobic_high_impact'],
  aerobic_high_impact: ['aerobic_low_impact', 'aerobic_full_body'],
};

function muscleCosineSimilarity(a: Exercise, b: Exercise): number {
  const mapA = new Map(a.muscles.map((m) => [m.muscleGroup, m.activationWeight]));
  const mapB = new Map(b.muscles.map((m) => [m.muscleGroup, m.activationWeight]));
  const keys = new Set([...mapA.keys(), ...mapB.keys()]);

  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const k of keys) {
    const va = mapA.get(k) ?? 0;
    const vb = mapB.get(k) ?? 0;
    dot += va * vb;
    magA += va * va;
    magB += vb * vb;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function computeBiomechanicalSimilarity(a: Exercise, b: Exercise): number {
  if (a.category !== b.category) return 0;

  let patternScore = 0;
  if (a.movementPattern === b.movementPattern) {
    patternScore = 1.0;
  } else if (RELATED_PATTERNS[a.movementPattern]?.includes(b.movementPattern)) {
    patternScore = 0.55;
  }

  const muscleSim = muscleCosineSimilarity(a, b);
  const stabilitySim = 1 - Math.abs(a.stabilityTier - b.stabilityTier) / 3;
  const profileSim = a.resistanceProfile === b.resistanceProfile ? 1.0 : 0.6;

  return Number(
    (0.35 * patternScore + 0.35 * muscleSim + 0.15 * stabilitySim + 0.15 * profileSim).toFixed(3),
  );
}

export function findEquivalentAlternatives(
  source: Exercise,
  allExercises: Exercise[],
  gymEquipmentMap: Map<string, GymEquipment>,
  exerciseModels: Map<string, ExerciseModelState>,
  sourcePrescribedWeightKg: number,
  options: {
    onlyAvailableInGym?: boolean;
    targetReps?: number;
    targetRir?: number;
    limit?: number;
    bodyweightKg?: number;
    unitSystem?: UnitSystem;
  } = {},
): AlternativeCandidate[] {
  const { onlyAvailableInGym = true, targetReps = 8, targetRir = 2, limit = 6, bodyweightKg = 78, unitSystem = 'kg' } = options;

  const candidates: AlternativeCandidate[] = [];
  const sourceSystemKg = usesStrengthModel(source)
    ? toSystemLoad(source, sourcePrescribedWeightKg, bodyweightKg)
    : 0;

  for (const cand of allExercises) {
    if (cand.id === source.id) continue;
    if (cand.category !== source.category) continue;

    const eq = gymEquipmentMap.get(cand.id);
    const isAvailableInGym = eq ? eq.isAvailable : true;
    if (onlyAvailableInGym && !isAvailableInGym) continue;

    const similarityScore = computeBiomechanicalSimilarity(source, cand);
    if (similarityScore < 0.45) continue;

    const reasons: string[] = [];
    if (cand.movementPattern === source.movementPattern) {
      reasons.push(`Exact movement match (${cand.movementPattern.replace(/_/g, ' ')})`);
    } else {
      reasons.push(`Related pattern (${cand.movementPattern.replace(/_/g, ' ')})`);
    }

    const muscleOverlap = Math.round(muscleCosineSimilarity(source, cand) * 100);
    reasons.push(`${muscleOverlap}% muscle overlap`);

    let translatedWeightKg = 0;
    let weightSource: 'history' | 'converted' = 'converted';

    if (usesStrengthModel(cand)) {
      const candModel = exerciseModels.get(cand.id);
      const setup = resolveLoadSetup(cand, eq, unitSystem);
      const loadable = (systemKg: number) => roundToLoadable(fromSystemLoad(cand, systemKg, bodyweightKg), setup);
      if (candModel && candModel.currentE1rm > 0) {
        translatedWeightKg = loadable(
          weightForTargetReps(candModel.currentE1rm, targetReps, targetRir, candModel.enduranceSlopeAlpha),
        );
        weightSource = 'history';
        reasons.push('Load calibrated from your history');
      } else if (sourceSystemKg > 0 && source.conversionFactor > 0) {
        // Convert load biomechanically with a conservative 0.90 first-time margin
        translatedWeightKg = loadable((sourceSystemKg / source.conversionFactor) * cand.conversionFactor * 0.9);
        weightSource = 'converted';
        reasons.push('Converted load (-10% first-time margin)');
      }
    }

    if (isAvailableInGym) {
      reasons.push('Available at active gym');
    }

    candidates.push({
      exercise: cand,
      similarityScore,
      isAvailableInGym,
      translatedWeightKg,
      weightSource,
      reasons,
    });
  }

  return candidates
    .sort((a, b) => {
      if (a.isAvailableInGym !== b.isAvailableInGym) return a.isAvailableInGym ? -1 : 1;
      return b.similarityScore - a.similarityScore;
    })
    .slice(0, limit);
}
