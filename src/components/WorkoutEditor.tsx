import { useState } from 'react';
import { Activity, ArrowLeftRight, Plus, RotateCcw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { prescribePicked, toDayEdit } from '../engine/dayEdits';
import { EXTRA_EXERCISE } from '../engine/adaptive';
import { addExercise, editExercise, moveExercise, removeExercise, swapExercise } from '../engine/editPlan';
import { exactWeight, isPerSideExercise, stepLoad } from '../engine/load';
import { displayToKg } from '../engine/math';
import { t, tf } from '../i18n/translations';
import type {
  AlternativeCandidate,
  CycleSlot,
  Exercise,
  ExerciseEdit,
  GeneratedWorkoutPlan,
  PrescribedExercisePlan,
} from '../types/domain';
import { CardioFields, EffortHint } from './CardioFields';
import { settingsText } from './cardioText';
import { ExercisePicker } from './ExercisePicker';
import { ExerciseRow, RowActions } from './ExerciseRow';
import { MuscleBreakdownPills } from './ExerciseSchematic';
import { LoadLine, useLoadSetup } from './LoadLine';
import { SwapExerciseModal } from './SwapExerciseModal';
import { usePlanContext } from './usePlanContext';
import { MoreButton, quietButton, Stepper, StepperGrid } from './ui';

/**
 * The exercises of one coming workout, today or later, with everything the user can change about
 * them. The changes are stored for the next time this day of the plan comes up.
 */
export function WorkoutEditor({
  slot,
  plan,
  planned,
  hint,
  lastWeight,
  onChange,
}: {
  slot: CycleSlot;
  plan: GeneratedWorkoutPlan;
  /** The same day before the user's own changes. */
  planned: GeneratedWorkoutPlan;
  hint: string;
  /** Weights of the last time, to show what goes up or down. */
  lastWeight?: Map<string, number>;
  onChange?: () => void;
}) {
  const { db, lang, activeGymId, dayEdits, saveDayEdit, refresh } = useApp();
  const planContext = usePlanContext();
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [swapIndex, setSwapIndex] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const items = plan.exercises;
  const context = () => planContext(slot, plan.readiness);

  const save = (next: PrescribedExercisePlan[]) => {
    saveDayEdit(slot.id, toDayEdit(next, planned.exercises));
    onChange?.();
  };

  const handleSwap = (cand: AlternativeCandidate, mode: 'today' | 'permanent', markMissing: boolean) => {
    if (swapIndex === null) return;
    const old = items[swapIndex];
    save(swapExercise(items, swapIndex, prescribePicked(cand.exercise, context(), old, cand.translatedWeightKg)));
    if (markMissing) db.setGymEquipmentAvailability(activeGymId, old.exercise.id, false);
    if (mode === 'permanent') db.replaceSlotExercise(old.slotExerciseId, cand.exercise.id);
    if (markMissing || mode === 'permanent') refresh();
    setSwapIndex(null);
  };

  const handleAdd = (exercise: Exercise) => {
    save(addExercise(items, prescribePicked(exercise, context())));
    setAdding(false);
    setOpenIndex(items.length);
  };

  const finisher = plan.aerobicFinisher;
  return (
    <div className="space-y-1">
      <p className="px-1.5 pb-1 text-xs text-slate-400">{hint}</p>
      {items.map((item, i) => (
        <ExerciseRow
          key={`${item.slotExerciseId}_${item.exercise.id}`}
          exercise={item.exercise}
          badge={item.supersetGroup}
          summary={<PrescriptionText item={item} lastKg={lastWeight?.get(item.exercise.id)} />}
          open={openIndex === i}
          onToggle={() => setOpenIndex(openIndex === i ? null : i)}
        >
          <ItemEditor item={item} onEdit={(edit) => save(editExercise(items, i, edit))} />
          <RowActions
            isFirst={i === 0}
            isLast={i === items.length - 1}
            onSwap={() => setSwapIndex(i)}
            onMove={(by) => {
              save(moveExercise(items, i, by));
              setOpenIndex(i + by);
            }}
            onRemove={() => {
              save(removeExercise(items, i));
              setOpenIndex(null);
            }}
          />
        </ExerciseRow>
      ))}
      {finisher && (
        <div className="flex items-center gap-2.5 px-3 py-2.5 text-xs text-slate-400">
          <Activity className="w-5 h-5 text-emerald-400 shrink-0" />
          <span>
            <span className="block text-sm font-semibold text-slate-100">{t(lang, 'harmonizedFinisher')}</span>
            <bdi>{finisher.exercise.name}</bdi> · {tf(lang, 'nMin', { n: finisher.durationMin })}
            {settingsText(finisher.cardio, lang) && <> · <bdi>{settingsText(finisher.cardio, lang)}</bdi></>}
          </span>
        </div>
      )}
      <div className="flex flex-wrap gap-2 px-1.5 pt-2">
        <button type="button" onClick={() => setAdding(true)} className={`${quietButton} flex-1`}>
          <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addExercise')}
        </button>
        {dayEdits.has(slot.id) && (
          <button
            type="button"
            onClick={() => {
              saveDayEdit(slot.id, null);
              setOpenIndex(null);
            }}
            className={`${quietButton} flex-1`}
          >
            <RotateCcw className="w-4 h-4" /> {t(lang, 'undoEdits')}
          </button>
        )}
      </div>

      {swapIndex !== null && items[swapIndex] && (
        <SwapExerciseModal
          sourceExercise={items[swapIndex].exercise}
          sourceWeightKg={items[swapIndex].prescribedWeightKg}
          targetReps={items[swapIndex].prescribedRepMin}
          canSaveToPlan={items[swapIndex].slotExerciseId !== EXTRA_EXERCISE}
          onSelect={handleSwap}
          onClose={() => setSwapIndex(null)}
        />
      )}
      {adding && (
        <ExercisePicker
          title={t(lang, 'addExercise')}
          exclude={items.map((x) => x.exercise.id)}
          recommendFor={{ slot, items: items.map((x) => ({ exercise: x.exercise, sets: x.prescribedSets })) }}
          onPick={handleAdd}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

/** "4 × 6–8 · 80 kg" */
export function PrescriptionText({ item, lastKg }: { item: PrescribedExercisePlan; lastKg?: number }) {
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
  const change = lastKg !== undefined ? exactWeight(item.prescribedWeightKg - lastKg, profile.unitSystem) : 0;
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
      {change !== 0 && (
        <>
          {' '}
          <bdi className={change > 0 ? 'text-emerald-300' : 'text-amber-300'}>
            ({change > 0 ? '+' : '−'}{Math.abs(change)})
          </bdi>
        </>
      )}
      {item.wasSubstitutedFrom && <ArrowLeftRight className="inline w-3 h-3 ms-1.5 text-amber-300" />}
    </>
  );
}

function ItemEditor({ item, onEdit }: { item: PrescribedExercisePlan; onEdit: (edit: ExerciseEdit) => void }) {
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
  const perSide = (label: string) => (isPerSideExercise(item.exercise) ? `${label} ${t(lang, 'eachSide')}` : label);
  const shiftReps = (d: 1 | -1) => {
    if (min + d * repStep < 1) return;
    onEdit({ prescribedRepMin: min + d * repStep, prescribedRepMax: max + d * repStep });
  };
  return (
    <>
      <StepperGrid>
        <Stepper label={perSide(t(lang, 'stepSets'))} value={sets} onStep={(d) => onEdit({ prescribedSets: Math.min(12, Math.max(1, sets + d)) })} />
        <Stepper label={perSide(t(lang, seconds ? 'stepSeconds' : 'stepReps'))} value={`${min}–${max}`} onStep={shiftReps} />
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
