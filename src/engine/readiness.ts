import type {
  MuscleGroup,
  ReadinessCheckin,
  ReadinessModelWeight,
  TimeBucket,
} from '../types/domain';
import { clamp, getTimeBucket } from './math';
import { uid } from './uid';

export interface ReadinessInput {
  timestamp?: string;
  hourOfDay?: number;
  freshness: number; // 1..5
  sleep: number; // 1..5
  soreness: number; // 1..5 (1 = fresh, 5 = very sore)
  soreMuscles?: MuscleGroup[];
  hoursSinceLastWorkout: number;
  availableMinutes: number;
  focusOverride?: string | null;
}

export function extractReadinessFeatures(input: {
  freshness: number;
  sleep: number;
  soreness: number;
  timeBucket: TimeBucket;
  hoursSinceLastWorkout: number;
}): Record<string, number> {
  return {
    freshness_norm: (clamp(input.freshness, 1, 5) - 3) / 2, // -1 .. +1
    sleep_norm: (clamp(input.sleep, 1, 5) - 3) / 2, // -1 .. +1
    soreness_norm: (clamp(input.soreness, 1, 5) - 3) / 2, // -1 .. +1
    time_early_am: input.timeBucket === 'early_am' ? 1 : 0,
    time_midday: input.timeBucket === 'midday' ? 1 : 0,
    time_afternoon: input.timeBucket === 'afternoon' ? 1 : 0,
    time_evening: input.timeBucket === 'evening' ? 1 : 0,
    short_recovery_20h: input.hoursSinceLastWorkout < 20 ? 1 : 0,
    long_gap_6d: input.hoursSinceLastWorkout > 144 ? 1 : 0,
  };
}

/**
 * Computes effective weight via Bayesian shrinkage between sports-science prior
 * and personally learned coefficient: weight shifts smoothly toward learned
 * behavior as sampleCount grows (50/50 at 10 sessions, ~75% personal at 30).
 */
export function getEffectiveWeight(w: ReadinessModelWeight): number {
  const shrinkage = w.sampleCount / (w.sampleCount + 10);
  return (1 - shrinkage) * w.priorWeight + shrinkage * w.learnedWeight;
}

export function computeReadinessCheckin(
  input: ReadinessInput,
  modelWeights: ReadinessModelWeight[],
): ReadinessCheckin {
  const now = input.timestamp ? new Date(input.timestamp) : new Date();
  const hourOfDay = input.hourOfDay ?? now.getHours();
  const timeBucket = getTimeBucket(hourOfDay);

  const features = extractReadinessFeatures({
    freshness: input.freshness,
    sleep: input.sleep,
    soreness: input.soreness,
    timeBucket,
    hoursSinceLastWorkout: input.hoursSinceLastWorkout,
  });

  const weightMap = new Map(modelWeights.map((w) => [w.featureKey, w]));

  let delta = 0;
  const explanation: string[] = [];

  for (const [key, val] of Object.entries(features)) {
    if (Math.abs(val) < 1e-6) continue;
    const mw = weightMap.get(key);
    const effW = mw ? getEffectiveWeight(mw) : 0;
    const contrib = effW * val;
    delta += contrib;

    if (Math.abs(contrib) >= 0.008) {
      const pct = `${contrib >= 0 ? '+' : ''}${(contrib * 100).toFixed(1)}%`;
      const labelMap: Record<string, string> = {
        freshness_norm: `Freshness ${input.freshness}/5`,
        sleep_norm: `Sleep ${input.sleep}/5`,
        soreness_norm: `Soreness ${input.soreness}/5`,
        time_early_am: 'Early AM session',
        time_midday: 'Midday window',
        time_afternoon: 'Afternoon peak',
        time_evening: 'Evening session',
        short_recovery_20h: `<20h since last workout`,
        long_gap_6d: `>6d gap (re-acclimation)`,
      };
      explanation.push(`${labelMap[key] ?? key}: ${pct}`);
    }
  }

  const computedMultiplier = Number(clamp(1.0 + delta, 0.82, 1.06).toFixed(3));
  if (explanation.length === 0) {
    explanation.push('Baseline readiness (100%)');
  }

  return {
    id: uid('chk'),
    timestamp: now.toISOString(),
    hourOfDay,
    timeBucket,
    freshness: clamp(input.freshness, 1, 5),
    sleep: clamp(input.sleep, 1, 5),
    soreness: clamp(input.soreness, 1, 5),
    soreMuscles: input.soreMuscles ?? [],
    hoursSinceLastWorkout: Math.max(0, input.hoursSinceLastWorkout),
    availableMinutes: clamp(input.availableMinutes, 15, 180),
    focusOverride: input.focusOverride ?? null,
    computedMultiplier,
    explanation,
  };
}

