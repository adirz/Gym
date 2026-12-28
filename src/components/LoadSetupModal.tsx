import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { exactWeight, resolveLoadSetup } from '../engine/load';
import { t, tf, type TranslationKey } from '../i18n/translations';
import type { Exercise, LoadMode } from '../types/domain';
import { useBackButton } from './backButton';

const STEP_LABEL: Record<LoadMode, TranslationKey> = {
  bar_plates: 'setupPlate',
  dumbbell_pair: 'setupDumbbell',
  dumbbell_single: 'setupDumbbell',
  stack: 'setupPin',
  bodyweight: 'setupAdd',
  assisted: 'setupPin',
  none: 'setupAdd',
};

/** Lets the user say what the empty bar or machine weighs here and how finely it can be loaded. */
export function LoadSetupModal({ exercise, onClose }: { exercise: Exercise; onClose: () => void }) {
  useBackButton(onClose);
  const { db, profile, lang, gyms, activeGymId, refresh } = useApp();
  const unit = profile.unitSystem;
  const setup = resolveLoadSetup(exercise, db.getGymEquipmentMap(activeGymId).get(exercise.id), unit);
  // Plates go on in pairs, so the total moves by two plates at a time
  const platesPerStep = setup.mode === 'bar_plates' ? 2 : 1;
  const hasBase = setup.mode === 'bar_plates' || setup.mode === 'stack';
  const isBar = exercise.equipmentType === 'barbell' || exercise.equipmentType === 'smith_machine';

  const [base, setBase] = useState(setup.baseStatus === 'unset' ? '' : String(exactWeight(setup.baseKg, unit)));
  const [step, setStep] = useState(String(exactWeight(setup.stepKg / platesPerStep, unit)));
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = () => {
    const baseValue = hasBase ? Number(base) : 0;
    const stepValue = Number(step);
    if ((hasBase && base.trim() === '') || !(baseValue >= 0) || !(stepValue > 0)) {
      setMessage(t(lang, 'setupInvalid'));
      return;
    }
    // Saving an untouched number must not move it by unit rounding
    const toKg = (shown: number, currentKg: number) =>
      shown === exactWeight(currentKg, unit) ? currentKg : unit === 'lb' ? shown / 2.20462 : shown;
    const shifted = db.setEquipmentLoadSetup(activeGymId, exercise.id, {
      baseWeightKg: toKg(baseValue, setup.baseKg),
      stepKg: toKg(stepValue, setup.stepKg / platesPerStep) * platesPerStep,
    });
    refresh();
    if (shifted > 0) {
      setMessage(tf(lang, 'setupShifted', { n: shifted }));
      setSaved(true);
    } else {
      onClose();
    }
  };

  const field = 'w-full bg-surface-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm font-semibold text-white';

  return createPortal(
    <div
      className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(lang, 'setupTitle')}
        className="w-full max-w-md bg-surface-900 border border-slate-700 rounded-t-3xl sm:rounded-3xl p-5 space-y-4 safe-bottom text-xs text-slate-300"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-bold text-white text-base">{t(lang, 'setupTitle')}</h3>
            <p className="text-slate-400" dir="auto">{exercise.name}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 shrink-0" aria-label={t(lang, 'close')}>
            <X className="w-5 h-5" />
          </button>
        </div>

        {hasBase && (
          <label className="block space-y-1.5">
            <span className="font-semibold text-slate-200">
              {t(lang, setup.mode === 'stack' ? 'setupStackBase' : isBar ? 'setupBar' : 'setupMachine')} ({unit})
            </span>
            <input
              ref={firstField}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={base}
              onChange={(e) => setBase(e.target.value)}
              className={field}
            />
            {setup.mode === 'bar_plates' && (
              <span className="block text-2xs text-slate-400">{t(lang, isBar ? 'setupBarHint' : 'setupMachineHint')}</span>
            )}
          </label>
        )}

        <label className="block space-y-1.5">
          <span className="font-semibold text-slate-200">
            {t(lang, STEP_LABEL[setup.mode])} ({unit})
          </span>
          <input
            ref={hasBase ? undefined : firstField}
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={step}
            onChange={(e) => setStep(e.target.value)}
            className={field}
          />
        </label>

        {message && (
          <p role="status" className={saved ? 'text-emerald-300' : 'text-rose-300'}>
            {message}
          </p>
        )}

        <button
          type="button"
          onClick={saved ? onClose : save}
          className="w-full py-3 rounded-2xl bg-emerald-500 text-slate-950 font-bold text-sm flex items-center justify-center gap-1.5"
        >
          <Check className="w-4 h-4" /> {t(lang, saved ? 'close' : 'setupSave')}
        </button>
        <p className="text-2xs text-slate-500 text-center">
          {t(lang, 'setupGym')} {gyms.find((g) => g.id === activeGymId)?.name}
        </p>
      </div>
    </div>,
    document.body,
  );
}
