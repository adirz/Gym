import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { INK } from 'gym-illustration-maker';
import { Pause, Play, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { exactWeight, resolveLoadSetup } from '../engine/load';
import { DrawingControls } from './DrawingControls';
import { MuscleBreakdownPills } from './ExerciseSchematic';
import { isMachine } from './LoadLine';
import { LoadSetupModal } from './LoadSetupModal';
import { useStoredPhoto } from './PhotoJobs';
import { AnimatedSketch } from './sketch/ExerciseSketch';
import { useBackButton } from './backButton';

/** Shows the exercise being performed on a loop, with its muscles and form cues. */
export function ExerciseDemoModal({ exercise, onClose }: { exercise: Exercise; onClose: () => void }) {
  useBackButton(onClose);
  const { db, profile, activeGymId, lang } = useApp();
  const [editingLoad, setEditingLoad] = useState(false);
  const [playing, setPlaying] = useState(true);
  const photoUrl = useStoredPhoto(exercise.photoPath);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const editing = useRef(false);
  editing.current = editingLoad;

  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // With the weight dialog on top, Escape closes only that one
      if (e.key === 'Escape' && !editing.current) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  const unit = profile.unitSystem;
  const setup = resolveLoadSetup(exercise, db.getGymEquipmentMap(activeGymId).get(exercise.id), unit);

  const legend = [
    { color: INK.primary, label: t(lang, 'primaryMuscle') },
    { color: INK.secondary, label: t(lang, 'addonMuscle') },
    { color: INK.load, label: t(lang, 'demoLoad') },
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        // The portal still sits inside the row that opened it, so keep taps from reaching that row.
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={exercise.name}
        className="w-full max-w-lg bg-surface-900 border border-slate-700/70 rounded-t-3xl sm:rounded-3xl max-h-[92vh] flex flex-col overflow-hidden"
      >
        <div className="p-4 border-b border-slate-800 flex items-center justify-between gap-3">
          <h3 className="font-semibold text-slate-100 text-base min-w-0" dir="auto">{exercise.name}</h3>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            className="p-2 rounded-full bg-surface-800 text-slate-300 hover:text-white shrink-0"
            aria-label={t(lang, 'close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 safe-bottom">
          <button
            type="button"
            onClick={() => setPlaying((v) => !v)}
            aria-label={t(lang, playing ? 'demoPause' : 'demoPlay')}
            className="relative block w-full max-w-[min(24rem,52vh)] aspect-square mx-auto rounded-2xl bg-surface-950 border border-slate-800 overflow-hidden"
          >
            <AnimatedSketch exercise={exercise} playing={playing} />
            <span className="absolute bottom-2.5 end-2.5 w-9 h-9 rounded-full bg-surface-800/90 border border-slate-700 text-slate-200 flex items-center justify-center">
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </span>
          </button>

          <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-2xs text-slate-400">
            {legend.map(({ color, label }) => (
              <span key={label} className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
                {label}
              </span>
            ))}
          </div>

          <DrawingControls exercise={exercise} />

          {photoUrl && (
            <figure className="space-y-1">
              <img src={photoUrl} alt="" className="w-full max-h-72 rounded-2xl object-contain bg-surface-950" />
              <figcaption className="text-center text-2xs text-slate-400">{t(lang, 'yourPhoto')}</figcaption>
            </figure>
          )}

          {exercise.instructions && (
            <p className="text-sm text-slate-200 leading-relaxed" dir="auto">
              {exercise.instructions}
            </p>
          )}
          <MuscleBreakdownPills muscles={exercise.muscles} lang={lang} />

          {(setup.mode === 'bar_plates' || setup.mode === 'stack') && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-950/70 border border-slate-800 px-3 py-2.5 text-xs">
              <span className="text-slate-300">
                {t(lang, setup.mode === 'stack' ? 'setupStackBase' : isMachine(exercise) ? 'setupMachine' : 'setupBar')}:{' '}
                {setup.baseStatus === 'unset' ? (
                  <span className="text-amber-300">{t(lang, 'loadUnsetLong')}</span>
                ) : (
                  <>
                    <bdi className="font-semibold text-white">{exactWeight(setup.baseKg, unit)} {unit}</bdi>
                    {setup.baseStatus === 'estimated' && <span className="text-amber-300"> · {t(lang, 'loadEstimated')}</span>}
                  </>
                )}
              </span>
              <button type="button" onClick={() => setEditingLoad(true)} className="font-semibold text-emerald-300 shrink-0 py-1">
                {t(lang, 'edit')}
              </button>
            </div>
          )}
        </div>
      </div>
      {editingLoad && <LoadSetupModal exercise={exercise} onClose={() => setEditingLoad(false)} />}
    </div>,
    document.body,
  );
}