/**
 * Online regularized least-squares update after a completed workout.
 * performanceResidual is (actualSessionPerformance / expectedSessionPerformance) - 1,
 * clipped to [-0.15, +0.15] so outlier sessions don't destabilize weights.
 */
export function updateReadinessWeightsOnline(
  weights: ReadinessModelWeight[],
  checkin: ReadinessCheckin,
  rawPerformanceResidual: number,
): ReadinessModelWeight[] {
  const residual = clamp(rawPerformanceResidual, -0.15, 0.15);
  const features = extractReadinessFeatures({
    freshness: checkin.freshness,
    sleep: checkin.sleep,
    soreness: checkin.soreness,
    timeBucket: checkin.timeBucket,
    hoursSinceLastWorkout: checkin.hoursSinceLastWorkout,
  });

  // Predict current learned delta
  const weightMap = new Map(weights.map((w) => [w.featureKey, w]));
  let predictedDelta = 0;
  let normSq = 0;
  for (const [k, v] of Object.entries(features)) {
    const mw = weightMap.get(k);
    if (mw) {
      predictedDelta += mw.learnedWeight * v;
    }
    normSq += v * v;
  }

  // Target total delta is (computedMultiplier - 1) + residual
  const targetDelta = clamp(checkin.computedMultiplier - 1.0 + residual, -0.18, 0.08);
  const error = targetDelta - predictedDelta;
  const lr = 0.18 / Math.max(1, normSq);
  const l2Pull = 0.04; // Gentle regularization toward sports-science prior
  const now = new Date().toISOString();

  return weights.map((w) => {
    const x = features[w.featureKey] ?? 0;
    if (Math.abs(x) < 1e-6) return w;
    const rawNext = w.learnedWeight + lr * error * x - l2Pull * (w.learnedWeight - w.priorWeight);
    const bounded = clamp(rawNext, -0.12, 0.12);
    const nextSamples = w.sampleCount + 1;
    const nextVar = Math.max(0.005, w.variance * 0.94 + Math.abs(error) * 0.06);
    return {
      ...w,
      learnedWeight: Number(bounded.toFixed(4)),
      sampleCount: nextSamples,
      variance: Number(nextVar.toFixed(4)),
      updatedAt: now,
    };
  });
}

export function describeLearnedInsights(weights: ReadinessModelWeight[]): string[] {
  const insights: string[] = [];
  const totalSamples = weights.reduce((m, w) => Math.max(m, w.sampleCount), 0);
  if (totalSamples < 3) {
    return [
      'Using sports-science readiness priors. Log 3+ workouts to start personalizing your circadian & recovery curve.',
    ];
  }

  const timeKeys: [string, string][] = [
    ['time_early_am', 'Early Morning (5–9 AM)'],
    ['time_midday', 'Midday (9 AM–2 PM)'],
    ['time_afternoon', 'Afternoon (2–7 PM)'],
    ['time_evening', 'Evening (7 PM+)'],
  ];
  const scoredTimes = timeKeys
    .map(([k, label]) => {
      const w = weights.find((x) => x.featureKey === k);
      return { label, val: w ? getEffectiveWeight(w) : 0, n: w?.sampleCount ?? 0 };
    })
    .sort((a, b) => b.val - a.val);

  const best = scoredTimes[0];
  const worst = scoredTimes[scoredTimes.length - 1];
  if (best && worst && best.val - worst.val >= 0.015) {
    insights.push(
      `Peak training window: ${best.label} (${best.val >= 0 ? '+' : ''}${(best.val * 100).toFixed(1)}% vs ${worst.label} ${(worst.val * 100).toFixed(1)}%).`,
    );
  }

  const freshW = weights.find((x) => x.featureKey === 'freshness_norm');
  if (freshW && freshW.sampleCount >= 3) {
    const eff = getEffectiveWeight(freshW);
    insights.push(
      `Freshness sensitivity: ${(eff * 100).toFixed(1)}% load scaling per 2-point shift (${freshW.sampleCount} sessions learned).`,
    );
  }

  const shortRec = weights.find((x) => x.featureKey === 'short_recovery_20h');
  if (shortRec && shortRec.sampleCount >= 2) {
    const eff = getEffectiveWeight(shortRec);
    insights.push(
      `Back-to-back sessions (<20h rest): ${(eff * 100).toFixed(1)}% auto-adjustment learned.`,
    );
  }

  return insights;
}
