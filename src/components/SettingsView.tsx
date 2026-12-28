import { useMemo, useState } from 'react';
import { Bell, Bot, Copy, DatabaseBackup, Download, Share2, Type, Upload, UserRound } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { buildTrainingLog } from '../engine/trainingLog';
import { t, tf } from '../i18n/translations';
import { saveFile } from '../native';
import type { AppLanguage } from '../types/domain';
import { BodyProfileForm } from './BodyProfileForm';
import { chip, quietButton, Section, Stepper } from './ui';
import { useForecast, useTodayPlan } from './useTodayPlan';

const TEXT_SIZES = [
  { scale: 1, label: 'size_1' },
  { scale: 1.15, label: 'size_2' },
  { scale: 1.3, label: 'size_3' },
  { scale: 1.5, label: 'size_4' },
] as const;

export function SettingsView() {
  const { db, profile, lang, setLanguage, audioCoachEnabled, setAudioCoachEnabled, refresh, updateToday } = useApp();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const size = TEXT_SIZES.reduce((best, s) =>
    Math.abs(s.scale - profile.textScale) < Math.abs(best.scale - profile.textScale) ? s : best,
  );

  const update = (patch: Parameters<typeof db.updateUserProfile>[0]) => {
    db.updateUserProfile(patch);
    refresh();
  };

  const saveBackup = async (type: 'sqlite' | 'json') => {
    try {
      const blob =
        type === 'sqlite'
          ? new Blob([db.exportSqliteBytes().slice().buffer], { type: 'application/x-sqlite3' })
          : new Blob([db.exportJsonBackup()], { type: 'application/json' });
      await saveFile(`ironpulse-backup-${new Date().toISOString().slice(0, 10)}.${type}`, blob);
      setMessage(null);
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const restore = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.name.endsWith('.json')) db.importJsonBackup(await file.text());
      else await db.importSqliteBytes(new Uint8Array(await file.arrayBuffer()));
      // Today's edits point at the plan that was just replaced
      updateToday({ slotId: null, exercises: null });
      refresh();
      setMessage({ ok: true, text: t(lang, 'backupRestored') });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="space-y-3">
      <Section id="settings.display" title={t(lang, 'setDisplay')} summary={t(lang, size.label)} icon={Type} defaultOpen>
        <div role="group" aria-label={t(lang, 'textSize')} className="grid grid-cols-2 gap-2">
          {TEXT_SIZES.map((s) => (
            <button
              key={s.scale}
              type="button"
              aria-pressed={s === size}
              onClick={() => update({ textScale: s.scale })}
              className={`${chip(s === size)} min-h-[4rem] flex flex-col items-center justify-center`}
            >
              {/* Shown at its real size, whatever is chosen now */}
              <span aria-hidden="true" className="font-bold leading-none" style={{ fontSize: `${s.scale}rem` }}>
                Aa
              </span>
              <span className="mt-1.5">{t(lang, s.label)}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label={t(lang, 'languageLabel')} className="grid grid-cols-2 gap-2">
          {(['en', 'he'] as AppLanguage[]).map((l) => (
            <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLanguage(l)} className={`${chip(lang === l)} min-h-[2.75rem]`}>
              {l === 'en' ? 'English' : 'עברית'}
            </button>
          ))}
        </div>
      </Section>

      <Section id="settings.training" title={t(lang, 'setTraining')} icon={Bell}>
        <div role="group" aria-label={t(lang, 'units')}>
          <div className="text-2xs text-slate-400 mb-1">{t(lang, 'units')}</div>
          <div className="grid grid-cols-2 gap-2">
            {(['kg', 'lb'] as const).map((u) => (
              <button key={u} type="button" aria-pressed={profile.unitSystem === u} onClick={() => update({ unitSystem: u })} className={`${chip(profile.unitSystem === u)} min-h-[2.75rem]`}>
                {u}
              </button>
            ))}
          </div>
        </div>
        <Stepper
          label={t(lang, 'cardioTarget')}
          value={profile.aerobicWeeklyTargetMin}
          onStep={(d) => update({ aerobicWeeklyTargetMin: Math.max(0, profile.aerobicWeeklyTargetMin + d * 10) })}
          onType={(n) => update({ aerobicWeeklyTargetMin: Math.min(2000, Math.round(n)) })}
        />
        <Toggle label={t(lang, 'audioCoachLabel')} checked={audioCoachEnabled} onChange={setAudioCoachEnabled} />
        <Toggle label={t(lang, 'keepVideos')} checked={profile.keepFormVideos} onChange={(on) => update({ keepFormVideos: on })} />
      </Section>

      <Section id="settings.body" title={t(lang, 'profileTitle')} icon={UserRound}>
        <p className="text-xs text-slate-400">{t(lang, 'profileWhy')}</p>
        <BodyProfileForm key={profile.unitSystem} />
      </Section>

      <Section id="settings.ai-text" title={t(lang, 'aiTitle')} icon={Bot}>
        <TrainingText />
      </Section>

      <Section id="settings.backup" title={t(lang, 'backupTitle')} icon={DatabaseBackup}>
        <p className="text-xs text-slate-400">{t(lang, 'backupHint')}</p>
        <div className="flex flex-wrap gap-2">
          {(['sqlite', 'json'] as const).map((type) => (
            <button key={type} type="button" onClick={() => void saveBackup(type)} className={`${quietButton} flex-1`}>
              <Download className="w-4 h-4 text-emerald-400" /> {t(lang, type === 'sqlite' ? 'backupSqlite' : 'backupJson')}
            </button>
          ))}
        </div>
        <label className={`${quietButton} w-full cursor-pointer`}>
          <Upload className="w-4 h-4 text-emerald-400" /> {t(lang, 'backupRestore')}
          <input
            type="file"
            accept=".sqlite,.db,.json"
            className="hidden"
            onChange={(e) => {
              void restore(e.target.files?.[0]);
              // Choosing the same file again must work too
              e.target.value = '';
            }}
          />
        </label>
        {message && (
          <p role="status" className={`text-xs ${message.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{message.text}</p>
        )}
      </Section>
    </div>
  );
}

/** The training log as a short text, for an AI outside of the app. Mounted only while the section is open. */
function TrainingText() {
  const { db, version, lang, activeGymId } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const days = useForecast(useTodayPlan());
  const text = useMemo(() => buildTrainingLog(db, activeGymId, { days }), [db, version, activeGymId, days]);

  const run = async (work: () => Promise<void>, done: string | null) => {
    try {
      await work();
      setStatus(done);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };
  const name = `ironpulse-training-${new Date().toISOString().slice(0, 10)}.txt`;

  return (
    <>
      <p className="text-xs text-slate-400">
        {t(lang, 'aiHint')} ({tf(lang, 'aiSize', { n: Math.max(1, Math.round(new Blob([text]).size / 1000)) })})
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void run(() => saveFile(name, new Blob([text], { type: 'text/plain' })), null)} className={`${quietButton} flex-1`}>
          <Share2 className="w-4 h-4 text-emerald-400" /> {t(lang, 'aiShare')}
        </button>
        <button type="button" onClick={() => void run(() => navigator.clipboard.writeText(text), t(lang, 'bridgeCopied'))} className={`${quietButton} flex-1`}>
          <Copy className="w-4 h-4 text-emerald-400" /> {t(lang, 'aiCopy')}
        </button>
      </div>
      {status && <p role="status" className="text-xs text-slate-300">{status}</p>}
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="min-h-[2.75rem] flex items-center gap-3 text-sm text-slate-200 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-5 h-5 shrink-0 accent-emerald-500" />
      {label}
    </label>
  );
}
