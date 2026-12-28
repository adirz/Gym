import { exactWeight } from '../engine/load';
import type { PersonalRecord } from '../engine/progress';
import { t, tf } from '../i18n/translations';
import type { AppLanguage, UnitSystem } from '../types/domain';

/** e1RMs are estimates, so whole units are precise enough. */
export const roundWeight = (kg: number, unit: UnitSystem) => `${Math.round(exactWeight(kg, unit))} ${unit}`;

export function recordText(r: PersonalRecord, unit: UnitSystem, lang: AppLanguage): { best: string; before: string } {
  const weight = r.weightKg > 0 ? `${exactWeight(r.weightKg, unit)} ${unit} × ` : '';
  if (r.kind === 'e1rm') {
    return {
      best: `${weight || '× '}${r.reps}`,
      before: `${t(lang, 'recordEst')} ${roundWeight(r.value, unit)}, ${tf(lang, 'recordFrom', { v: roundWeight(r.previous, unit) })}`,
    };
  }
  const amount = (n: number) => (r.kind === 'time' ? `${n} ${t(lang, 'secShort')}` : `${n} ${t(lang, 'reps')}`);
  return { best: `${weight}${amount(r.value)}`, before: tf(lang, 'recordFrom', { v: amount(r.previous) }) };
}
