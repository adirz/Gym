import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { drawExercise, drawingAi } from '../ai/drawExercise';
import { libraryMatch } from '../components/sketch/illustrations';
import { t } from '../i18n/translations';
import { useApp } from './AppContext';

/** Drawings being made right now. They go on while the user does something else in the app. */
type Drawing = { round: number } | { error: string };

interface DrawingContextValue {
  drawings: ReadonlyMap<string, Drawing>;
  /** Whether an AI is connected that can draw. */
  canDraw: boolean;
  draw: (exerciseId: string, note?: string) => void;
  /** For an exercise that was just added: draws it unless the library already shows it. */
  drawNew: (exerciseId: string) => void;
}

const DrawingContext = createContext<DrawingContextValue | null>(null);

export function DrawingProvider({ children }: { children: ReactNode }) {
  const { db, profile, lang, refresh } = useApp();
  const [drawings, setDrawings] = useState<ReadonlyMap<string, Drawing>>(new Map());
  const running = useRef(new Set<string>());
  const ask = drawingAi(db.getCoachConnectionConfig(), profile.geminiProxyUrl);
  const latest = useRef({ ask, lang });
  latest.current = { ask, lang };

  const put = useCallback((id: string, drawing: Drawing | null) => {
    setDrawings((prev) => {
      const next = new Map(prev);
      if (drawing) next.set(id, drawing);
      else next.delete(id);
      return next;
    });
  }, []);

  const draw = useCallback((id: string, note?: string) => {
    const exercise = db.getExerciseById(id);
    const { ask: ai } = latest.current;
    if (!exercise || !ai || running.current.has(id)) return;
    running.current.add(id);
    put(id, { round: 1 });
    drawExercise(exercise, ai, { note, onRound: (round) => put(id, { round }) })
      .then((illustration) => {
        if (illustration) db.setExerciseIllustration(id, illustration);
        put(id, illustration ? null : { error: t(latest.current.lang, 'drawFailed') });
        refresh();
      })
      .catch((err: unknown) => {
        put(id, { error: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => running.current.delete(id));
  }, [db, put, refresh]);

  const drawNew = useCallback((id: string) => {
    const exercise = db.getExerciseById(id);
    if (exercise && !exercise.illustration && !libraryMatch(exercise).same && navigator.onLine) draw(id);
  }, [db, draw]);

  const canDraw = ask !== null;
  const value = useMemo(() => ({ drawings, canDraw, draw, drawNew }), [drawings, canDraw, draw, drawNew]);
  return <DrawingContext.Provider value={value}>{children}</DrawingContext.Provider>;
}

export function useDrawings(): DrawingContextValue {
  const ctx = useContext(DrawingContext);
  if (!ctx) throw new Error('useDrawings must be used inside DrawingProvider');
  return ctx;
}
