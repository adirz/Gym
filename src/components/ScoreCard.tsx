import { useMemo, useState } from 'react';
import { ChevronRight, Flame, Trophy } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { computeProgressFromDb, type Progress, type RankId } from '../engine/progress';
import { t, tf, type TranslationKey } from '../i18n/translations';
import type { AppLanguage } from '../types/domain';
import { BodyProfileForm } from './BodyProfileForm';

export const rankName = (lang: AppLanguage, rank: RankId) => t(lang, `rank_${rank}` as TranslationKey);

export function useProgress(): Progress {
  const { db, version } = useApp();
  return useMemo(() => computeProgressFromDb(db), [db, version]);
}

/** Thin progress bar. The number it shows is always printed next to it. */
export function Meter({ value, max, className = 'bg-emerald-400' }: { value: number; max: number; className?: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="h-1.5 w-full rounded-full bg-emerald-400/15 overflow-hidden" aria-hidden="true">
      <div className={`h-full rounded-full ${className}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Score, level and streak at a glance; opens the Progress tab. */
export function ScoreCard() {
  const { lang, setActiveTab } = useApp();
  const progress = useProgress();
  const [open, setOpen] = useState(false);

  if (progress.needsProfile) {
    return (
      <div className="bg-surface-900 border border-emerald-500/35 rounded-2xl p-3.5 space-y-3">
        <div className="flex items-start gap-2.5">
          <Trophy className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-white">{t(lang, 'profileTitle')}</h2>
            <p className="text-xs text-slate-400">{t(lang, 'profileWhy')}</p>
          </div>
        </div>
        {open ? (
          <BodyProfileForm />
        ) : (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
          >
            {t(lang, 'profileAdd')}
          </button>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setActiveTab('progress')}
      className="w-full text-start bg-surface-900 border border-slate-800 hover:border-emerald-500/50 rounded-2xl p-3.5 flex items-center gap-3.5 transition"
    >
      <div className="shrink-0 text-center min-w-[4.5rem]">
        <div className="text-2xl font-extrabold text-white leading-none">{progress.ironScore}</div>
        <div className="text-3xs text-slate-400 mt-1">{t(lang, 'ironScore')}</div>
      </div>
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
          <span className="font-bold text-slate-100">
            {rankName(lang, progress.rank)} · {t(lang, 'level')} {progress.level}
          </span>
          <span className="flex items-center gap-1 text-2xs text-slate-400">
            <Flame className={`w-3.5 h-3.5 ${progress.weekStreak > 0 ? 'text-amber-400' : 'text-slate-600'}`} />
            {progress.weekStreak > 0 ? tf(lang, 'streakWeeks', { n: progress.weekStreak }) : t(lang, 'streakNone')}
          </span>
        </div>
        <Meter value={progress.xpIntoLevel} max={progress.xpForNextLevel} />
      </div>
      <ChevronRight className="w-4 h-4 text-slate-500 shrink-0 rtl:rotate-180" />
    </button>
  );
}
