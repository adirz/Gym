import { useMemo, useState, type ReactNode } from 'react';
import { Activity, Award, Check, CircleHelp, Dumbbell, Flame, Lock, Medal, Scale, Target } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { exactWeight } from '../engine/load';
import {
  RANKS,
  SCORE_WEIGHTS,
  SESSIONS_FOR_FULL_CONSISTENCY,
  SESSIONS_PER_STREAK_WEEK,
  type Achievement,
  type FamilyScore,
  type Progress,
} from '../engine/progress';
import type { StrengthFamily } from '../engine/standards';
import { MUSCLE_SET_TARGETS_10D } from '../engine/volumeTargets';
import { t, tf, type TranslationKey } from '../i18n/translations';
import { ALL_MUSCLE_GROUPS, getMuscleLabel } from '../types/domain';
import { BodyProfileForm, TABLE_LABEL } from './BodyProfileForm';
import { ProgressChart } from './ProgressChart';
import { recordText, roundWeight } from './progressText';
import { Meter, rankName, useProgress } from './ScoreCard';
import { field, quietButton, Section } from './ui';

export function ProgressView() {
  const { lang } = useApp();
  const progress = useProgress();

  return (
    <div className="space-y-3 pb-8">
      <h1 className="text-xl font-bold text-white">{t(lang, 'progressTitle')}</h1>
      <ScoreSection progress={progress} />
      <LevelSection progress={progress} />
      <ChartSection progress={progress} />
      {progress.ironScore !== null && <PartsSection progress={progress} />}
      <FamiliesSection progress={progress} />
      <BalanceSection progress={progress} />
      <RecordsSection progress={progress} />
      <BadgesSection progress={progress} />
      <BodyweightSection />
      <HowSection />
    </div>
  );
}

function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-3">
      {title && (
        <h2 className="font-semibold text-sm text-white">{title}</h2>
      )}
      {children}
    </section>
  );
}

