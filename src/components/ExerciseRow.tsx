import type { ReactNode } from 'react';
import { ArrowDown, ArrowLeftRight, ArrowUp, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { ExerciseSchematic } from './ExerciseSchematic';
import { Chevron, quietButton } from './ui';

/** One exercise as a line; tapping it opens what can be changed. */
export function ExerciseRow({
  exercise,
  badge,
  summary,
  open,
  onToggle,
  children,
}: {
  exercise: Exercise;
  badge?: string | null;
  summary: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-xl border ${open ? 'bg-surface-800/60 border-slate-700' : 'border-transparent'}`}>
      <div className="flex items-center gap-2.5 ps-1.5">
        <ExerciseSchematic exercise={exercise} size="xs" />
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex-1 min-w-0 min-h-[3.5rem] py-2 pe-2 flex items-center gap-2 text-start">
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold text-slate-100" dir="auto">
              {exercise.name}
              {badge && <span className="ms-1.5 text-2xs font-bold text-purple-300">{badge}</span>}
            </span>
            <span className="block text-xs text-slate-400">{summary}</span>
          </span>
          <Chevron open={open} />
        </button>
      </div>
      {open && <div className="px-3 pb-3 pt-1 space-y-3">{children}</div>}
    </div>
  );
}

export function RowActions({
  onSwap,
  onMove,
  onRemove,
  isFirst,
  isLast,
}: {
  onSwap: () => void;
  onMove: (by: 1 | -1) => void;
  onRemove: () => void;
  isFirst: boolean;
  isLast: boolean;
}) {
  const { lang } = useApp();
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={onSwap} className={`${quietButton} flex-1`}>
        <ArrowLeftRight className="w-4 h-4 text-emerald-400" /> {t(lang, 'swap')}
      </button>
      <button type="button" disabled={isFirst} onClick={() => onMove(-1)} className={quietButton} aria-label={t(lang, 'moveUp')}>
        <ArrowUp className="w-4 h-4" />
      </button>
      <button type="button" disabled={isLast} onClick={() => onMove(1)} className={quietButton} aria-label={t(lang, 'moveDown')}>
        <ArrowDown className="w-4 h-4" />
      </button>
      <button type="button" onClick={onRemove} className={`${quietButton} !text-rose-300`} aria-label={t(lang, 'remove')}>
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}
