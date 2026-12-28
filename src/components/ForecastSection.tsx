import { useMemo, useState } from 'react';
import { CalendarClock, Check } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { ForecastDay } from '../engine/forecast';
import { calendarDaysBetween } from '../engine/harmonizer';
import { exactWeight, isPerSideExercise } from '../engine/load';
import { t, tf } from '../i18n/translations';
import type { AppLanguage, PrescribedExercisePlan } from '../types/domain';
import { settingsText } from './cardioText';
import { Chevron, Section } from './ui';

/** "Today", "Tomorrow", then "Wed 30/12". */
export function dayName(iso: string, lang: AppLanguage): string {
  const days = calendarDaysBetween(new Date().toISOString(), iso);
  if (days === 0) return t(lang, 'dayToday');
  if (days === 1) return t(lang, 'dayTomorrow');
  const d = new Date(iso);
  return `${d.toLocaleDateString(lang, { weekday: 'short' })} ${d.getDate()}/${d.getMonth() + 1}`;
}

export function ForecastSection({ days }: { days: ForecastDay[] }) {
  const { db, version, lang } = useApp();
  const [openDay, setOpenDay] = useState<string | null>(null);
  /** Weights of the last time, to show what goes up or down. */
  const lastWeight = useMemo(() => {
    const last = new Map<string, number>();
    for (const [id, sets] of db.getLatestSetsByExercise()) last.set(id, Math.max(...sets.map((s) => s.actualWeightKg)));
    return last;
  }, [db, version]);

  return (
    <Section id="plan.next10" title={t(lang, 'next10')} icon={CalendarClock} defaultOpen>
      <p className="text-xs text-slate-400">{t(lang, 'next10Hint')}</p>
      <ol className="space-y-1.5">
        {days.map((day) => {
          const open = openDay === day.dateIso;
          const { plan } = day;
          const row = (
            <>
              <span className="w-[5.5em] shrink-0 text-xs text-slate-400">{dayName(day.dateIso, lang)}</span>
              <span className="flex-1 min-w-0">
                <span className={`block text-sm font-semibold ${plan ? 'text-slate-100' : 'text-slate-400'}`} dir="auto">
                  {day.done ? day.done.title : plan ? day.slot?.label : t(lang, 'dayRest')}
                </span>
                {plan && (
                  <span className="block text-xs text-slate-400">
                    {tf(lang, 'aboutMin', { n: plan.estimatedTotalMin })}
                    {plan.exercises.length > 1 && <> · {tf(lang, 'nExercises', { n: plan.exercises.length })}</>}
                  </span>
                )}
              </span>
            </>
          );
          if (!plan) {
            return (
              <li key={day.dateIso} className="min-h-[2.75rem] px-3 py-2 flex items-center gap-3">
                {row}
                {day.done && (
                  <span className="flex items-center gap-1 text-xs text-emerald-300">
                    <Check className="w-4 h-4" /> {t(lang, 'dayDone')}
                  </span>
                )}
              </li>
            );
          }
          return (
            <li key={day.dateIso} className={`rounded-xl border ${open ? 'border-slate-700' : 'border-transparent bg-surface-800/50'}`}>
              <button type="button" aria-expanded={open} onClick={() => setOpenDay(open ? null : day.dateIso)} className="w-full min-h-[3.25rem] px-3 py-2 flex items-center gap-3 text-start">
                {row}
                <Chevron open={open} />
              </button>
              {open && (
                <ul className="px-3 pb-3 space-y-2">
                  {plan.exercises.map((e) => (
                    <ForecastExercise key={`${e.slotExerciseId}_${e.exercise.id}`} item={e} lastKg={lastWeight.get(e.exercise.id)} />
                  ))}
                  {plan.aerobicFinisher && (
                    <li className="text-xs text-slate-400">
                      <span className="block text-sm text-slate-200" dir="auto">{plan.aerobicFinisher.exercise.name}</span>
                      <bdi>
                        {[tf(lang, 'nMin', { n: plan.aerobicFinisher.durationMin }), settingsText(plan.aerobicFinisher.cardio, lang)].filter(Boolean).join(' · ')}
                      </bdi>
                    </li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function ForecastExercise({ item, lastKg }: { item: PrescribedExercisePlan; lastKg: number | undefined }) {
  const { profile, lang } = useApp();
  const unit = profile.unitSystem;
  if (item.exercise.category === 'aerobic') {
    const settings = item.cardio ? settingsText(item.cardio, lang) : '';
    return (
      <li className="text-xs text-slate-400">
        <span className="block text-sm text-slate-200" dir="auto">{item.exercise.name}</span>
        <bdi>{[tf(lang, 'nMin', { n: item.prescribedRepMin }), settings].filter(Boolean).join(' · ')}</bdi>
      </li>
    );
  }
  const kg = item.prescribedWeightKg;
  const change = lastKg !== undefined ? exactWeight(kg - lastKg, unit) : 0;
  return (
    <li className="text-xs text-slate-400">
      <span className="block text-sm text-slate-200" dir="auto">{item.exercise.name}</span>
      <bdi>
        {item.prescribedSets} × {item.prescribedRepMin}–{item.prescribedRepMax}
        {item.exercise.trackingMode === 'seconds' && ` ${t(lang, 'secShort')}`}
      </bdi>
      {isPerSideExercise(item.exercise) && ` ${t(lang, 'eachSide')}`}
      {kg > 0 && (
        <>
          {' · '}
          <bdi className="font-semibold text-emerald-300">
            {exactWeight(kg, unit)} {unit}
          </bdi>
        </>
      )}
      {change !== 0 && (
        <bdi className={change > 0 ? ' text-emerald-300' : ' text-amber-300'}>
          {' '}({change > 0 ? '+' : '−'}{Math.abs(change)})
        </bdi>
      )}
      {item.adaptationReasons.slice(0, 2).map((r) => (
        <span key={r} className="block text-slate-500" dir="auto">{r}</span>
      ))}
    </li>
  );
}
