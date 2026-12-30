import { useMemo, useState } from 'react';
import { CalendarClock, Check } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { ForecastDay } from '../engine/forecast';
import { calendarDaysBetween } from '../engine/harmonizer';
import { localDate } from '../engine/trainingLog';
import { t, tf } from '../i18n/translations';
import type { AppLanguage, GeneratedWorkoutPlan } from '../types/domain';
import { settingsText } from './cardioText';
import { Chevron, Section } from './ui';
import { PrescriptionText, WorkoutEditor } from './WorkoutEditor';

/** "Today", "Tomorrow", then "Wed 30/12". */
export function dayName(iso: string, lang: AppLanguage): string {
  const days = calendarDaysBetween(new Date().toISOString(), iso);
  if (days === 0) return t(lang, 'dayToday');
  if (days === 1) return t(lang, 'dayTomorrow');
  const d = new Date(iso);
  return `${d.toLocaleDateString(lang, { weekday: 'short' })} ${d.getDate()}/${d.getMonth() + 1}`;
}

export function ForecastSection({ days }: { days: ForecastDay[] }) {
  const { db, version, lang, activePlan, workoutSaved, updateToday } = useApp();
  const running = activePlan !== null && !workoutSaved;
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
        {days.map((day, i) => {
          // Not the full time: that is a new one after every change, which would close the day
          const date = localDate(day.dateIso);
          const open = openDay === date;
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
                    {plan !== day.planned && <span className="text-sky-300"> · {t(lang, 'dayChanged')}</span>}
                  </span>
                )}
              </span>
            </>
          );
          if (!plan) {
            return (
              <li key={date} className="min-h-[2.75rem] px-3 py-2 flex items-center gap-3">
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
            <li key={date} className={`rounded-xl border ${open ? 'border-slate-700' : 'border-transparent bg-surface-800/50'}`}>
              <button type="button" aria-expanded={open} onClick={() => setOpenDay(open ? null : date)} className="w-full min-h-[3.25rem] px-3 py-2 flex items-center gap-3 text-start">
                {row}
                <Chevron open={open} />
              </button>
              {open && (
                <div className="px-1.5 pb-3">
                  {day.slot && day.planned && day.isNext && !(running && i === 0) ? (
                    <WorkoutEditor
                      key={day.slot.id}
                      slot={day.slot}
                      plan={plan}
                      planned={day.planned}
                      hint={t(lang, 'dayEditHint')}
                      lastWeight={lastWeight}
                      // Today's day is only pinned when it is changed, as on the Today screen
                      onChange={i === 0 ? () => updateToday({ slotId: day.slot!.id }) : undefined}
                    />
                  ) : (
                    <DayAsPlanned plan={plan} lastWeight={lastWeight} hint={t(lang, running && i === 0 ? 'dayRunningHint' : 'dayLaterHint')} />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

/** A day that cannot be changed: under way, or further off than the next time it comes up. */
function DayAsPlanned({ plan, lastWeight, hint }: { plan: GeneratedWorkoutPlan; lastWeight: Map<string, number>; hint: string }) {
  const { lang } = useApp();
  const finisher = plan.aerobicFinisher;
  return (
    <ul className="px-1.5 space-y-2 text-xs text-slate-400">
      <li>{hint}</li>
      {plan.exercises.map((e) => (
        <li key={`${e.slotExerciseId}_${e.exercise.id}`}>
          <span className="block text-sm text-slate-200" dir="auto">{e.exercise.name}</span>
          <PrescriptionText item={e} lastKg={lastWeight.get(e.exercise.id)} />
        </li>
      ))}
      {finisher && (
        <li>
          <span className="block text-sm text-slate-200" dir="auto">{finisher.exercise.name}</span>
          <bdi>{[tf(lang, 'nMin', { n: finisher.durationMin }), settingsText(finisher.cardio, lang)].filter(Boolean).join(' · ')}</bdi>
        </li>
      )}
    </ul>
  );
}
