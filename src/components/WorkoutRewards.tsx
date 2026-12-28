import { Award, Medal, TrendingUp } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t, tf, type TranslationKey } from '../i18n/translations';
import type { WorkoutRewardData } from './ActiveWorkoutView';
import { recordText } from './progressText';
import { rankName } from './ScoreCard';

/** What the finished workout earned: XP, score change, records and badges. */
export function WorkoutRewards({ data }: { data: WorkoutRewardData }) {
  const { db, lang, profile } = useApp();
  const { xp, records, badges, scoreBefore, scoreAfter } = data;
  const parts: [TranslationKey, number][] = xp
    ? [
        ['xpSets', xp.sets],
        ['xpCompletion', xp.completion],
        ['xpCore', xp.core],
        ['xpCardio', xp.cardio],
        ['xpRecords', xp.records],
      ]
    : [];
  const change = scoreAfter !== null && scoreBefore !== null ? scoreAfter - scoreBefore : 0;

  return (
    <div className="w-full space-y-2.5 text-start">
      <div className="bg-surface-900 border border-emerald-500/35 rounded-2xl p-4 space-y-2.5">
        <div className="flex items-end justify-between gap-2">
          <div>
            <div className="text-3xl font-extrabold text-emerald-400 leading-none">+{xp?.total ?? 0}</div>
            <div className="text-2xs text-slate-400 mt-1">{t(lang, 'rewardXp')}</div>
          </div>
          {data.levelAfter > data.levelBefore && (
            <span className="px-3 py-1.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 text-xs font-bold">
              {tf(lang, 'rewardLevelUp', { n: data.levelAfter })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-slate-400">
          {parts
            .filter(([, value]) => value > 0)
            .map(([key, value]) => (
              <span key={key}>
                {t(lang, key)} <bdi className="font-semibold text-slate-200">+{value}</bdi>
              </span>
            ))}
        </div>
        {scoreAfter !== null && (
          <div className="flex items-center gap-2 text-xs text-slate-300 pt-2 border-t border-slate-800">
            <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {t(lang, 'ironScore')} <strong className="text-white">{scoreAfter}</strong>{' '}
              <bdi className="text-slate-400">({change >= 0 ? `+${change}` : change})</bdi> · {rankName(lang, data.rankAfter)}
            </span>
          </div>
        )}
      </div>

      {records.length > 0 && (
        <div className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Medal className="w-4 h-4 text-amber-400" /> {t(lang, 'rewardRecords')}
          </h3>
          {records.map((r) => {
            const { best, before } = recordText(r, profile.unitSystem, lang);
            return (
              <div key={r.exerciseId} className="flex flex-wrap justify-between gap-x-3 text-xs">
                <span className="text-slate-200" dir="auto">{db.getExerciseById(r.exerciseId)?.name}</span>
                <span className="text-end ms-auto">
                  <bdi className="font-semibold text-white">{best}</bdi>
                  <span className="block text-3xs text-slate-400">{before}</span>
                </span>
              </div>
            );
          })}
        </div>
      )}

      {badges.length > 0 && (
        <div className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Award className="w-4 h-4 text-emerald-400" /> {t(lang, 'rewardBadges')}
          </h3>
          {badges.map((id) => (
            <div key={id} className="text-xs">
              <div className="font-semibold text-slate-100">{t(lang, `badge_${id}` as TranslationKey)}</div>
              <div className="text-slate-400">{t(lang, `badge_${id}_how` as TranslationKey)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