function ScoreSection({ progress }: { progress: Progress }) {
  const { lang } = useApp();
  const { ironScore, nextRank } = progress;

  if (ironScore === null) {
    return (
      <Card title={t(lang, 'profileTitle')}>
        <p className="text-xs text-slate-400">{t(lang, 'scoreLocked')}</p>
        <BodyProfileForm />
      </Card>
    );
  }

  return (
    <Card>
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-slate-400">{t(lang, 'ironScore')}</div>
          <div className="flex items-baseline gap-2">
            <span className="text-5xl font-extrabold text-white leading-tight">{ironScore}</span>
            <span className="text-xs text-slate-400">{t(lang, 'ironOutOf')}</span>
          </div>
        </div>
        <div className="text-end">
          <div className="text-base font-bold text-emerald-300">{rankName(lang, progress.rank)}</div>
          <div className="text-2xs text-slate-400">
            {nextRank
              ? tf(lang, 'rankTo', { n: nextRank.pointsToGo, rank: rankName(lang, nextRank.id) })
              : t(lang, 'rankTop')}
          </div>
        </div>
      </div>

      {/* Score on the 0-1000 scale; gaps mark where each rank starts */}
      <div className="flex gap-0.5" aria-hidden="true">
        {RANKS.map((r, i) => {
          const end = RANKS[i + 1]?.min ?? 1000;
          return (
            <div key={r.id} style={{ flexGrow: end - r.min, flexBasis: 0 }}>
              <Meter value={ironScore - r.min} max={end - r.min} />
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** What the score is made of, and the details it is compared by. */
function PartsSection({ progress }: { progress: Progress }) {
  const { lang, profile } = useApp();
  const [editing, setEditing] = useState(false);
  const parts: { key: TranslationKey; value: number; desc: string; weight: number }[] = [
    { key: 'partStrength', value: progress.strength, desc: t(lang, 'partStrengthDesc'), weight: SCORE_WEIGHTS.strength },
    { key: 'partBalance', value: progress.balance, desc: t(lang, 'partBalanceDesc'), weight: SCORE_WEIGHTS.balance },
    {
      key: 'partConsistency',
      value: progress.consistency,
      desc: tf(lang, 'partConsistencyDesc', { n: progress.sessions28d, m: SESSIONS_FOR_FULL_CONSISTENCY }),
      weight: SCORE_WEIGHTS.consistency,
    },
  ];

  return (
    <Section id="progress.parts" title={t(lang, 'partsTitle')} icon={Target}>
      <div className="space-y-2.5 pt-1">
        {parts.map((p) => (
          <div key={p.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-medium text-slate-200">
                {t(lang, p.key)} <span className="text-slate-500">{Math.round(p.weight * 100)}%</span>
              </span>
              <span className="font-semibold text-white tabular-nums">{p.value}</span>
            </div>
            <Meter value={p.value} max={1000} />
            <div className="text-2xs text-slate-400">{p.desc}</div>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-400">
        {tf(lang, 'comparedWith', {
          table: t(lang, TABLE_LABEL[profile.strengthReference]),
          w: `${exactWeight(profile.bodyweightKg, profile.unitSystem)} ${profile.unitSystem}`,
          a: progress.age ?? '',
        })}
      </p>
      <button type="button" onClick={() => setEditing((v) => !v)} className={`${quietButton} w-full`}>
        {t(lang, editing ? 'cancel' : 'edit')}
      </button>
      {editing && <BodyProfileForm onSaved={() => setEditing(false)} />}
    </Section>
  );
}

function LevelSection({ progress }: { progress: Progress }) {
  const { lang } = useApp();
  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <span className="text-base font-bold text-white">
          {t(lang, 'level')} {progress.level}
        </span>
        <span className="text-xs text-slate-300 flex items-center gap-1.5">
          <Flame className={`w-4 h-4 ${progress.weekStreak > 0 ? 'text-amber-400' : 'text-slate-600'}`} />
          {progress.weekStreak > 0 ? tf(lang, 'streakWeeks', { n: progress.weekStreak }) : t(lang, 'streakNone')}
        </span>
      </div>
      <Meter value={progress.xpIntoLevel} max={progress.xpForNextLevel} />
      <div className="flex justify-between gap-2 text-2xs text-slate-400">
        <span>
          {tf(lang, 'xpToNext', { n: progress.xpForNextLevel - progress.xpIntoLevel, l: progress.level + 1 })}
        </span>
        <span>{tf(lang, 'weekSessions', { n: progress.sessionsThisWeek, m: SESSIONS_PER_STREAK_WEEK })}</span>
      </div>
    </Card>
  );
}

const familyName = (family: StrengthFamily) => `fam_${family}` as TranslationKey;
const levelName = (score: number) => `std_${Math.min(5, Math.floor(score / 200))}` as TranslationKey;

function FamiliesSection({ progress }: { progress: Progress }) {
  const { db, lang, profile } = useApp();
  const unit = profile.unitSystem;

  const row = (f: FamilyScore) => (
    <div key={f.family} className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-slate-200">{t(lang, familyName(f.family))}</span>
        <span className="font-bold text-white tabular-nums">
          {f.e1rmKg === null ? '–' : <bdi>{f.isConverted && '≈ '}{roundWeight(f.e1rmKg, unit)}</bdi>}
        </span>
      </div>
      {f.e1rmKg === null ? (
        <div className="text-2xs text-slate-500">{t(lang, 'famNone')}</div>
      ) : (
        <>
          {!progress.needsProfile && <Meter value={f.score} max={1000} />}
          <div className="flex justify-between gap-3 text-2xs text-slate-400">
            {!progress.needsProfile && <span>{t(lang, levelName(f.score))} · {f.score}</span>}
            {!progress.needsProfile && (
              <span className="text-end">
                {f.nextTargetKg === null || f.nextTargetScore === null
                  ? t(lang, 'famTop')
                  : tf(lang, 'famNext', { w: roundWeight(f.nextTargetKg, unit), s: f.nextTargetScore })}
              </span>
            )}
          </div>
          {(f.isConverted || f.family === 'pullup') && (
            <div className="text-2xs text-slate-500">
              {[
                f.family === 'pullup' ? t(lang, 'famBodyIncluded') : null,
                f.isConverted && f.exerciseId
                  ? tf(lang, 'famConverted', { ex: db.getExerciseById(f.exerciseId)?.name ?? '' })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <Section id="progress.lifts" title={t(lang, 'familiesTitle')} summary={t(lang, 'familiesSub')} icon={Dumbbell}>
      {progress.families.map(row)}
    </Section>
  );
}

function ChartSection({ progress }: { progress: Progress }) {
  const { lang, profile } = useApp();
  const unit = profile.unitSystem;
  const families = progress.families.filter((f) => f.e1rmKg !== null).map((f) => f.family);
  const [picked, setPicked] = useState<'score' | StrengthFamily>('score');
  const [asTable, setAsTable] = useState(false);
  const metric = picked === 'score' && progress.needsProfile ? families[0] : picked;

  const points = useMemo(
    () =>
      progress.timeline.flatMap((p) => {
        const value = metric === 'score' ? p.strength : metric ? p.e1rm[metric] : undefined;
        return value == null ? [] : [{ date: p.date, value: metric === 'score' ? value : exactWeight(value, unit) }];
      }),
    [progress.timeline, metric, unit],
  );
  const formatValue = (v: number) => (metric === 'score' ? String(Math.round(v)) : `${Math.round(v)} ${unit}`);
  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
  const label = metric === 'score' ? t(lang, 'chartScore') : metric ? t(lang, familyName(metric)) : '';

  return (
    <Card title={t(lang, 'chartTitle')}>
      {points.length === 0 ? (
        <p className="text-xs text-slate-400">{t(lang, 'chartEmpty')}</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <select
              value={metric}
              onChange={(e) => setPicked(e.target.value as 'score' | StrengthFamily)}
              aria-label={t(lang, 'chartTitle')}
              className={`flex-1 ${field}`}
            >
              {!progress.needsProfile && <option value="score">{t(lang, 'chartScore')}</option>}
              {families.map((f) => (
                <option key={f} value={f}>
                  {t(lang, familyName(f))} ({unit})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setAsTable((v) => !v)}
              className={`${quietButton} shrink-0`}
            >
              {t(lang, asTable ? 'chartGraph' : 'chartTable')}
            </button>
          </div>
          {asTable ? (
            <div className="max-h-56 overflow-y-auto">
              <table className="w-full text-xs text-start">
                <thead className="text-slate-400">
                  <tr>
                    <th className="text-start font-medium py-1">{t(lang, 'chartDate')}</th>
                    <th className="text-end font-medium py-1">{label}</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {[...points].reverse().map((p, i) => (
                    <tr key={i} className="border-t border-slate-800">
                      <td className="py-1.5 text-slate-300">{formatDate(p.date)}</td>
                      <td className="py-1.5 text-end font-semibold text-white"><bdi>{formatValue(p.value)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ProgressChart points={points} label={label} formatValue={formatValue} formatDate={formatDate} />
          )}
          {points.length === 1 && <p className="text-2xs text-slate-400">{t(lang, 'chartOnePoint')}</p>}
        </>
      )}
    </Card>
  );
}

function BalanceSection({ progress }: { progress: Progress }) {
  const { lang } = useApp();
  const rows = ALL_MUSCLE_GROUPS.map((mg) => {
    const done = progress.muscleSets10d.get(mg) ?? 0;
    const min = MUSCLE_SET_TARGETS_10D[mg]?.min ?? 0;
    return { mg, done, min, ratio: min > 0 ? done / min : 1 };
  });
  const behind = rows.filter((r) => r.ratio < 1).sort((a, b) => a.ratio - b.ratio);

  return (
    <Section
      id="progress.balance"
      title={t(lang, 'balanceTitle')}
      summary={tf(lang, 'balanceOnTarget', { n: rows.length - behind.length, m: rows.length })}
      icon={Activity}
    >
      {behind.length === 0 ? (
        <p className="text-xs text-emerald-300 flex items-center gap-1.5">
          <Check className="w-4 h-4" /> {t(lang, 'balanceAll')}
        </p>
      ) : (
        <>
          <div className="text-2xs text-slate-400">{t(lang, 'balanceBehind')}</div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8em),1fr))] text-sm gap-x-4 gap-y-2.5">
            {behind.map((r) => (
              <div key={r.mg} className="space-y-1">
                <div className="text-xs text-slate-200">{getMuscleLabel(r.mg, lang)}</div>
                <Meter value={r.done} max={r.min} />
                <div className="text-3xs text-slate-400">
                  {tf(lang, 'setsOf', { a: Math.round(r.done * 10) / 10, b: r.min })}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  );
}

function RecordsSection({ progress }: { progress: Progress }) {
  const { db, lang, profile } = useApp();
  const latest = [...progress.records].reverse().slice(0, 8);
  return (
    <Section id="progress.records" title={t(lang, 'recordsTitle')} summary={progress.records.length || undefined} icon={Medal}>
      {latest.length === 0 ? (
        <p className="text-xs text-slate-400">{t(lang, 'recordsNone')}</p>
      ) : (
        <div className="divide-y divide-slate-800">
          {latest.map((r) => {
            const { best, before } = recordText(r, profile.unitSystem, lang);
            return (
              <div key={`${r.workoutId}_${r.exerciseId}`} className="py-2 first:pt-0 last:pb-0 flex justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-slate-200" dir="auto">{db.getExerciseById(r.exerciseId)?.name}</div>
                  <div className="text-2xs text-slate-500">{new Date(r.date).toLocaleDateString()}</div>
                </div>
                <div className="text-end shrink-0 max-w-[55%]">
                  <bdi className="font-bold text-white">{best}</bdi>
                  <div className="text-2xs text-slate-400">{before}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

function BadgesSection({ progress }: { progress: Progress }) {
  const { lang } = useApp();
  const sorted = [...progress.achievements].sort(
    (a, b) => Number(b.unlocked) - Number(a.unlocked) || b.current / b.target - a.current / a.target,
  );
  const badge = (a: Achievement) => (
    <div
      key={a.id}
      className={`rounded-xl border p-2.5 space-y-1.5 ${
        a.unlocked ? 'bg-emerald-500/10 border-emerald-500/35' : 'bg-surface-950/70 border-slate-800'
      }`}
    >
      <div className="flex items-start gap-1.5">
        {a.unlocked ? (
          <Award className="w-4 h-4 text-emerald-400 shrink-0" />
        ) : (
          <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
        )}
        <span className={`text-xs font-semibold ${a.unlocked ? 'text-white' : 'text-slate-300'}`}>
          {t(lang, `badge_${a.id}` as TranslationKey)}
        </span>
      </div>
      <div className="text-2xs text-slate-400">{t(lang, `badge_${a.id}_how` as TranslationKey)}</div>
      {!a.unlocked && (
        <>
          <Meter value={a.current} max={a.target} />
          <div className="text-3xs text-slate-500 tabular-nums">
            <bdi>{a.current} / {a.target}</bdi>
          </div>
        </>
      )}
    </div>
  );
  return (
    <Section
      id="progress.badges"
      title={t(lang, 'badgesTitle')}
      summary={tf(lang, 'badgesCount', { n: sorted.filter((a) => a.unlocked).length, m: sorted.length })}
      icon={Award}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9em),1fr))] text-sm gap-2">{sorted.map(badge)}</div>
    </Section>
  );
}

function BodyweightSection() {
  const { db, version, lang, profile } = useApp();
  const [editing, setEditing] = useState(false);
  const log = useMemo(() => db.listBodyweightLog().slice(-6).reverse(), [db, version]);
  if (log.length === 0) return null;
  return (
    <Section
      id="progress.body"
      title={t(lang, 'bodyTitle')}
      summary={<bdi>{exactWeight(log[0].weightKg, profile.unitSystem)} {profile.unitSystem}</bdi>}
      icon={Scale}
    >
      <button type="button" onClick={() => setEditing((v) => !v)} className={`${quietButton} w-full`}>
        {t(lang, editing ? 'cancel' : 'bodyUpdate')}
      </button>
      {editing && <BodyProfileForm onSaved={() => setEditing(false)} />}
      <div className="space-y-1.5">
        {log.map((e) => (
          <div key={e.id} className="flex items-center justify-between text-xs">
            <span className="text-slate-400">{new Date(e.recordedAt).toLocaleDateString(lang)}</span>
            <bdi className="font-semibold text-white tabular-nums">
              {exactWeight(e.weightKg, profile.unitSystem)} {profile.unitSystem}
            </bdi>
          </div>
        ))}
      </div>
    </Section>
  );
}

function HowSection() {
  const { lang } = useApp();
  return (
    <Section id="progress.how" title={t(lang, 'howTitle')} icon={CircleHelp}>
      <div className="space-y-2 text-xs text-slate-300">
        <p>{t(lang, 'howScore')}</p>
        <p>{t(lang, 'howStandards')}</p>
        <p>{t(lang, 'howXp')}</p>
        <p>{tf(lang, 'howStreak', { m: SESSIONS_PER_STREAK_WEEK })}</p>
      </div>
    </Section>
  );
}
