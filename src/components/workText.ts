import { bySet, exactWeight } from '../engine/load';
import { t } from '../i18n/translations';
import type { AppLanguage, Side, UnitSystem } from '../types/domain';

export interface TextFormat {
  /** Timed holds count seconds. */
  timed: boolean;
  unit: UnitSystem;
  lang: AppLanguage;
}

/** Keeps "85 kg × 5" in its own reading order inside a Hebrew sentence. */
export const isolate = (text: string): string => `\u2068${text}\u2069`;

/** "80 kg × 8, 8, 7", without a weight "12 reps" or "45 s" */
function line(weightKg: number, reps: (number | string)[], { timed, unit, lang }: TextFormat): string {
  const amounts = reps.map((n) => (timed ? `${n} ${t(lang, 'secShort')}` : String(n))).join(', ');
  if (weightKg > 0) return `${exactWeight(weightKg, unit)} ${unit} × ${amounts}`;
  return timed ? amounts : `${amounts} ${t(lang, 'reps')}`;
}

export const workText = (weightKg: number, reps: number, format: TextFormat): string => line(weightKg, [reps], format);

/** Sets in a row with the same weight share it: "85 kg × 5, 5 · 87.5 kg × 4". Left and right: "12/11, 12/12" */
export function resultText(
  sets: { setNumber: number; side?: Side | null; actualWeightKg: number; actualReps: number }[],
  format: TextFormat,
): string {
  const groups: { kg: number; reps: string[] }[] = [];
  for (const { kg, sets: same } of bySet(sets)) {
    const reps = same.map((s) => s.actualReps).join('/');
    const last = groups[groups.length - 1];
    if (last && last.kg === kg) last.reps.push(reps);
    else groups.push({ kg, reps: [reps] });
  }
  return groups.map((g) => line(g.kg, g.reps, format)).join(' · ');
}
