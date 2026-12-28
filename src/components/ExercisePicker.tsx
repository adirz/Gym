import { useDeferredValue, useMemo, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { equipmentLabel, inArea, MUSCLE_AREAS, searchExercises, type MuscleArea } from '../engine/searchExercises';
import { t, tf } from '../i18n/translations';
import type { Exercise, ExerciseCategory } from '../types/domain';
import { ExerciseSchematic, mainMusclesText } from './ExerciseSchematic';
import { RecommendedExercises, type RecommendFor } from './RecommendedExercises';
import { chip, Sheet } from './ui';

/** Exercises the user has done, latest first. */
export function useRecentExerciseIds(): string[] {
  const { db, version } = useApp();
  return useMemo(
    () =>
      [...db.getLatestSetsByExercise()]
        .map(([id, sets]) => ({ id, at: sets.reduce((max, s) => (s.completedAt && s.completedAt > max ? s.completedAt : max), '') }))
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((x) => x.id),
    [db, version],
  );
}

export function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { lang } = useApp();
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t(lang, 'searchPlaceholder')}
        aria-label={t(lang, 'searchPlaceholder')}
        className="w-full bg-surface-800 border border-slate-700 rounded-2xl ps-10 pe-11 py-3 text-base text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t(lang, 'clear')}
          className="absolute end-0 inset-y-0 px-3.5 text-slate-400"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export function AreaFilter({
  value,
  onChange,
  hide,
  recommended,
}: {
  value: MuscleArea | null;
  onChange: (area: MuscleArea | null) => void;
  hide?: MuscleArea;
  /** Adds a "Recommended" tab in front. */
  recommended?: { on: boolean; choose: () => void };
}) {
  const { lang } = useApp();
  const all = value === null && !recommended?.on;
  return (
    <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-4 px-4">
      {recommended && (
        <button type="button" aria-pressed={recommended.on} onClick={recommended.choose} className={chip(recommended.on)}>
          {t(lang, 'recTab')}
        </button>
      )}
      <button type="button" aria-pressed={all} onClick={() => onChange(null)} className={chip(all)}>
        {t(lang, 'pickAll')}
      </button>
      {MUSCLE_AREAS.filter((a) => a.id !== hide).map((a) => (
        <button key={a.id} type="button" aria-pressed={value === a.id} onClick={() => onChange(value === a.id ? null : a.id)} className={chip(value === a.id)}>
          {a[lang]}
        </button>
      ))}
    </div>
  );
}

/**
 * Finds one exercise out of the whole library. Before anything is typed it offers what is most likely:
 * the current workout, then what was trained lately, then everything by body area.
 */
export function ExercisePicker({
  title,
  category,
  suggested = [],
  suggestedTitle,
  exclude = [],
  recommendFor,
  onPick,
  onClose,
}: {
  title: string;
  category?: ExerciseCategory;
  /** Listed first, e.g. the exercises of the running workout. */
  suggested?: string[];
  suggestedTitle?: string;
  exclude?: string[];
  /** Opens on a "Recommended" tab for this day. */
  recommendFor?: RecommendFor;
  onPick: (exercise: Exercise) => void;
  onClose: () => void;
}) {
  const { db, version, lang, activeGymId } = useApp();
  const [query, setQuery] = useState('');
  const [area, setArea] = useState<MuscleArea | null>(null);
  const [recommended, setRecommended] = useState(recommendFor !== undefined);
  const typed = useDeferredValue(query);
  const recentIds = useRecentExerciseIds();
  const equipment = useMemo(() => db.getGymEquipmentMap(activeGymId), [db, version, activeGymId]);
  const pool = useMemo(() => {
    const out = new Set(exclude);
    return db.listExercises().filter((e) => (!category || e.category === category) && !out.has(e.id));
  }, [db, version, category, exclude.join()]);

  const groups = useMemo((): { title: string | null; list: Exercise[] }[] => {
    if (typed.trim() || area) {
      return [{ title: null, list: searchExercises(pool, typed, { area, preferIds: new Set(recentIds) }) }];
    }
    const byId = new Map(pool.map((e) => [e.id, e]));
    const pick = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
    const placed = new Set<string>();
    return [
      { title: suggestedTitle ?? t(lang, 'pickWorkout'), list: pick([...new Set(suggested)]) },
      { title: t(lang, 'pickRecent'), list: pick(recentIds.filter((id) => !suggested.includes(id)).slice(0, 8)) },
      ...MUSCLE_AREAS.map((a) => {
        const list = pool.filter((e) => !placed.has(e.id) && inArea(e, a.id));
        list.forEach((e) => placed.add(e.id));
        return { title: a[lang], list };
      }),
    ].filter((g) => g.list.length > 0);
  }, [pool, typed, area, recentIds, suggested.join(), suggestedTitle, lang]);

  const showRecommended = recommendFor !== undefined && recommended && !typed.trim();
  const row = (ex: Exercise, reason?: string) => (
    <div key={ex.id} className="ps-2 rounded-xl bg-surface-800/70 flex items-center gap-2.5">
      <ExerciseSchematic exercise={ex} size="xs" />
      <button type="button" onClick={() => onPick(ex)} className="flex-1 min-w-0 min-h-[3.75rem] py-2 pe-3 text-start flex items-center gap-2">
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-white" dir="auto">{ex.name}</span>
          <span className="block text-xs text-slate-400" dir={reason ? 'auto' : undefined}>
            {reason ?? [mainMusclesText(ex.muscles, lang), equipmentLabel(ex.equipmentType, lang)].filter(Boolean).join(' · ')}
            {equipment.get(ex.id)?.isAvailable === false && (
              <span className="text-amber-300"> · {t(lang, 'pickMissing')}</span>
            )}
          </span>
        </span>
        <Plus className="w-4 h-4 text-emerald-400 shrink-0" />
      </button>
    </div>
  );

  return (
    <Sheet
      title={title}
      onClose={onClose}
      top={
        <>
          <SearchField value={query} onChange={setQuery} />
          <AreaFilter
            value={area}
            onChange={(next) => {
              setArea(next);
              setRecommended(false);
            }}
            hide={category === 'strength' ? 'cardio' : undefined}
            recommended={
              recommendFor && {
                on: showRecommended,
                choose: () => {
                  setQuery('');
                  setArea(null);
                  setRecommended(true);
                },
              }
            }
          />
        </>
      }
    >
      {/* Hidden rather than removed, so that the AI's answer survives a look at the other tabs */}
      {recommendFor && (
        <div hidden={!showRecommended} className="space-y-3">
          <RecommendedExercises {...recommendFor} pool={pool} row={row} />
        </div>
      )}
      {!showRecommended && groups[0]?.list.length === 0 && (
        <p className="py-6 text-center text-sm text-slate-400">{tf(lang, 'pickNone', { q: query.trim() })}</p>
      )}
      {!showRecommended &&
        groups.map((group) => (
          <div key={group.title ?? 'hits'} className="space-y-1.5">
            {group.title && <h4 className="text-xs font-semibold text-slate-400 pt-1">{group.title}</h4>}
            {group.list.map((ex) => row(ex))}
          </div>
        ))}
    </Sheet>
  );
}
