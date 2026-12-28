import { useMemo, useState } from 'react';
import { Activity, Brain, CalendarDays, Check, Dumbbell, HeartPulse, Plus, Repeat, Target, TrendingUp } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { planDefOf } from '../db/seedPlans';
import { findEquivalentAlternatives } from '../engine/alternatives';
import { actualZone, estimateMaxHr, judgePulse } from '../engine/cardio';
import { getAerobicMinutesInWindow, trainsLegs } from '../engine/harmonizer';
import { formatWeight } from '../engine/math';
import { describeLearnedInsights } from '../engine/readiness';
import { MUSCLE_SET_TARGETS_10D, sumMuscleSets, volumeStatus } from '../engine/volumeTargets';
import { t, tf } from '../i18n/translations';
import {
  ALL_MUSCLE_GROUPS,
  getMuscleLabel,
  type CycleSlot,
  type CycleSlotExercise,
  type CycleTemplate,
  type Exercise,
  type HeartRateLog,
  type UnitSystem,
} from '../types/domain';
import { pulseMoment, settingsText, VERDICT_COLOR } from './cardioText';
import { ExercisePicker } from './ExercisePicker';
import { ExerciseRow, RowActions } from './ExerciseRow';
import { ForecastSection } from './ForecastSection';
import { Chevron, chip, mainButton, quietButton, Section, Sheet, Stepper, StepperGrid } from './ui';
import { useForecast, useTodayPlan } from './useTodayPlan';
import { resultText, workText, type TextFormat } from './workText';

interface Plan {
  template: CycleTemplate;
  slots: CycleSlot[];
}

const isCardio = (slot: CycleSlot) => slot.modality.startsWith('aerobic');
const isLifting = (slot: CycleSlot) => slot.modality !== 'rest' && !isCardio(slot);

