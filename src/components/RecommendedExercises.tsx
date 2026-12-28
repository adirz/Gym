import { useMemo, useState, type ReactNode } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { TRIES } from '../ai/askAi';
import { activeAi } from '../ai/providers';
import { askForExercises, type AiPick } from '../ai/recommend';
import { useApp } from '../context/AppContext';
import { calendarDaysBetween, nextPlanDay } from '../engine/harmonizer';
import { recommendExercises, setsIn10Days, type WorkoutItem } from '../engine/recommend';
import { t, tf } from '../i18n/translations';
import { getMuscleLabel, type CycleSlot, type Exercise } from '../types/domain';
import { field, quietButton } from './ui';

/** The day an exercise is added to, with what is in it already. */
export interface RecommendFor {
  slot: CycleSlot;
  items: WorkoutItem[];
}

/** What to add to this day: worked out from the plan, and on request by the AI. */
export function RecommendedExercises({
  slot,
  items,
  pool,
  row,
}: RecommendFor & { pool: Exercise[]; row: (exercise: Exercise, reason: string) => ReactNode }) {
  const { db, version, lang, profile, activeGymId } = useApp();
  const [wish, setWish] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [picks, setPicks] = useState<AiPick[]>([]);

  const known = useMemo(() => {
    const now = new Date().toISOString();
    const { slots } = db.getActiveCycleTemplate();
    const workouts = db.listWorkouts(60).filter((w) => w.status === 'completed');
    // A day of the plan is followed by the next one in the list, a free workout by whatever is due
    const at = slots.findIndex((s) => s.id === slot.id);
    const due = at >= 0 ? (at + 1) % slots.length : Math.max(0, slots.findIndex((s) => s.id === nextPlanDay(slots, workouts, now)?.id));
    const coming = [...slots.slice(due), ...slots.slice(0, due)].filter((s) => s.id !== slot.id).slice(0, 4);
    const oldest = workouts.at(-1);
    const done10d =
      oldest && calendarDaysBetween(oldest.startedAt, now) >= 9
        ? new Map([...db.getMuscleFatigueStates()].map(([m, state]) => [m, state.effectiveSets10d]))
        : null;
    return {
      slots,
      coming,
      done10d,
      workouts,
      exercises: db.listExercises(),
      gym: db.getGymEquipmentMap(activeGymId),
      done: new Set(db.getLatestSetsByExercise().keys()),
    };
  }, [db, version, slot, activeGymId]);

  const input = { slots: known.slots, slot, items, done10d: known.done10d, exercises: known.exercises };
  // The running workout draws itself anew every second, with the same exercises
  const inWorkout = items.map((i) => `${i.exercise.id} ${i.sets}`).join();
  const fromPlan = useMemo(
    () => recommendExercises({ ...input, nextSlot: known.coming[0] ?? null, gym: known.gym, known: known.done }),
    [known, slot, inWorkout],
  );

  const config = db.getCoachConnectionConfig();
  const ai = activeAi(config, profile.geminiProxyUrl);
  const asking = attempt > 0;
  const ask = async () => {
    if (!ai || asking) return;
    setError(null);
    setAttempt(1);
    try {
      setPicks(
        await askForExercises(
          ai,
          {
            slot,
            items,
            coming: known.coming,
            pool: pool.filter((e) => known.gym.get(e.id)?.isAvailable !== false),
            allExercises: known.exercises,
            wish,
            language: lang,
            sets10d: config.permissions.shareMuscleFatigue ? setsIn10Days(input) : null,
            lastWorkouts: config.permissions.shareWorkoutHistory
              ? known.workouts.slice(0, 4).map((w) => `${w.title}, ${calendarDaysBetween(w.startedAt, new Date().toISOString())} days ago`)
              : null,
          },
          { onTry: setAttempt },
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttempt(0);
    }
  };

  return (
    <>
      {ai ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void ask();
          }}
        >
          <div className="flex gap-2">
            <input
              value={wish}
              maxLength={500}
              onChange={(e) => setWish(e.target.value)}
              placeholder={t(lang, 'recWish')}
              aria-label={t(lang, 'recWish')}
              className={field}
            />
            <button type="submit" disabled={asking} className={`${quietButton} shrink-0`}>
              {asking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4 text-emerald-400" />}
              {t(lang, error ? 'tryAgain' : 'recAsk')}
            </button>
          </div>
          {attempt > 1 && <p role="status" className="text-xs text-slate-400">{tf(lang, 'recAgain', { n: attempt, m: TRIES })}</p>}
          {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
        </form>
      ) : (
        <p className="text-xs text-slate-400">{t(lang, 'recNoAi')}</p>
      )}
      {picks.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold text-slate-400 pt-1">{t(lang, 'recFromAi')}</h4>
          {picks.map((p) => row(p.exercise, p.reason))}
        </div>
      )}
      <div className="space-y-1.5">
        <h4 className="text-xs font-semibold text-slate-400 pt-1">{t(lang, 'recFromPlan')}</h4>
        {fromPlan.filter((r) => !picks.some((p) => p.exercise.id === r.exercise.id)).map((r) =>
          row(r.exercise, tf(lang, 'recWhy', { m: getMuscleLabel(r.muscle, lang), n: r.sets, a: r.min, b: r.max })),
        )}
      </div>
    </>
  );
}
