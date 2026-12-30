import { useApp } from '../context/AppContext';
import { t, tf } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { ExerciseSchematic } from './ExerciseSchematic';
import { StoredPhoto } from './PhotoJobs';
import { chip } from './ui';

export type SameOrNot = 'same' | 'different';

/** Says that an exercise is already there, shows both, and lets the user decide whether it is the same machine. */
export function AlreadyHave({
  existing,
  photoPath,
  difference,
  choice,
  onChoose,
}: {
  existing: Exercise;
  photoPath: string | null;
  /** What the AI sees that is different. */
  difference?: string;
  choice: SameOrNot | null;
  onChoose: (choice: SameOrNot) => void;
}) {
  const { lang } = useApp();
  return (
    <div role="alert" className="rounded-2xl bg-amber-500/10 border border-amber-500/40 p-3 space-y-3">
      <p className="text-sm font-semibold text-amber-100">
        {t(lang, 'haveAlready')} <bdi>{existing.name}</bdi>
      </p>
      <div className="flex gap-4 text-2xs text-slate-300">
        {photoPath && (
          <div className="flex flex-col gap-1">
            <StoredPhoto path={photoPath} className="w-20 h-20 rounded-2xl object-cover" />
            <p>{t(lang, 'haveNew')}</p>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <ExerciseSchematic exercise={existing} size="md" />
          <p>{t(lang, 'haveOld')}</p>
        </div>
      </div>
      {difference && <p className="text-xs text-slate-200" dir="auto">{difference}</p>}
      <div role="group" aria-label={t(lang, 'haveAsk')} className="space-y-1.5">
        <p className="text-sm text-slate-100">{t(lang, 'haveAsk')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={choice === 'same'} onClick={() => onChoose('same')} className={`${chip(choice === 'same')} flex-1 min-h-[2.75rem]`}>
            {t(lang, 'haveSame')}
          </button>
          <button type="button" aria-pressed={choice === 'different'} onClick={() => onChoose('different')} className={`${chip(choice === 'different')} flex-1 min-h-[2.75rem]`}>
            {t(lang, 'haveDifferent')}
          </button>
        </div>
      </div>
      {choice && (
        <p className="text-xs text-slate-300">
          {choice === 'different' ? t(lang, 'haveDifferentHint') : tf(lang, photoPath ? 'haveSamePhotoHint' : 'haveSameHint', { ex: existing.name })}
        </p>
      )}
    </div>
  );
}
