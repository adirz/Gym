import { useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  Dumbbell,
  MapPin,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { generateWorkoutPlan, prescribeExtraExercise } from '../engine/adaptive';
import {
  addExercise,
  editExercise,
  freeSlot,
  moveExercise,
  removeExercise,
  swapExercise,
  withExercises,
} from '../engine/editPlan';
import { convertRepRange, exactWeight, isPerSideExercise, stepLoad } from '../engine/load';
import { displayToKg } from '../engine/math';
import { getModalityLabel, t, tf } from '../i18n/translations';
import {
  getMuscleLabel,
  type AlternativeCandidate,
  type Exercise,
  type MuscleGroup,
  type PrescribedExercisePlan,
  type SlotModality,
} from '../types/domain';
import { CardioFields, EffortHint } from './CardioFields';
import { settingsText } from './cardioText';
import { dayName } from './ForecastSection';
import { ExercisePicker } from './ExercisePicker';
import { ExerciseRow, RowActions } from './ExerciseRow';
import { MuscleBreakdownPills } from './ExerciseSchematic';
import { LoadLine, useLoadSetup } from './LoadLine';
import { ScoreCard } from './ScoreCard';
import { SwapExerciseModal } from './SwapExerciseModal';
import { TimeSplit } from './TimeSplit';
import { useForecast, useTodayPlan } from './useTodayPlan';
import { chip, mainButton, MoreButton, quietButton, Section, Stepper, StepperGrid } from './ui';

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

export function TodayView() {
  const {
    db, lang, gyms, activeGymId, setActiveGymId, startWorkoutFromPlan, setActiveTab,
    activePlan, workoutSaved, today, updateToday, refresh,
  } = useApp();
  const todayPlan = useTodayPlan();
  const { planContext, readiness, rankedSlots, selected, plan, edited, recentWorkouts, doneToday } = todayPlan;
  const days = useForecast(todayPlan);
  const { freshness, sleep, soreness, soreMuscles, availableMinutes, focusOverride } = today;
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [swapIndex, setSwapIndex] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [showWhy, setShowWhy] = useState(false);

  const items = plan.exercises;
  const isRest = selected.slot.modality === 'rest' && items.length === 0;

  /** The first change pins this day, so that the list cannot be replaced by another suggestion. */
  const saveItems = (next: PrescribedExercisePlan[]) => updateToday({ slotId: selected.slot.id, exercises: next });
  const chooseDay = (slotId: string | null) => {
    setOpenIndex(null);
    updateToday({ slotId, exercises: null });
  };

  const start = (free: boolean) => {
    db.saveReadinessCheckin(readiness);
    startWorkoutFromPlan(
      free ? withExercises(generateWorkoutPlan(planContext(freeSlot(t(lang, 'emptyWorkoutTitle')), readiness)), []) : plan,
    );
  };

  const handleSwap = (cand: AlternativeCandidate, mode: 'today' | 'permanent', markMissing: boolean) => {
    if (swapIndex === null) return;
    const old = items[swapIndex];
    const range = convertRepRange(old.exercise, cand.exercise, old.prescribedRepMin, old.prescribedRepMax);
    const next = prescribeExtraExercise(cand.exercise, planContext(selected.slot, readiness), range);
    if (cand.translatedWeightKg > 0) {
      // The reps belonged to the other weight, so start at the bottom of the range
      if (cand.translatedWeightKg !== next.prescribedWeightKg) next.goalReps = next.prescribedRepMin;
      next.prescribedWeightKg = cand.translatedWeightKg;
      next.suggested = { ...next.suggested, weightKg: cand.translatedWeightKg, goalReps: next.goalReps };
    }
    if (markMissing) db.setGymEquipmentAvailability(activeGymId, old.exercise.id, false);
    if (mode === 'permanent') db.replaceSlotExercise(old.slotExerciseId, cand.exercise.id);
    saveItems(swapExercise(items, swapIndex, next));
    if (markMissing || mode === 'permanent') refresh();
    setSwapIndex(null);
  };

  const handleAdd = (exercise: Exercise) => {
    saveItems(addExercise(items, prescribeExtraExercise(exercise, planContext(selected.slot, readiness))));
    setAdding(false);
    setOpenIndex(items.length);
  };

  const readinessPct = Math.round(readiness.computedMultiplier * 100);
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

          {/* The workout itself, editable in place */}
          {!isRest && (
            <section className="bg-surface-900 border border-slate-800 rounded-2xl px-2.5 py-3 space-y-1">
              <p className="px-1.5 pb-1 text-xs text-slate-400">{t(lang, 'editHint')}</p>
              {items.map((item, i) => (
                <ExerciseRow
                  key={`${item.slotExerciseId}_${item.exercise.id}`}
                  exercise={item.exercise}
                  badge={item.supersetGroup}
                  summary={<PrescriptionText item={item} />}
                  open={openIndex === i}
                  onToggle={() => setOpenIndex(openIndex === i ? null : i)}
                >
                  <ItemEditor
                    item={item}
                    onEdit={(edit) => saveItems(editExercise(items, i, edit))}
                  />
                  <RowActions
                    isFirst={i === 0}
                    isLast={i === items.length - 1}
                    onSwap={() => setSwapIndex(i)}
                    onMove={(by) => {
                      saveItems(moveExercise(items, i, by));
                      setOpenIndex(i + by);
                    }}
                    onRemove={() => {
                      saveItems(removeExercise(items, i));
                      setOpenIndex(null);
                    }}
                  />
                </ExerciseRow>
              ))}
              {plan.aerobicFinisher && (
                <div className="flex items-center gap-2.5 px-3 py-2.5 text-xs text-slate-400">
                  <Activity className="w-5 h-5 text-emerald-400 shrink-0" />
                  <span>
                    <span className="block text-sm font-semibold text-slate-100">{t(lang, 'harmonizedFinisher')}</span>
                    <bdi>{plan.aerobicFinisher.exercise.name}</bdi> · {tf(lang, 'nMin', { n: plan.aerobicFinisher.durationMin })}
                    {settingsText(plan.aerobicFinisher.cardio, lang) && <> · <bdi>{settingsText(plan.aerobicFinisher.cardio, lang)}</bdi></>}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap gap-2 px-1.5 pt-2">
                <button type="button" onClick={() => setAdding(true)} className={`${quietButton} flex-1`}>
                  <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addExercise')}
                </button>
                {edited && (
                  <button type="button" onClick={() => chooseDay(today.slotId)} className={`${quietButton} flex-1`}>
                    <RotateCcw className="w-4 h-4" /> {t(lang, 'undoEdits')}
                  </button>
                )}
              </div>
            </section>
          )}
        </>
      )}

      <ScoreCard />

      {recentWorkouts.length === 0 && !inProgress && (
        <p className="px-2 text-xs text-slate-400 flex items-start gap-2">
          <Dumbbell className="w-4 h-4 text-emerald-400 shrink-0" /> {t(lang, 'firstWorkoutTip')}
        </p>
      )}

      {swapIndex !== null && items[swapIndex] && (
        <SwapExerciseModal
          sourceExercise={items[swapIndex].exercise}
          sourceWeightKg={items[swapIndex].prescribedWeightKg}
          targetReps={items[swapIndex].prescribedRepMin}
          canSaveToPlan={items[swapIndex].slotExerciseId !== 'extra'}
          onSelect={handleSwap}
          onClose={() => setSwapIndex(null)}
        />
      )}
      {adding && (
        <ExercisePicker
          title={t(lang, 'addExercise')}
          exclude={items.map((x) => x.exercise.id)}
          recommendFor={{ slot: selected.slot, items: items.map((x) => ({ exercise: x.exercise, sets: x.prescribedSets })) }}
          onPick={handleAdd}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

/** "4 × 6–8 · 80 kg" */
function PrescriptionText({ item }: { item: PrescribedExercisePlan }) {
  const { profile, lang } = useApp();
  if (item.exercise.category === 'aerobic') {
    const settings = item.cardio ? settingsText(item.cardio, lang) : '';
    return (
      <>
        {tf(lang, 'nMin', { n: item.prescribedRepMin })}
        {settings && <> · <bdi>{settings}</bdi></>}
      </>
    );
  }
  const seconds = item.exercise.trackingMode === 'seconds';
  return (
    <>
      <bdi>
        {item.prescribedSets} × {item.prescribedRepMin}–{item.prescribedRepMax}
        {seconds && ` ${t(lang, 'secShort')}`}
      </bdi>
      {isPerSideExercise(item.exercise) && ` ${t(lang, 'eachSide')}`}
      {item.prescribedWeightKg > 0 && (
        <>
          {' · '}
          <bdi className="font-semibold text-emerald-300">
            {exactWeight(item.prescribedWeightKg, profile.unitSystem)} {profile.unitSystem}
          </bdi>
        </>
      )}
      {item.wasSubstitutedFrom && <ArrowLeftRight className="inline w-3 h-3 ms-1.5 text-amber-300" />}
    </>
  );
}

function ItemEditor({ item, onEdit }: { item: PrescribedExercisePlan; onEdit: (edit: Parameters<typeof editExercise>[2]) => void }) {
  const { profile, lang } = useApp();
  const setup = useLoadSetup()(item.exercise);
  const [more, setMore] = useState(false);
  const unit = profile.unitSystem;
  const { prescribedSets: sets, prescribedRepMin: min, prescribedRepMax: max, prescribedWeightKg: kg, prescribedRestSec: rest } = item;

  if (item.exercise.category === 'aerobic') {
    const setMinutes = (n: number) => onEdit({ prescribedRepMin: Math.max(5, n), prescribedRepMax: Math.max(5, n) });
    const { cardio } = item;
    return (
      <>
        {cardio && <EffortHint zone={cardio.zone} />}
        <StepperGrid>
          <Stepper label={t(lang, 'stepMinutes')} value={min} onStep={(d) => setMinutes(min + d * 5)} onType={(n) => n >= 1 && setMinutes(Math.round(n))} />
          {cardio && <CardioFields exercise={item.exercise} value={cardio} onChange={(patch) => onEdit({ cardio: { ...cardio, ...patch } })} />}
        </StepperGrid>
        {item.adaptationReasons.map((r) => (
          <p key={r} className="text-xs text-slate-400" dir="auto">{r}</p>
        ))}
      </>
    );
  }

  const seconds = item.exercise.trackingMode === 'seconds';
  const repStep = seconds ? 5 : 1;
  const shiftReps = (d: 1 | -1) => {
    if (min + d * repStep < 1) return;
    onEdit({ prescribedRepMin: min + d * repStep, prescribedRepMax: max + d * repStep });
  };
  return (
    <>
      <StepperGrid>
        <Stepper label={t(lang, 'stepSets')} value={sets} onStep={(d) => onEdit({ prescribedSets: Math.min(12, Math.max(1, sets + d)) })} />
        <Stepper label={t(lang, seconds ? 'stepSeconds' : 'stepReps')} value={`${min}–${max}`} onStep={shiftReps} />
        {setup.mode !== 'none' && setup.stepKg > 0 && (
          <Stepper
            label={t(lang, 'stepWeight')}
            unit={unit}
            value={exactWeight(kg, unit)}
            onStep={(d) => onEdit({ prescribedWeightKg: Math.max(0, stepLoad(kg, setup, d)) })}
            onType={(n) => onEdit({ prescribedWeightKg: displayToKg(n, unit) })}
          />
        )}
        <Stepper label={t(lang, 'stepRest')} value={rest} onStep={(d) => onEdit({ prescribedRestSec: Math.min(600, Math.max(15, rest + d * 15)) })} />
      </StepperGrid>
      <LoadLine exercise={item.exercise} weightKg={kg} />
      <MoreButton open={more} onClick={() => setMore((v) => !v)} />
      {more && (
        <div className="space-y-2 text-xs text-slate-300">
          {item.wasSubstitutedFrom && <p>{tf(lang, 'swapFor', { ex: item.wasSubstitutedFrom.name })}</p>}
          <MuscleBreakdownPills muscles={item.exercise.muscles} lang={lang} />
          {item.adaptationReasons.map((r) => (
            <p key={r} dir="auto">{r}</p>
          ))}
          {item.exercise.instructions && <p dir="auto">{item.exercise.instructions}</p>}
        </div>
      )}
    </>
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