export function PlanView() {
  const { db, version, profile, lang, refresh, updateToday } = useApp();
  const [choosing, setChoosing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const plan = useMemo(() => db.getActiveCycleTemplate(), [db, version]);
  const exById = useMemo(() => new Map(db.listExercises().map((e) => [e.id, e])), [db, version]);

  const days = useForecast(useTodayPlan());

  const usePlan = (next: Plan) => {
    const minutes = planDefOf(next.template.id)?.minutes;
    db.setActivePlan(next.template.id);
    updateToday({ slotId: null, exercises: null, focusOverride: null, ...(minutes ? { availableMinutes: minutes } : {}) });
    refresh();
    setChoosing(false);
    setMessage(tf(lang, 'planChanged', { name: planText(next, lang).name }));
  };

  return (
    <div className="space-y-3 pb-6">
      <h1 className="text-xl font-bold text-white">{t(lang, 'planTitle')}</h1>

      <div className="bg-surface-900 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
        <PlanSummary plan={plan} />
        <button type="button" onClick={() => setChoosing(true)} className={`${quietButton} w-full`}>
          <Repeat className="w-4 h-4 text-emerald-400" /> {t(lang, 'planChange')}
        </button>
        {message && <p role="status" className="text-xs text-emerald-300">{message}</p>}
      </div>

      <ForecastSection days={days} />

      <Section id="plan.days" title={t(lang, 'planDays')} icon={CalendarDays}>
        <p className="text-xs text-slate-400">{t(lang, 'planDaysHint')}</p>
        <DayList key={plan.template.id} slots={plan.slots} exById={exById} />
        {planDefOf(plan.template.id) && <ResetPlan key={`reset_${plan.template.id}`} />}
      </Section>

      <LastTenDays plan={plan} />
      <MuscleSets plan={plan} exById={exById} />
      <Learned exById={exById} />
      <RecentWorkouts exById={exById} unit={profile.unitSystem} />

      {choosing && <PlanChooser currentId={plan.template.id} exById={exById} onUse={usePlan} onClose={() => setChoosing(false)} />}
    </div>
  );
}

function planText(plan: Plan, lang: 'en' | 'he') {
  const key = planDefOf(plan.template.id)?.key;
  return key
    ? { name: t(lang, `plan_${key}_name`), description: t(lang, `plan_${key}_desc`) }
    : { name: plan.template.name, description: null };
}

function PlanSummary({ plan }: { plan: Plan }) {
  const { lang } = useApp();
  const { name, description } = planText(plan, lang);
  const minutes = planDefOf(plan.template.id)?.minutes;
  return (
    <div>
      <h2 className="text-lg font-bold text-white">{name}</h2>
      {description && <p className="text-sm text-slate-300">{description}</p>}
      <p className="text-xs text-slate-400 mt-1">
        {[
          tf(lang, 'planLifting', { n: plan.slots.filter(isLifting).length }),
          tf(lang, 'planCardio', { n: plan.slots.filter(isCardio).length }),
          tf(lang, 'planRound', { n: plan.template.cycleLengthDays }),
          minutes ? tf(lang, 'planUpTo', { n: minutes }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  );
}

function PlanChooser({
  currentId,
  exById,
  onUse,
  onClose,
}: {
  currentId: string;
  exById: Map<string, Exercise>;
  onUse: (plan: Plan) => void;
  onClose: () => void;
}) {
  const { db, version, lang } = useApp();
  const [openId, setOpenId] = useState<string | null>(null);
  const plans = useMemo(() => db.listPlans(), [db, version]);
  return (
    <Sheet title={t(lang, 'planChange')} sub={t(lang, 'planKeep')} onClose={onClose}>
      {plans.map((plan) => {
        const id = plan.template.id;
        const open = openId === id;
        const current = id === currentId;
        return (
          <div key={id} className={`rounded-2xl border ${current ? 'border-emerald-500/50' : 'border-slate-800'} bg-surface-800/50`}>
            <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : id)} className="w-full p-3.5 flex items-center gap-3 text-start">
              <div className="flex-1 min-w-0">
                {current && (
                  <span className="text-xs font-semibold text-emerald-300 flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> {t(lang, 'planUsing')}
                  </span>
                )}
                <PlanSummary plan={plan} />
              </div>
              <Chevron open={open} />
            </button>
            {open && (
              <div className="px-3.5 pb-3.5 space-y-3">
                <ol className="space-y-2 text-xs text-slate-400">
                  {plan.slots.map((slot) => (
                    <li key={slot.id} className="flex gap-2">
                      <span className="w-[1.5em] shrink-0 text-slate-500 tabular-nums">{slot.slotOrder}</span>
                      <span className="min-w-0" dir="auto">
                        <span className="block text-sm font-semibold text-slate-100">{slot.label}</span>
                        {isLifting(slot)
                          ? slot.exercises.map((se) => exById.get(se.exerciseId)?.name).filter(Boolean).join(', ')
                          : isCardio(slot) && tf(lang, 'nMin', { n: slot.aerobicTargetMin })}
                      </span>
                    </li>
                  ))}
                </ol>
                {!current && (
                  <button type="button" onClick={() => onUse(plan)} className={mainButton}>
                    {t(lang, 'planUse')}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </Sheet>
  );
}

/** Upper-body days can end with some easy cardio. */
const hasFinisher = (slot: CycleSlot) => isLifting(slot) && !trainsLegs(slot);

type Picking = { slot: CycleSlot; swap: CycleSlotExercise | null };

function DayList({ slots, exById }: { slots: CycleSlot[]; exById: Map<string, Exercise> }) {
  const { db, profile, lang, refresh, activeGymId } = useApp();
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);

  const save = (change: () => void) => {
    change();
    refresh();
  };

  const swapFrom = picking?.swap ? exById.get(picking.swap.exerciseId) : undefined;
  const similar = useMemo(() => {
    if (!swapFrom) return [];
    return findEquivalentAlternatives(swapFrom, [...exById.values()], db.getGymEquipmentMap(activeGymId), db.getExerciseModelStates(), 0, {
      onlyAvailableInGym: true,
      targetReps: picking?.swap?.repMin ?? 8,
      limit: 6,
      bodyweightKg: profile.bodyweightKg,
      unitSystem: profile.unitSystem,
    }).map((c) => c.exercise.id);
  }, [swapFrom, exById, db, activeGymId, picking, profile.bodyweightKg, profile.unitSystem]);

  const handlePick = (exercise: Exercise) => {
    if (!picking) return;
    const { slot, swap } = picking;
    save(() => {
      if (swap) {
        db.replaceSlotExercise(swap.id, exercise.id);
        return;
      }
      const timed = exercise.trackingMode === 'seconds';
      // Cardio and rest days have no rep range of their own
      const lifting = isLifting(slot);
      db.addExerciseToSlot(
        slot.id,
        exercise.id,
        exercise.category === 'aerobic' ? 1 : 3,
        timed ? 30 : lifting ? slot.targetRepMin : 10,
        timed ? 45 : lifting ? slot.targetRepMax : 15,
      );
    });
    setPicking(null);
  };

  return (
    <div className="space-y-1.5">
      {slots.map((slot) => {
        const open = openDay === slot.id;
        const strength = slot.exercises.filter((se) => exById.get(se.exerciseId)?.category !== 'aerobic').length;
        return (
          <div key={slot.id} className={`rounded-xl border ${open ? 'border-slate-700' : 'border-transparent bg-surface-800/50'}`}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => {
                setOpenDay(open ? null : slot.id);
                setOpenRow(null);
              }}
              className="w-full min-h-[3.25rem] px-3 py-2 flex items-center gap-3 text-start"
            >
              <span className="w-[1.5em] shrink-0 text-sm text-slate-500 tabular-nums">{slot.slotOrder}</span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-slate-100" dir="auto">{slot.label}</span>
                <span className="block text-xs text-slate-400">
                  {isCardio(slot)
                    ? tf(lang, 'nMin', { n: slot.aerobicTargetMin })
                    : strength > 0
                      ? [tf(lang, 'nExercises', { n: strength }), hasFinisher(slot) && slot.aerobicTargetMin > 0 && tf(lang, 'nMinCardio', { n: slot.aerobicTargetMin })]
                          .filter(Boolean)
                          .join(' · ')
                      : t(lang, 'dayRest')}
                </span>
              </span>
              <Chevron open={open} />
            </button>
            {open && (
              <div className="px-1.5 pb-2.5 space-y-1">
                {slot.exercises.map((se, i) => {
                  const ex = exById.get(se.exerciseId);
                  if (!ex) return null;
                  const aerobic = ex.category === 'aerobic';
                  const timed = ex.trackingMode === 'seconds';
                  const repStep = timed ? 5 : 1;
                  // Without a goal of its own the engine plans 30 minutes
                  const minutes = slot.aerobicTargetMin || 30;
                  const setMinutes = (n: number) =>
                    save(() => db.updateSlotMeta(slot.id, { aerobicTargetMin: Math.min(180, Math.max(5, n)) }));
                  return (
                    <ExerciseRow
                      key={se.id}
                      exercise={ex}
                      summary={
                        aerobic ? (
                          tf(lang, 'nMin', { n: minutes })
                        ) : (
                          <bdi>
                            {se.defaultSets} × {se.repMin}–{se.repMax}
                            {timed && ` ${t(lang, 'secShort')}`}
                          </bdi>
                        )
                      }
                      open={openRow === se.id}
                      onToggle={() => setOpenRow(openRow === se.id ? null : se.id)}
                    >
                      {aerobic ? (
                        <Stepper label={t(lang, 'stepMinutes')} value={minutes} onStep={(d) => setMinutes(minutes + d * 5)} />
                      ) : (
                        <StepperGrid>
                          <Stepper
                            label={t(lang, 'stepSets')}
                            value={se.defaultSets}
                            onStep={(d) =>
                              save(() => db.updateSlotExercisePrescription(se.id, { defaultSets: Math.min(12, Math.max(1, se.defaultSets + d)) }))
                            }
                          />
                          <Stepper
                            label={t(lang, timed ? 'stepSeconds' : 'stepReps')}
                            value={`${se.repMin}–${se.repMax}`}
                            onStep={(d) => {
                              if (se.repMin + d * repStep < 1) return;
                              save(() =>
                                db.updateSlotExercisePrescription(se.id, {
                                  repMin: se.repMin + d * repStep,
                                  repMax: se.repMax + d * repStep,
                                }),
                              );
                            }}
                          />
                        </StepperGrid>
                      )}
                      <RowActions
                        isFirst={i === 0}
                        isLast={i === slot.exercises.length - 1}
                        onSwap={() => setPicking({ slot, swap: se })}
                        onMove={(by) => save(() => db.moveSlotExercise(se.id, by))}
                        onRemove={() => {
                          save(() => db.removeExerciseFromSlot(se.id));
                          setOpenRow(null);
                        }}
                      />
                    </ExerciseRow>
                  );
                })}
                {hasFinisher(slot) && (
                  <div className="px-2 py-1.5">
                    <Stepper
                      label={t(lang, 'harmonizedFinisher')}
                      value={slot.aerobicTargetMin}
                      unit={t(lang, 'min')}
                      onStep={(d) =>
                        save(() => db.updateSlotMeta(slot.id, { aerobicTargetMin: Math.min(60, Math.max(0, slot.aerobicTargetMin + d * 5)) }))
                      }
                    />
                  </div>
                )}
                <button type="button" onClick={() => setPicking({ slot, swap: null })} className={`${quietButton} w-full`}>
                  <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addExercise')}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {picking && (
        <ExercisePicker
          title={swapFrom ? tf(lang, 'swapFor', { ex: swapFrom.name }) : t(lang, 'addExercise')}
          category={swapFrom?.category}
          suggested={similar.filter((id) => !picking.slot.exercises.some((se) => se.exerciseId === id))}
          suggestedTitle={t(lang, 'similar')}
          exclude={picking.slot.exercises.map((se) => se.exerciseId)}
          recommendFor={
            picking.swap || !isLifting(picking.slot)
              ? undefined
              : {
                  slot: picking.slot,
                  items: picking.slot.exercises.flatMap((se) => {
                    const exercise = exById.get(se.exerciseId);
                    return exercise ? [{ exercise, sets: se.defaultSets }] : [];
                  }),
                }
          }
          onPick={handlePick}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}

function ResetPlan() {
  const { db, lang, refresh } = useApp();
  const [state, setState] = useState<'idle' | 'ask' | 'done'>('idle');
  if (state === 'ask') {
    return (
      <div className="rounded-xl bg-amber-500/10 p-3 space-y-2.5 text-xs text-amber-100">
        <p>{t(lang, 'resetPlanAsk')}</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => setState('idle')} className={`${quietButton} flex-1`}>
            {t(lang, 'cancel')}
          </button>
          <button
            type="button"
            onClick={() => {
              db.resetPlanToDefault();
              refresh();
              setState('done');
            }}
            className={`${quietButton} flex-1 !text-amber-200`}
          >
            {t(lang, 'resetPlanYes')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setState('ask')} className="w-full py-2 text-xs text-slate-400 underline underline-offset-4">
        {t(lang, 'resetPlan')}
      </button>
      {state === 'done' && <p role="status" className="text-xs text-emerald-300">{t(lang, 'resetPlanDone')}</p>}
    </>
  );
}

const tenDaysAgo = () => new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();

function LastTenDays({ plan }: { plan: Plan }) {
  const { db, version, profile, lang } = useApp();
  const done = useMemo(() => {
    const since = tenDaysAgo();
    const workouts = db.listWorkouts(40).filter((w) => w.status === 'completed' && w.startedAt >= since);
    return {
      workouts: workouts.length,
      heavy: workouts.filter((w) => w.modality === 'strength_heavy').length,
      highRep: workouts.filter((w) => w.modality === 'hypertrophy_high_rep').length,
      cardioMin: Math.round(getAerobicMinutesInWindow(db.listRecentAerobicLogs(since), 10)),
    };
  }, [db, version]);
  const per10Days = (modality: CycleSlot['modality']) =>
    Math.round((plan.slots.filter((s) => s.modality === modality).length * 10) / plan.template.cycleLengthDays);
  const rows = [
    { label: t(lang, 'heavyDays'), done: done.heavy, goal: per10Days('strength_heavy') },
    { label: t(lang, 'highRepDays'), done: done.highRep, goal: per10Days('hypertrophy_high_rep') },
    { label: `${t(lang, 'aerobics')} (${t(lang, 'min')})`, done: done.cardioMin, goal: Math.round((profile.aerobicWeeklyTargetMin * 10) / 7) },
  ].filter((r) => r.goal > 0 || r.done > 0);
  return (
    <Section id="plan.last10" title={t(lang, 'last10Days')} summary={tf(lang, 'nWorkouts', { n: done.workouts })} icon={Target}>
      {rows.map((r) => (
        <Bar key={r.label} label={r.label} value={`${r.done} / ${r.goal}`} share={r.goal > 0 ? r.done / r.goal : 1} good />
      ))}
    </Section>
  );
}

function Bar({ label, value, note, share, good }: { label: string; value: string; note?: string; share: number; good: boolean }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-slate-200">{label}</span>
        <span className="text-slate-400">
          <bdi>{value}</bdi>
          {note && <span className={good ? 'text-emerald-300' : 'text-amber-300'}> {note}</span>}
        </span>
      </div>
      <div className="h-1.5 bg-surface-800 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${good ? 'bg-emerald-400' : 'bg-amber-400'}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
      </div>
    </div>
  );
}

function MuscleSets({ plan, exById }: { plan: Plan; exById: Map<string, Exercise> }) {
  const { db, version, lang } = useApp();
  const [view, setView] = useState<'done' | 'plan'>('plan');
  const states = useMemo(() => db.getMuscleFatigueStates(), [db, version]);
  const planned = useMemo(() => {
    const scale = 10 / plan.template.cycleLengthDays;
    const sums = sumMuscleSets(
      plan.slots.flatMap((s) => s.exercises.map((se) => ({ muscles: exById.get(se.exerciseId)?.muscles ?? [], sets: se.defaultSets }))),
    );
    return new Map([...sums].map(([mg, s]) => [mg, s.effective * scale]));
  }, [plan, exById]);
  const muscles = ALL_MUSCLE_GROUPS.filter((mg) => MUSCLE_SET_TARGETS_10D[mg]);
  const onTarget = muscles.filter((mg) => volumeStatus(mg, planned.get(mg) ?? 0) === 'ok').length;
  return (
    <Section id="plan.volume" title={t(lang, 'volumeTitle')} summary={tf(lang, 'balanceOnTarget', { n: onTarget, m: muscles.length })} icon={Activity}>
      <div className="flex flex-wrap gap-1.5">
        {(['plan', 'done'] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`${chip(view === v)} flex-1`}>
            {t(lang, v === 'done' ? 'volumeDone' : 'volumePlan')}
          </button>
        ))}
      </div>
      {muscles.map((mg) => {
        const sets = view === 'plan' ? planned.get(mg) ?? 0 : states.get(mg)?.effectiveSets10d ?? 0;
        const target = MUSCLE_SET_TARGETS_10D[mg]!;
        const status = volumeStatus(mg, sets);
        return (
          <Bar
            key={mg}
            label={getMuscleLabel(mg, lang)}
            value={`${Math.round(sets * 10) / 10} / ${target.min}–${target.max}`}
            note={t(lang, status === 'ok' ? 'volumeOk' : status === 'high' ? 'volumeHigh' : 'volumeLow')}
            share={sets / target.max}
            good={status === 'ok'}
          />
        );
      })}
      <p className="text-xs text-slate-400">{t(lang, 'volumeNote')}</p>
    </Section>
  );
}

function Learned({ exById }: { exById: Map<string, Exercise> }) {
  const { db, version, profile, lang } = useApp();
  const { insights, lifts, pulses } = useMemo(
    () => ({
      insights: describeLearnedInsights(db.getReadinessWeights()),
      lifts: [...db.getExerciseModelStates().values()]
        .filter((m) => m.currentE1rm > 0 && exById.has(m.exerciseId))
        .sort((a, b) => b.currentE1rm - a.currentE1rm)
        .slice(0, 8),
      pulses: db.listHeartRateLogs(8),
    }),
    [db, version, exById],
  );
  return (
    <Section id="plan.learned" title={t(lang, 'learnedTitle')} icon={Brain}>
      {insights.map((text, i) => (
        <p key={i} className="text-xs text-slate-300">{text}</p>
      ))}
      {lifts.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-emerald-400" /> {t(lang, 'trackedStrength')}
          </h3>
          {lifts.map((m) => (
            <div key={m.exerciseId} className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 text-slate-200" dir="auto">{exById.get(m.exerciseId)!.name}</span>
              <bdi className="shrink-0 font-bold text-emerald-300">{formatWeight(m.currentE1rm, profile.unitSystem)}</bdi>
            </div>
          ))}
        </div>
      )}
      {pulses.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
            <HeartPulse className="w-4 h-4 text-rose-400" /> {t(lang, 'pulseTitle')}
          </h3>
          {pulses.map((h) => (
            <PulseLine key={h.id} pulse={h} exerciseName={h.exerciseId ? exById.get(h.exerciseId)?.name : undefined} withDate />
          ))}
        </div>
      )}
    </Section>
  );
}

/** A pulse with the moment it was taken, coloured by what it means at that moment. */
function PulseLine({ pulse, exerciseName, withDate = false }: { pulse: HeartRateLog; exerciseName: string | undefined; withDate?: boolean }) {
  const { profile, lang } = useApp();
  const moment = pulseMoment(pulse, exerciseName, lang);
  const at = new Date(pulse.recordedAt);
  const time = at.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="min-w-0 text-slate-400" dir="auto">
        {[withDate ? at.toLocaleDateString(lang) : null, moment ?? time].filter(Boolean).join(' · ')}
      </span>
      <bdi className={`shrink-0 text-sm font-bold ${VERDICT_COLOR[judgePulse(pulse, estimateMaxHr(profile.birthYear))]}`}>{pulse.bpm} bpm</bdi>
    </div>
  );
}

function RecentWorkouts({ exById, unit }: { exById: Map<string, Exercise>; unit: UnitSystem }) {
  const { db, version, profile, lang } = useApp();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const workouts = useMemo(() => db.listWorkouts(40), [db, version]);
  const details = useMemo(() => {
    if (!openId) return null;
    const pulses = db.listHeartRateLogs(2000).filter((p) => p.workoutId === openId).reverse();
    return { ...db.getWorkoutDetails(openId), pulses };
  }, [db, version, openId]);
  const maxHr = estimateMaxHr(profile.birthYear);
  return (
    <Section id="plan.recent" title={t(lang, 'recentSessions')} icon={Dumbbell}>
      {workouts.length === 0 && <p className="text-xs text-slate-400">{t(lang, 'noWorkoutsYet')}</p>}
      {workouts.slice(0, showAll ? 40 : 5).map((w) => {
        const open = openId === w.id;
        return (
          <div key={w.id} className="rounded-xl bg-surface-800/50">
            <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : w.id)} className="w-full min-h-[3.25rem] px-3 py-2 flex items-center gap-3 text-start">
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-slate-100" dir="auto">{w.title}</span>
                <span className="block text-xs text-slate-400">
                  {new Date(w.startedAt).toLocaleDateString(lang)} · {tf(lang, 'nMin', { n: Math.round(w.durationSec / 60) })}
                  {w.plannedMin ? ` (${tf(lang, 'timePlanned', { n: w.plannedMin })})` : ''}
                </span>
              </span>
              <Chevron open={open} />
            </button>
            {open && details && (
              <div className="px-3 pb-3 space-y-2 text-xs">
                {w.notes && <p className="text-slate-300" dir="auto">{w.notes}</p>}
                {details.exercises.map((we) => {
                  const ex = exById.get(we.exerciseId);
                  const format: TextFormat = { timed: ex?.trackingMode === 'seconds', unit, lang };
                  const sets = details.sets.filter((s) => s.workoutExerciseId === we.id);
                  const planned = workText(we.prescribedWeightKg, sets[0]?.prescribedReps ?? we.prescribedRepMin, format);
                  const off = we.predictionError == null ? 0 : Math.round(we.predictionError * 100);
                  return (
                    <div key={we.id} className="text-slate-400">
                      <div className="text-slate-200" dir="auto">{ex?.name ?? we.exerciseId}</div>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3">
                        <dt>{t(lang, 'lessonPlan')}</dt>
                        <dd><bdi>{we.prescribedSets} × {planned}</bdi></dd>
                        <dt>{t(lang, 'lessonDone')}</dt>
                        <dd className="text-white">
                          {sets.length > 0 ? <bdi>{resultText(sets, format)}</bdi> : t(lang, 'skipped')}
                          {off !== 0 && (
                            <bdi className={off > 0 ? 'text-emerald-300' : 'text-amber-300'}> ({off > 0 ? '+' : '−'}{Math.abs(off)}%)</bdi>
                          )}
                        </dd>
                      </dl>
                      {sets.filter((s) => s.notes).map((s) => (
                        <p key={s.id} className="text-slate-300" dir="auto">{s.setNumber}: {s.notes}</p>
                      ))}
                    </div>
                  );
                })}
                {details.aerobicLogs.map((al) => {
                  const minutes = (n: number) => tf(lang, 'nMin', { n });
                  return (
                    <div key={al.id} className="text-slate-400">
                      <div className="text-slate-200" dir="auto">{exById.get(al.exerciseId)?.name}</div>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3">
                        {al.planned && (
                          <>
                            <dt>{t(lang, 'lessonPlan')}</dt>
                            <dd><bdi>{[minutes(al.planned.durationMin), settingsText(al.planned, lang)].filter(Boolean).join(' · ')}</bdi></dd>
                          </>
                        )}
                        <dt>{t(lang, 'lessonDone')}</dt>
                        <dd className="text-white">
                          <bdi>
                            {[
                              minutes(Math.round(al.durationSec / 60)),
                              settingsText(al, lang),
                              al.avgHr ? `${al.avgHr} bpm` : null,
                              t(lang, `zone_${actualZone(al, maxHr)}`),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </bdi>
                        </dd>
                      </dl>
                      {al.notes && <p className="text-slate-300" dir="auto">{al.notes}</p>}
                    </div>
                  );
                })}
                {details.pulses.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {details.pulses.map((p) => (
                      <PulseLine key={p.id} pulse={p} exerciseName={p.exerciseId ? exById.get(p.exerciseId)?.name : undefined} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {workouts.length > 5 && (
        <button type="button" onClick={() => setShowAll((v) => !v)} className={`${quietButton} w-full`}>
          {t(lang, showAll ? 'less' : 'more')}
        </button>
      )}
    </Section>
  );
}
