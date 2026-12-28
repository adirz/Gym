import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { computeBiomechanicalSimilarity, findEquivalentAlternatives } from '../engine/alternatives';
import { exactWeight } from '../engine/load';
import { equipmentLabel } from '../engine/searchExercises';
import { t, tf } from '../i18n/translations';
import type { AlternativeCandidate, Exercise } from '../types/domain';
import { ExercisePicker } from './ExercisePicker';
import { ExerciseSchematic, mainMusclesText } from './ExerciseSchematic';
import { quietButton, Sheet } from './ui';

interface SwapExerciseModalProps {
  sourceExercise: Exercise;
  sourceWeightKg: number;
  targetReps: number;
  /** Offers to change the plan too. Off when the exercise is not part of it. */
  canSaveToPlan?: boolean;
  onSelect: (candidate: AlternativeCandidate, mode: 'today' | 'permanent', markSourceMissing: boolean) => void;
  onClose: () => void;
}

export function SwapExerciseModal({
  sourceExercise,
  sourceWeightKg,
  targetReps,
  canSaveToPlan = true,
  onSelect,
  onClose,
}: SwapExerciseModalProps) {
  const { db, profile, lang, activeGymId } = useApp();
  const [onlyAvailable, setOnlyAvailable] = useState(true);
  const [markSourceMissing, setMarkSourceMissing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<AlternativeCandidate | null>(null);

  const candidates = useMemo(() => {
    if (picked) return [picked];
    return findEquivalentAlternatives(
      sourceExercise,
      db.listExercises(),
      db.getGymEquipmentMap(activeGymId),
      db.getExerciseModelStates(),
      sourceWeightKg,
      {
        onlyAvailableInGym: onlyAvailable,
        targetReps,
        limit: 10,
        bodyweightKg: profile.bodyweightKg,
        unitSystem: profile.unitSystem,
      },
    );
  }, [db, activeGymId, sourceExercise, sourceWeightKg, targetReps, onlyAvailable, picked, profile.bodyweightKg, profile.unitSystem]);

  if (searching) {
    return (
      <ExercisePicker
        title={tf(lang, 'swapFor', { ex: sourceExercise.name })}
        category={sourceExercise.category}
        exclude={[sourceExercise.id]}
        onPick={(exercise) => {
          setPicked({
            exercise,
            similarityScore: computeBiomechanicalSimilarity(sourceExercise, exercise),
            isAvailableInGym: true,
            // 0 = take the weight from the user's own history of this exercise
            translatedWeightKg: 0,
            weightSource: 'history',
            reasons: [],
          });
          setSearching(false);
        }}
        onClose={() => setSearching(false)}
      />
    );
  }

  return (
    <Sheet
      title={t(lang, 'swapTitle')}
      sub={tf(lang, 'swapFor', { ex: sourceExercise.name })}
      onClose={onClose}
      top={
        <button type="button" onClick={() => setSearching(true)} className={`${quietButton} w-full`}>
          <Search className="w-4 h-4 text-emerald-400" /> {t(lang, 'swapAny')}
        </button>
      }
    >
      {candidates.length === 0 && <p className="py-6 text-center text-sm text-slate-400">{t(lang, 'swapNone')}</p>}
      {candidates.map((cand) => (
        <div key={cand.exercise.id} className="bg-surface-800/70 rounded-2xl p-3 space-y-2.5">
          <div className="flex items-center gap-2.5">
            <ExerciseSchematic exercise={cand.exercise} size="sm" />
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-slate-100 text-sm" dir="auto">{cand.exercise.name}</div>
              <div className="text-xs text-slate-400">
                {mainMusclesText(cand.exercise.muscles, lang)} · {equipmentLabel(cand.exercise.equipmentType, lang)}
              </div>
              <div className="text-xs text-emerald-300">
                {tf(lang, 'match', { n: Math.round(cand.similarityScore * 100) })}
                {cand.translatedWeightKg > 0 && (
                  <> · {tf(lang, 'startAt', { w: `${exactWeight(cand.translatedWeightKg, profile.unitSystem)} ${profile.unitSystem}` })}</>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onSelect(cand, 'today', markSourceMissing)}
              className="flex-1 min-h-[2.5rem] px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
            >
              {t(lang, 'swapToday')}
            </button>
            {canSaveToPlan && (
              <button type="button" onClick={() => onSelect(cand, 'permanent', markSourceMissing)} className={`${quietButton} flex-1`}>
                {t(lang, 'swapPlan')}
              </button>
            )}
          </div>
        </div>
      ))}
      <div className="pt-1 space-y-1 text-sm text-slate-300">
        {!picked && (
          <label className="flex items-center gap-3 min-h-[2.5rem]">
            <input type="checkbox" checked={onlyAvailable} onChange={(e) => setOnlyAvailable(e.target.checked)} className="w-5 h-5 shrink-0 accent-emerald-500" />
            {t(lang, 'swapOnlyHere')}
          </label>
        )}
        <label className="flex items-center gap-3 min-h-[2.5rem]">
          <input type="checkbox" checked={markSourceMissing} onChange={(e) => setMarkSourceMissing(e.target.checked)} className="w-5 h-5 shrink-0 accent-emerald-500" />
          <span>{tf(lang, 'swapMissing', { ex: sourceExercise.name })}</span>
        </label>
      </div>
    </Sheet>
  );
}
