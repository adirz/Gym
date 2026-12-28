import { useState } from 'react';
import { useApp } from '../context/AppContext';
import { exactWeight } from '../engine/load';
import { t, tf, type TranslationKey } from '../i18n/translations';
import type { StrengthReference } from '../types/domain';

export const TABLE_LABEL: Record<StrengthReference, TranslationKey> = {
  male: 'tableMale',
  female: 'tableFemale',
  blend: 'tableBlend',
};
const MIN_KG = 30;
const MAX_KG = 300;
const LB_PER_KG = 2.20462;

/** Bodyweight, birth year and comparison table: what the score needs to be fair. */
export function BodyProfileForm({ onSaved }: { onSaved?: () => void }) {
  const { db, profile, lang, refresh } = useApp();
  const unit = profile.unitSystem;
  const shownWeight = exactWeight(profile.bodyweightKg, unit);
  const [weight, setWeight] = useState(profile.bodyweightConfirmed ? String(shownWeight) : '');
  const [birthYear, setBirthYear] = useState(profile.birthYear === null ? '' : String(profile.birthYear));
  const [table, setTable] = useState<StrengthReference>(profile.strengthReference);
  const [error, setError] = useState<string | null>(null);

  const thisYear = new Date().getFullYear();
  const [minYear, maxYear] = [thisYear - 100, thisYear - 10];

  const save = () => {
    const shown = Number(weight);
    const kg = shown === shownWeight ? profile.bodyweightKg : unit === 'lb' ? shown / LB_PER_KG : shown;
    if (!(kg >= MIN_KG && kg <= MAX_KG)) {
      setError(
        tf(lang, 'profileErrWeight', {
          a: Math.round(unit === 'lb' ? MIN_KG * LB_PER_KG : MIN_KG),
          b: Math.round(unit === 'lb' ? MAX_KG * LB_PER_KG : MAX_KG),
          u: unit,
        }),
      );
      return;
    }
    const year = Number(birthYear);
    if (!Number.isInteger(year) || year < minYear || year > maxYear) {
      setError(tf(lang, 'profileErrYear', { a: minYear, b: maxYear }));
      return;
    }
    setError(null);
    db.updateUserProfile({ bodyweightKg: Math.round(kg * 100) / 100, birthYear: year, strengthReference: table });
    refresh();
    onSaved?.();
  };

  const field = 'w-full bg-surface-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm font-semibold text-white';

  return (
    <div className="space-y-3 text-xs text-slate-300">
      <div className="grid grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="text-slate-400">{t(lang, 'profileWeight')} ({unit})</span>
          <input type="number" inputMode="decimal" step="any" value={weight} onChange={(e) => setWeight(e.target.value)} className={field} />
        </label>
        <label className="space-y-1">
          <span className="text-slate-400">{t(lang, 'profileBirthYear')}</span>
          <input type="number" inputMode="numeric" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} className={field} />
        </label>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-slate-400">{t(lang, 'profileCompare')}</legend>
        <div className="grid grid-cols-3 gap-1.5">
          {(['male', 'female', 'blend'] as const).map((ref) => (
            <button
              key={ref}
              type="button"
              aria-pressed={table === ref}
              onClick={() => setTable(ref)}
              className={`py-2 px-1 rounded-xl font-semibold border ${
                table === ref
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                  : 'bg-surface-800 text-slate-300 border-slate-700'
              }`}
            >
              {t(lang, TABLE_LABEL[ref])}
            </button>
          ))}
        </div>
      </fieldset>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      <button type="button" onClick={save} className="w-full py-2.5 rounded-2xl bg-emerald-500 text-slate-950 font-bold text-sm">
        {t(lang, 'profileSave')}
      </button>
      <p className="text-2xs text-slate-500">{t(lang, 'profilePrivacy')}</p>
    </div>
  );
}
