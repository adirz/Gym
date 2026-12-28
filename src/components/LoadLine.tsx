import { useCallback, useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { breakDownLoad, resolveLoadSetup, type LoadSetup } from '../engine/load';
import { t } from '../i18n/translations';
import type { Exercise } from '../types/domain';
import { LoadSetupModal } from './LoadSetupModal';

/** How each exercise is loaded at the active gym. */
export function useLoadSetup(): (exercise: Exercise) => LoadSetup {
  const { db, version, activeGymId, profile } = useApp();
  const equipment = useMemo(() => db.getGymEquipmentMap(activeGymId), [db, version, activeGymId]);
  return useCallback((exercise) => resolveLoadSetup(exercise, equipment.get(exercise.id), profile.unitSystem), [equipment, profile.unitSystem]);
}

/** Bars and machines, not dumbbells or bodyweight: the empty weight is part of the total. */
export const isMachine = (ex: Exercise) =>
  ex.equipmentType === 'plate_loaded_machine' || ex.equipmentType === 'pin_loaded_machine' || ex.equipmentType === 'cable';

const canEdit = (setup: LoadSetup) => setup.mode !== 'none' && setup.stepKg > 0;

/**
 * Splits a weight into what is already there and what has to be added:
 * "Bar 20 + 62.5 added, each side 25 + 5 + 1.25".
 */
export function LoadLine({ exercise, weightKg }: { exercise: Exercise; weightKg: number }) {
  const { profile, lang } = useApp();
  const setup = useLoadSetup()(exercise);
  const [editing, setEditing] = useState(false);
  const unit = profile.unitSystem;
  const load = breakDownLoad(weightKg, setup, unit);
  if (setup.mode === 'none') return null;

  const num = (n: number) => <bdi className="font-semibold text-slate-100">{n} {unit}</bdi>;
  const baseName = t(lang, isMachine(exercise) ? 'loadMachine' : 'loadBar');

  let text;
  switch (load.mode) {
    case 'bar_plates':
      text = (
        <>
          {load.baseStatus === 'unset' ? (
            <>{num(load.added)} {t(lang, 'loadAdded')}</>
          ) : (
            <>
              {baseName} {load.baseStatus === 'estimated' && '~'}{num(load.base)} +{' '}
              {load.added > 0 ? <>{num(load.added)} {t(lang, 'loadAdded')}</> : t(lang, 'loadNoPlates')}
            </>
          )}
        </>
      );
      break;
    case 'stack':
      text =
        load.base > 0 ? (
          <>{t(lang, 'loadPin')} {num(Math.round((load.added - load.base) * 100) / 100)} + {t(lang, 'loadMachine')} {num(load.base)}</>
        ) : (
          <>{t(lang, 'loadPin')} {num(load.added)}</>
        );
      break;
    case 'dumbbell_pair':
      text = <>{num(load.added)} {t(lang, 'loadEachHand')}</>;
      break;
    case 'dumbbell_single':
      text = <>{num(load.added)}, {t(lang, 'loadOneWeight')}</>;
      break;
    case 'assisted':
      text = <>{num(load.added)} {t(lang, 'loadHelp')}</>;
      break;
    default:
      text = load.added > 0 ? <>{t(lang, 'loadBody')} + {num(load.added)}</> : t(lang, 'loadBodyOnly');
  }

  return (
    <div className="space-y-1 text-2xs text-slate-400">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span>{text}</span>
        {load.mode === 'bar_plates' && load.baseStatus !== 'confirmed' ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35 text-amber-300 font-medium"
          >
            {t(lang, load.baseStatus === 'unset' ? 'loadUnset' : 'loadEstimated')}
          </button>
        ) : (
          canEdit(setup) && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="p-1 -m-0.5 text-slate-500 hover:text-emerald-300"
              aria-label={`${t(lang, 'setupTitle')}: ${exercise.name}`}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )
        )}
      </div>
      {load.mode === 'bar_plates' && load.added > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span>
            {t(lang, 'loadEachSide')} {num(load.perSide)}
          </span>
          {load.plates.length > 0 && (
            <span className="inline-flex gap-1" dir="ltr">
              {load.plates.map((p, i) => (
                <span
                  key={i}
                  className="min-w-[1.5rem] px-1 py-0.5 text-center rounded bg-amber-500/15 border border-amber-500/30 text-amber-200 font-semibold tabular-nums"
                >
                  {p}
                </span>
              ))}
            </span>
          )}
          {load.leftover > 0 && (
            <span className="text-slate-500">
              +<bdi>{load.leftover} {unit}</bdi> {t(lang, 'loadLeftover')}
            </span>
          )}
        </div>
      )}
      {editing && <LoadSetupModal exercise={exercise} onClose={() => setEditing(false)} />}
    </div>
  );
}
