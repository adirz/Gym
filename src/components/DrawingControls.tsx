import { useState } from 'react';
import { Loader2, Pencil, RotateCcw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useDrawings } from '../context/DrawingContext';
import { t, tf } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { LIBRARY } from 'gym-illustration-maker';
import { libraryMatch } from './sketch/illustrations';
import { field, quietButton } from './ui';

/** Under the animation: says when it shows a similar exercise, and lets the AI draw or correct it. */
export function DrawingControls({ exercise }: { exercise: Exercise }) {
  const { db, lang, refresh } = useApp();
  const { drawings, canDraw, draw } = useDrawings();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const state = drawings.get(exercise.id);
  const match = libraryMatch(exercise);
  const similar = !exercise.illustration && !match.same;

  if (state && 'round' in state) {
    return (
      <p role="status" className="flex items-center justify-center gap-2 text-xs text-slate-300">
        <Loader2 className="w-4 h-4 animate-spin text-emerald-400" /> {tf(lang, 'drawing', { n: state.round })}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {similar && <p className="text-center text-xs text-amber-200">{tf(lang, 'drawSimilar', { ex: LIBRARY[match.id].title ?? '' })}</p>}
      {state && <p role="alert" className="text-center text-xs text-rose-300">{state.error}</p>}
      {open ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            draw(exercise.id, note);
            setOpen(false);
            setNote('');
          }}
        >
          <textarea
            rows={2}
            autoFocus
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t(lang, 'drawNote')}
            aria-label={t(lang, 'drawNote')}
            className={field}
          />
          {canDraw ? (
            <button type="submit" className={`${quietButton} w-full`}>
              <Pencil className="w-4 h-4 text-emerald-400" /> {t(lang, 'drawAi')}
            </button>
          ) : (
            <p className="text-xs text-amber-200">{t(lang, 'drawNoAi')}</p>
          )}
        </form>
      ) : (
        <div className="flex justify-center gap-2">
          <button type="button" onClick={() => setOpen(true)} className={quietButton}>
            <Pencil className="w-4 h-4 text-emerald-400" /> {t(lang, similar ? 'drawAi' : 'drawFix')}
          </button>
          {exercise.illustration && (
            <button
              type="button"
              onClick={() => {
                db.setExerciseIllustration(exercise.id, null);
                refresh();
              }}
              className={quietButton}
            >
              <RotateCcw className="w-4 h-4" /> {t(lang, 'drawReset')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
