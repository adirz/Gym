import type { PulseVerdict } from '../engine/cardio';
import { t, tf } from '../i18n/translations';
import type { AppLanguage, CardioSettings, HeartRateLog } from '../types/domain';

/** "12% · 5.5 km/h" */
export function settingsText(s: CardioSettings, lang: AppLanguage): string {
  return [
    s.inclinePct !== null ? `${s.inclinePct}%` : null,
    s.speedKmh !== null ? `${s.speedKmh} ${lang === 'he' ? 'קמ״ש' : 'km/h'}` : null,
    s.level !== null ? `${t(lang, 'stepLevel')} ${s.level}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The moment of a pulse check in words. */
export function pulseMoment(
  p: Pick<HeartRateLog, 'context' | 'secondsAfterSet' | 'setNumber'>,
  exerciseName: string | undefined,
  lang: AppLanguage,
): string | null {
  if (p.context === 'cardio') return exerciseName ? tf(lang, 'pulseDuring', { ex: exerciseName }) : null;
  if (p.context === 'pre_workout') return t(lang, 'pulseBefore');
  if (p.secondsAfterSet == null || p.setNumber == null) return null;
  return tf(lang, 'pulseAfter', { s: p.secondsAfterSet, n: p.setNumber, ex: exerciseName ?? '' });
}

export const VERDICT_COLOR: Record<PulseVerdict, string> = {
  recovered: 'text-emerald-300',
  too_early: 'text-slate-300',
  still_high: 'text-amber-300',
  during_cardio: 'text-slate-300',
  no_moment: 'text-slate-300',
};
