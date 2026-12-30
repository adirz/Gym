import { useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Dumbbell,
  MapPin,
  Play,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { generateWorkoutPlan } from '../engine/adaptive';
import { freeSlot, withExercises } from '../engine/editPlan';
import { getModalityLabel, t, tf } from '../i18n/translations';
import { getMuscleLabel, type MuscleGroup, type SlotModality } from '../types/domain';
import { dayName } from './ForecastSection';
import { ScoreCard } from './ScoreCard';
import { TimeSplit } from './TimeSplit';
import { useForecast, useTodayPlan } from './useTodayPlan';
import { chip, mainButton, quietButton, Section } from './ui';
import { WorkoutEditor } from './WorkoutEditor';

export const MODALITY_STYLES: Record<SlotModality, string> = {
  strength_heavy: 'text-amber-300',
  hypertrophy_high_rep: 'text-sky-300',
  aerobic_z2: 'text-emerald-300',
  aerobic_hiit: 'text-rose-300',
  rest: 'text-slate-300',
};

const SORE_CHOICES: MuscleGroup[] = [
  'upper_chest', 'mid_chest', 'lower_chest', 'lats', 'quads', 'hamstrings', 'glutes', 'lower_back',
  'front_delts', 'biceps', 'triceps', 'calves', 'abs', 'obliques',
];

const TIME_PRESETS = [30, 45, 60, 75, 90];
/** Enough time for one more exercise. */
const WORTH_FILLING_MIN = 10;

export function TodayView() {
  const {
    db, lang, gyms, activeGymId, setActiveGymId, startWorkoutFromPlan, setActiveTab,
    activePlan, workoutSaved, today, updateToday,
  } = useApp();
  const todayPlan = useTodayPlan();
  const { planContext, readiness, rankedSlots, selected, planned, plan, recentWorkouts, doneToday } = todayPlan;
  const days = useForecast(todayPlan);
  const { freshness, sleep, soreness, soreMuscles, availableMinutes, focusOverride } = today;
  const [showWhy, setShowWhy] = useState(false);

  const items = plan.exercises;
  const isRest = selected.slot.modality === 'rest' && items.length === 0;

  const chooseDay = (slotId: string | null) => updateToday({ slotId });

  const start = (free: boolean) => {
    db.saveReadinessCheckin(readiness);
    startWorkoutFromPlan(
      free ? withExercises(generateWorkoutPlan(planContext(freeSlot(t(lang, 'emptyWorkoutTitle')), readiness)), []) : plan,
    );
  };

  const readinessPct = Math.round(readiness.computedMultiplier * 100);
  const lifts = items.some((x) => x.exercise.category !== 'aerobic');
  const freeMin = lifts ? availableMinutes - plan.estimatedTotalMin : 0;
  const inProgress = activePlan !== null && !workoutSaved;
  const nextDay = days.slice(1).find((d) => d.plan);
  // As the plan goes on from the suggested day, because a list of days is read as a calendar
  const inPlanOrder = [...rankedSlots].sort((a, b) => a.slot.slotOrder - b.slot.slotOrder);
  const suggestedAt = inPlanOrder.indexOf(rankedSlots[0]);
  const comingSlots = [...inPlanOrder.slice(suggestedAt), ...inPlanOrder.slice(0, suggestedAt)];
  const nextTraining = rankedSlots.find((r) => r.slot.modality !== 'rest');

  return (
    <div className="space-y-3 pb-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-white">{t(lang, 'todayTitle')}</h1>
        <label className="min-w-0 flex items-center gap-1.5 text-xs text-slate-400">
          <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
          <select
            value={activeGymId}
            onChange={(e) => setActiveGymId(e.target.value)}
            className="min-w-0 max-w-[11rem] truncate bg-transparent py-2 text-slate-200 focus:outline-none"
            aria-label={t(lang, 'gym')}
          >
            {gyms.map((g) => (
              <option key={g.id} value={g.id} className="bg-surface-900">
                {g.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {inProgress ? (
        <div className="bg-surface-900 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
          <div>
            <div className="text-xs text-slate-400">{t(lang, 'workoutRunning')}</div>
            <h2 className="text-lg font-bold text-white">{activePlan.slot.label}</h2>
          </div>
          <button type="button" onClick={() => setActiveTab('workout')} className={mainButton}>
            <Play className="w-5 h-5 fill-current" /> {t(lang, 'continueWorkout')}
          </button>
        </div>
      ) : (
        <>
          {doneToday && nextDay?.slot && (
            <p className="px-2 text-sm text-slate-300 flex items-start gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
              <span dir="auto">
                {tf(lang, 'doneTodayNext', { a: doneToday.title, d: dayName(nextDay.dateIso, lang), b: nextDay.slot.label })}
              </span>
            </p>
          )}

          {/* Start */}
          <div className="bg-surface-900 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
            <div>
              <div className={`text-xs font-semibold ${MODALITY_STYLES[selected.slot.modality]}`}>
                {getModalityLabel(selected.slot.modality, lang)}
              </div>
              <h2 className="text-xl font-bold text-white" dir="auto">{selected.slot.label}</h2>
              {isRest ? (
                <p className="text-sm text-slate-400 mt-1">{t(lang, 'activeRestDesc')}</p>
              ) : (
                <p className="text-sm text-slate-400">
                  {tf(lang, 'aboutMin', { n: plan.estimatedTotalMin })}
                  {items.length > 1 && <> · {tf(lang, 'nExercises', { n: items.length })}</>}
                </p>
              )}
              {!isRest && items.length > 0 && <TimeSplit time={plan.time} workouts={items.find((x) => x.pace)?.pace?.workouts ?? 0} />}
              {freeMin >= WORTH_FILLING_MIN && (
                <p className="text-xs text-slate-300 mt-0.5">{tf(lang, 'timeLeftOver', { n: freeMin })}</p>
              )}
              {plan.estimatedTotalMin > availableMinutes + 5 && (
                <p className="text-xs text-amber-300 mt-0.5">{tf(lang, 'overBudget', { n: availableMinutes })}</p>
              )}
            </div>
            {!isRest && (
              <button type="button" disabled={items.length === 0} onClick={() => start(false)} className={mainButton}>
                <Play className="w-5 h-5 fill-current" /> {t(lang, 'quickStart')}
              </button>
            )}
            {isRest && nextTraining && (
              <button type="button" onClick={() => chooseDay(nextTraining.slot.id)} className={`${quietButton} w-full`}>
                <span dir="auto">{tf(lang, 'trainAnyway', { name: nextTraining.slot.label })}</span>
              </button>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => start(true)} className={`${quietButton} flex-1`}>
                <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'emptyWorkout')}
              </button>
              {(selected.reasons.length > 0 || plan.harmonizerNotes.length > 0) && (
                <button type="button" onClick={() => setShowWhy((v) => !v)} aria-expanded={showWhy} className={`${quietButton} flex-1`}>
                  {t(lang, 'whyThis')}
                </button>
              )}
            </div>
            {showWhy && (
              <ul className="space-y-1 text-xs text-slate-300 list-disc ps-4">
                {[...selected.reasons, ...plan.harmonizerNotes, ...readiness.explanation].map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
          </div>

          {/* What can be set before starting */}
          <Section id="today.time" title={t(lang, 'plannedWorkoutTime')} summary={tf(lang, 'nMin', { n: availableMinutes })} icon={Clock}>
            <div className="flex flex-wrap gap-1.5">
              {TIME_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={availableMinutes === m}
                  onClick={() => updateToday({ availableMinutes: m })}
                  className={`${chip(availableMinutes === m)} flex-1`}
                >
                  {m}
                </button>
              ))}
            </div>
            <input
              type="range"
              min={20}
              max={110}
              step={5}
              value={availableMinutes}
              onChange={(e) => updateToday({ availableMinutes: Number(e.target.value) })}
              aria-label={t(lang, 'plannedWorkoutTime')}
              className="w-full accent-emerald-500"
            />
          </Section>

          {/* The workout itself, editable in place */}
          {!isRest && (
            <section aria-label={t(lang, 'workoutList')} className="bg-surface-900 border border-slate-800 rounded-2xl px-2.5 py-3">
              <WorkoutEditor
                key={selected.slot.id}
                slot={selected.slot}
                plan={plan}
                planned={planned}
                hint={t(lang, 'editHint')}
                // The first change pins this day, so that another suggestion cannot take its place
                onChange={() => chooseDay(selected.slot.id)}
              />
            </section>
          )}

          <Section id="today.feel" title={t(lang, 'howYouFeel')} summary={`${readinessPct}% ${t(lang, 'readiness')}`} icon={SlidersHorizontal}>
            <RatingRow label={t(lang, 'refreshed')} value={freshness} onChange={(v) => updateToday({ freshness: v })} low={t(lang, 'drained')} high={t(lang, 'charged')} />
            <RatingRow label={t(lang, 'sleepQuality')} value={sleep} onChange={(v) => updateToday({ sleep: v })} low={t(lang, 'poor')} high={t(lang, 'deep')} />
            <RatingRow label={t(lang, 'bodySoreness')} value={soreness} onChange={(v) => updateToday({ soreness: v })} low={t(lang, 'fresh')} high={t(lang, 'beatUp')} invertColor />
            {soreness >= 3 && (
              <div className="space-y-1.5">
                <div className="text-xs text-slate-300">{t(lang, 'sorePrompt')}</div>
                <div className="flex flex-wrap gap-1.5">
                  {SORE_CHOICES.map((mg) => {
                    const on = soreMuscles.includes(mg);
                    return (
                      <button
                        key={mg}
                        type="button"
                        aria-pressed={on}
                        onClick={() => updateToday({ soreMuscles: on ? soreMuscles.filter((x) => x !== mg) : [...soreMuscles, mg] })}
                        className={chip(on)}
                      >
                        {getMuscleLabel(mg, lang)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </Section>

          <Section
            id="today.day"
            title={t(lang, 'cyclePicks')}
            summary={selected === rankedSlots[0] ? t(lang, 'bestFit') : selected.slot.label}
            icon={CalendarDays}
          >
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-4 px-4" role="group" aria-label={t(lang, 'todayFocus')}>
              {[
                { value: null, label: t(lang, 'focusAuto') },
                { value: 'strength', label: t(lang, 'focusStrength') },
                { value: 'hypertrophy', label: t(lang, 'focusHypertrophy') },
                { value: 'aerobics', label: t(lang, 'focusAerobics') },
                { value: 'chest', label: getMuscleLabel('mid_chest', lang) },
                { value: 'lats', label: getMuscleLabel('lats', lang) },
                { value: 'quads', label: getMuscleLabel('quads', lang) },
                { value: 'abs', label: getMuscleLabel('abs', lang) },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  aria-pressed={focusOverride === o.value}
                  onClick={() => {
                    updateToday({ focusOverride: o.value });
                    chooseDay(null);
                  }}
                  className={chip(focusOverride === o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              {comingSlots.map((r, i) => {
                const on = r === selected;
                return (
                  <button
                    key={r.slot.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => chooseDay(r.slot.id)}
                    className={`w-full min-h-[3rem] px-3 py-2 rounded-xl border text-start ${
                      on ? 'bg-emerald-500/10 border-emerald-500/50' : 'bg-surface-800/60 border-transparent'
                    }`}
                  >
                    <span className="block text-sm font-semibold text-white" dir="auto">{r.slot.label}</span>
                    <span className="block text-xs text-slate-400">
                      {i === 0 && <span className="text-emerald-300">{t(lang, 'bestFit')} · </span>}
                      {r.daysSinceLastDone === null
                        ? t(lang, 'freshSlot')
                        : Math.round(r.daysSinceLastDone) === 1
                          ? t(lang, 'dayAgo')
                          : tf(lang, 'daysAgo', { n: Math.round(r.daysSinceLastDone) })}
                    </span>
                  </button>
                );
              })}
            </div>
          </Section>
        </>
      )}

      <ScoreCard />

      {recentWorkouts.length === 0 && !inProgress && (
        <p className="px-2 text-xs text-slate-400 flex items-start gap-2">
          <Dumbbell className="w-4 h-4 text-emerald-400 shrink-0" /> {t(lang, 'firstWorkoutTip')}
        </p>
      )}
    </div>
  );
}

function RatingRow({
  label,
  value,
  onChange,
  low,
  high,
  invertColor = false,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  low: string;
  high: string;
  invertColor?: boolean;
}) {
  return (
    <div role="group" aria-label={label}>
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <span className="text-sm text-slate-200">{label}</span>
        <span className="text-2xs text-slate-500">
          1 {low} · 5 {high}
        </span>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => {
          const bad = invertColor ? n >= 4 : n <= 2;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={value === n}
              onClick={() => onChange(n)}
              className={`min-h-[2.5rem] rounded-xl text-sm font-bold border ${
                value === n
                  ? bad
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-emerald-500 text-slate-950 border-emerald-400'
                  : 'bg-surface-800 text-slate-300 border-slate-700'
              }`}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}
