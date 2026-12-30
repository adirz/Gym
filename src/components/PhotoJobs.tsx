import { useEffect, useState } from 'react';
import { Check, Clock, Loader2, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { TRIES } from '../ai/askAi';
import type { PhotoJob } from '../ai/photoQueue';
import { useApp } from '../context/AppContext';
import { usePhotos } from '../context/PhotoContext';
import { loadMediaObjectUrl } from '../db/storage';
import { t, tf } from '../i18n/translations';
import { mainButton, quietButton } from './ui';

/** Address of a photo on this phone, null while it loads and when it is not here. */
export function useStoredPhoto(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }
    let gone = false;
    let made: string | null = null;
    void loadMediaObjectUrl(path).then((u) => {
      made = u;
      if (gone && u) URL.revokeObjectURL(u);
      else setUrl(u);
    });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return url;
}

export function StoredPhoto({ path, className }: { path: string; className: string }) {
  const url = useStoredPhoto(path);
  return url ? <img src={url} alt="" className={className} /> : <div className={`${className} bg-surface-800`} />;
}

/** Every machine photo that is not an exercise yet: what is happening with it and what can be done. */
export function PhotoJobs({ onFillIn }: { onFillIn: (job: PhotoJob) => void }) {
  const { lang, setActiveTab, setCoachSection } = useApp();
  const { jobs, canRecognize, retry, remove } = usePhotos();
  const [asking, setAsking] = useState<string | null>(null);

  const status = (job: PhotoJob): string => {
    if (job.state === 'found') {
      return job.existing ? tf(lang, 'photoHave', { name: job.existing }) : tf(lang, 'photoFound', { name: job.name ?? '' });
    }
    if (job.state === 'working') return job.attempt > 1 ? tf(lang, 'photoAgain', { n: job.attempt, m: TRIES }) : t(lang, 'photoWorking');
    if (job.state === 'failed') return job.error ?? '';
    if (!canRecognize) return t(lang, 'photoNoAi');
    return t(lang, !navigator.onLine || job.error ? 'photoOffline' : 'photoInLine');
  };

  return (
    <>
      {jobs.map((job) => {
        const stuck = job.state === 'failed' || job.state === 'waiting';
        return (
          <div key={job.id} className="bg-surface-900 border border-slate-800 rounded-2xl p-3 space-y-3">
            <div className="flex items-center gap-3">
              <StoredPhoto path={job.photoPath} className="w-16 h-16 shrink-0 rounded-xl object-cover" />
              <p role={job.state === 'failed' || job.existing ? 'alert' : 'status'} className={`flex-1 min-w-0 text-sm ${job.state === 'failed' ? 'text-rose-300' : job.existing ? 'text-amber-200' : 'text-slate-200'}`} dir="auto">
                {status(job)}
              </p>
              {job.state === 'working' && <Loader2 className="w-5 h-5 shrink-0 animate-spin text-emerald-400" />}
              {job.state === 'waiting' && <Clock className="w-5 h-5 shrink-0 text-slate-500" />}
            </div>
            {job.state === 'found' && (
              <button
                type="button"
                onClick={() => {
                  setCoachSection('coach_api');
                  setActiveTab('coach');
                }}
                className={mainButton}
              >
                <Check className="w-5 h-5" /> {t(lang, job.existing ? 'photoCompare' : 'photoCheck')}
              </button>
            )}
            {stuck && (
              <div className="flex flex-wrap gap-2">
                {canRecognize && (
                  <button type="button" onClick={() => retry(job.id)} className={`${quietButton} flex-1`}>
                    <RotateCcw className="w-4 h-4 text-emerald-400" /> {t(lang, 'tryAgain')}
                  </button>
                )}
                <button type="button" onClick={() => onFillIn(job)} className={`${quietButton} flex-1`}>
                  <Pencil className="w-4 h-4 text-emerald-400" /> {t(lang, 'photoFillIn')}
                </button>
                <button
                  type="button"
                  aria-label={t(lang, 'photoDelete')}
                  onClick={() => (asking === job.id ? remove(job.id) : setAsking(job.id))}
                  className={`${quietButton} ${asking === job.id ? '!text-rose-300' : ''}`}
                >
                  <Trash2 className="w-4 h-4" /> {asking === job.id && t(lang, 'photoDelete')}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
