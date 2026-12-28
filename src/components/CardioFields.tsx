import { useApp } from '../context/AppContext';
import { cardioControl, estimateMaxHr, zonePulse } from '../engine/cardio';
import { t, tf } from '../i18n/translations';
import type { AerobicZone, CardioSettings, Exercise } from '../types/domain';
import { Stepper } from './ui';

const round = (n: number) => Math.round(n * 10) / 10;

/** What is set on the machine: incline and speed on a treadmill, a level on other machines. */
export function CardioFields({
  exercise,
  value,
  onChange,
  big = false,
}: {
  exercise: Exercise;
  value: CardioSettings;
  onChange: (patch: Partial<CardioSettings>) => void;
  big?: boolean;
}) {
  const { lang } = useApp();
  const control = cardioControl(exercise);
  if (control === 'none') return null;
  if (control === 'level') {
    const level = value.level ?? 0;
    return (
      <Stepper big={big} label={t(lang, 'stepLevel')} value={level} onStep={(d) => onChange({ level: Math.max(1, level + d) })} onType={(n) => onChange({ level: round(n) })} />
    );
  }
  const incline = value.inclinePct ?? 0;
  const speed = value.speedKmh ?? 0;
  return (
    <>
      <Stepper big={big} label={t(lang, 'stepIncline')} value={incline} onStep={(d) => onChange({ inclinePct: Math.min(40, Math.max(0, round(incline + d * 0.5))) })} onType={(n) => onChange({ inclinePct: Math.min(40, round(n)) })} />
      <Stepper big={big} label={t(lang, 'stepSpeed')} value={speed} onStep={(d) => onChange({ speedKmh: Math.max(0, round((speed || 5) + d * 0.1)) })} onType={(n) => onChange({ speedKmh: Math.min(30, round(n)) })} />
    </>
  );
}

/** "Easy. You can talk in full sentences. Pulse about 110 to 128." */
export function EffortHint({ zone }: { zone: AerobicZone }) {
  const { lang, profile } = useApp();
  const [a, b] = zonePulse(zone, estimateMaxHr(profile.birthYear));
  return (
    <p className="text-sm text-slate-300">
      <span className="font-bold text-emerald-300">{t(lang, `zone_${zone}`)}.</span> {t(lang, `talk_${zone}`)}{' '}
      {tf(lang, 'pulseRange', { a, b })}
    </p>
  );
}
