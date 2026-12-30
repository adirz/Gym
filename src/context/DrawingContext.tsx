import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PassingError } from '../ai/askAi';
import { drawExercise, drawingAi } from '../ai/drawExercise';
import { libraryMatch } from '../components/sketch/illustrations';
import { readBinaryFile } from '../db/storage';
import { t } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { useApp } from './AppContext';

/** Drawings being made right now. They go on while the user does something else in the app. */
type Drawing = { round: number } | { error: string };

interface DrawingContextValue {
  drawings: ReadonlyMap<string, Drawing>;
  /** Whether an AI is connected that can draw. */
  canDraw: boolean;
  draw: (exerciseId: string, note?: string) => void;
  /**
   * For an exercise that was just added: draws it unless the library already shows it, now or as
   * soon as there is a connection. With `wanted` false it never is, unless the user asks later.
   */
  drawNew: (exerciseId: string, wanted?: boolean) => void;
}

/** What still has to be drawn, with the tries that failed so far. Settled is drawn, given up on or not wanted. */
type DrawingList = Record<string, number | 'settled'>;
const MOST_TRIES = 3;
const LIST_KEY = 'ironpulse.drawings';
const readList = (): DrawingList => {
  try {
    return JSON.parse(localStorage.getItem(LIST_KEY) ?? '{}') as DrawingList;
  } catch {
    return {};
  }
};
const note = (id: string, state: DrawingList[string]) => {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify({ ...readList(), [id]: state }));
  } catch {
    // Then the user can still ask for the drawing on the exercise itself
  }
};

const needsDrawing = (e: Exercise): boolean => !e.illustration && !libraryMatch(e).same;

/** Between two tries when the connection fails. */
const RETRY_MS = 5 * 60_000;

const DrawingContext = createContext<DrawingContextValue | null>(null);

export function DrawingProvider({ children }: { children: ReactNode }) {
  const { db, profile, lang, refresh } = useApp();
  const [drawings, setDrawings] = useState<ReadonlyMap<string, Drawing>>(new Map());
  const running = useRef(new Set<string>());
  const working = useRef(false);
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

  const make = useCallback(async (id: string, wish?: string): Promise<'settled' | 'offline' | 'failed'> => {
    const exercise = db.getExerciseById(id);
    const { ask: ai } = latest.current;
    if (!exercise || !ai || running.current.has(id)) return 'settled';
    running.current.add(id);
    put(id, { round: 1 });
    try {
      const illustration = await drawExercise(exercise, ai, { note: wish, onRound: (round) => put(id, { round }) });
      if (illustration) db.setExerciseIllustration(id, illustration);
      put(id, illustration ? null : { error: t(latest.current.lang, 'drawFailed') });
      note(id, 'settled');
      refresh();
      return 'settled';
    } catch (err) {
      put(id, { error: err instanceof Error ? err.message : String(err) });
      if (err instanceof PassingError) return err.reason === 'offline' ? 'offline' : 'failed';
      note(id, 'settled');
      return 'settled';
    } finally {
      running.current.delete(id);
    }
  }, [db, put, refresh]);

  const draw = useCallback((id: string, wish?: string) => void make(id, wish), [make]);

  /** Draws what is waiting, one at a time. Machines added from a photo always get their own drawing. */
  const catchUp = useCallback(async () => {
    if (working.current) return;
    working.current = true;
    try {
      for (;;) {
        if (!latest.current.ask || !navigator.onLine || document.hidden) return;
        const list = readList();
        let next: Exercise | undefined;
        for (const e of db.listExercises()) {
          if (list[e.id] === 'settled' || !needsDrawing(e)) continue;
          const byPhoto = e.source === 'photo_ai' && e.photoPath !== null;
          if (list[e.id] === undefined && !byPhoto) continue;
          // After a backup from another phone the photo may be missing, and then there is nothing to go by
          if (e.photoPath && !(await readBinaryFile(e.photoPath))) continue;
          next = e;
          break;
        }
        if (!next || running.current.has(next.id)) return;
        const outcome = await make(next.id);
        if (outcome === 'failed') {
          const tries = (Number(list[next.id]) || 0) + 1;
          note(next.id, tries < MOST_TRIES ? tries : 'settled');
        }
        if (outcome !== 'settled') return;
      }
    } finally {
      working.current = false;
    }
  }, [db, make]);

  const canDraw = ask !== null;
  useEffect(() => {
    const goOn = () => void catchUp();
    goOn();
    window.addEventListener('online', goOn);
    document.addEventListener('visibilitychange', goOn);
    // The phone often says "online" in a basement gym without a usable signal
    const timer = setInterval(goOn, RETRY_MS);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', goOn);
      document.removeEventListener('visibilitychange', goOn);
    };
  }, [catchUp, canDraw]);

  const drawNew = useCallback((id: string, wanted = true) => {
    const exercise = db.getExerciseById(id);
    if (!exercise || !needsDrawing(exercise)) return;
    note(id, wanted ? 0 : 'settled');
    void catchUp();
  }, [db, catchUp]);

  const value = useMemo(() => ({ drawings, canDraw, draw, drawNew }), [drawings, canDraw, draw, drawNew]);
  return <DrawingContext.Provider value={value}>{children}</DrawingContext.Provider>;
}

export function useDrawings(): DrawingContextValue {
  const ctx = useContext(DrawingContext);
  if (!ctx) throw new Error('useDrawings must be used inside DrawingProvider');
  return ctx;
}
