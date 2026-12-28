import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { loadMediaObjectUrl } from '../db/storage';
import { getRoleLabel, t } from '../i18n/translations';
import {
  getMuscleLabel,
  type AppLanguage,
  type Exercise,
  type ExerciseMuscle,
} from '../types/domain';
import { ExerciseDemoModal } from './ExerciseDemoModal';
import { ExerciseSketch } from './sketch/ExerciseSketch';

/**
 * Sketch of the exercise so the user immediately recognizes the setup, the movement
 * and the muscles it works. Tapping it plays the movement.
 * If the user snapped a real photo of the machine, displays that photo instead.
 */
export function ExerciseSchematic({
  exercise,
  size = 'md',
}: {
  exercise: Exercise;
  size?: 'xs' | 'sm' | 'md';
}) {
  const { lang } = useApp();
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [showDemo, setShowDemo] = useState(false);

  useEffect(() => {
    if (!exercise.photoPath) {
      setPhotoUrl(null);
      return;
    }
    let url: string | null = null;
    loadMediaObjectUrl(exercise.photoPath).then((u) => {
      url = u;
      setPhotoUrl(u);
    });
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [exercise.photoPath]);

  const dims = {
    xs: 'w-11 h-11 rounded-lg',
    sm: 'w-14 h-14 rounded-xl',
    md: 'w-20 h-20 rounded-2xl',
  }[size];

  return (
    <>
      <button
        type="button"
        onClick={() => setShowDemo(true)}
        aria-label={`${t(lang, 'demoPlay')}: ${exercise.name}`}
        className={`${dims} relative shrink-0 overflow-hidden bg-surface-950 border border-slate-800 hover:border-emerald-500/60 transition`}
      >
        {photoUrl ? (
          <img src={photoUrl} alt="" className="w-full h-full object-cover" />
        ) : (
          <ExerciseSketch exercise={exercise} />
        )}
        {size !== 'xs' && (
          <span className="absolute bottom-0.5 end-0.5 w-4 h-4 rounded-full bg-surface-950/80 text-emerald-300 flex items-center justify-center">
            <Play className="w-2.5 h-2.5 fill-current" />
          </span>
        )}
      </button>
      {showDemo && <ExerciseDemoModal exercise={exercise} onClose={() => setShowDemo(false)} />}
    </>
  );
}

/** The main muscles in one quiet line. The full list is behind "More". */
export function mainMusclesText(muscles: ExerciseMuscle[], lang: AppLanguage): string {
  return muscles
    .filter((m) => m.role === 'primary')
    .map((m) => getMuscleLabel(m.muscleGroup, lang))
    .join(', ');
}

/**
 * Displays exact anatomical sub-muscles worked by a set/exercise:
 * Primary movers (emerald), Add-on synergists (sky), and Stabilizers (slate).
 */
export function MuscleBreakdownPills({
  muscles,
  lang,
  compact = false,
}: {
  muscles: ExerciseMuscle[];
  lang: AppLanguage;
  compact?: boolean;
}) {
  if (!muscles || muscles.length === 0) return null;

  const sorted = [...muscles].sort((a, b) => b.activationWeight - a.activationWeight);
  const shown = compact ? sorted.slice(0, 4) : sorted;

  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((mu) => {
        const cls =
          mu.role === 'primary'
            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
            : mu.role === 'secondary'
              ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
              : 'bg-slate-800/80 text-slate-400 border-slate-700/60';
        const pct = Math.round(mu.activationWeight * 100);
        return (
          <span
            key={`${mu.muscleGroup}_${mu.role}`}
            title={mu.workWay || getRoleLabel(mu.role, lang)}
            className={`inline-flex items-center gap-1 text-3xs px-1.5 py-0.5 rounded-md border ${cls}`}
          >
            <span className="font-semibold">{getMuscleLabel(mu.muscleGroup, lang)}</span>
            <span className="opacity-75">
              {mu.role === 'primary' ? getRoleLabel('primary', lang) : `${pct}% ${getRoleLabel(mu.role, lang)}`}
            </span>
          </span>
        );
      })}
    </div>
  );
}
