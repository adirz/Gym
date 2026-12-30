import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from 'react';
import { Camera, Check, MapPin, Plus } from 'lucide-react';
import type { PhotoJob } from '../ai/photoQueue';
import { useApp } from '../context/AppContext';
import { useDrawings } from '../context/DrawingContext';
import { usePhotos } from '../context/PhotoContext';
import { findEquivalentAlternatives } from '../engine/alternatives';
import { defaultLoadFields } from '../engine/load';
import { mainMuscleFor } from '../engine/muscleNames';
import { displayToKg } from '../engine/math';
import { findExisting, freeName, nameTaken } from '../engine/sameExercise';
import { equipmentLabel, searchExercises, type MuscleArea } from '../engine/searchExercises';
import { t, tf } from '../i18n/translations';
import {
  ALL_MUSCLE_GROUPS,
  getMuscleLabel,
  type EquipmentType,
  type Exercise,
  type ExerciseCategory,
  type MovementPattern,
  type MuscleGroup,
} from '../types/domain';
import { AlreadyHave, type SameOrNot } from './AlreadyHave';
import { AreaFilter, SearchField } from './ExercisePicker';
import { ExerciseRow } from './ExerciseRow';
import { mainMusclesText, MuscleBreakdownPills } from './ExerciseSchematic';
import { PhotoJobs, StoredPhoto } from './PhotoJobs';
import { chip, field, mainButton, MoreButton, quietButton, Section, Sheet } from './ui';

const PATTERNS: MovementPattern[] = [
  'horizontal_push',
  'incline_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'knee_dominant',
  'hip_hinge',
  'quad_isolation',
  'hamstring_isolation',
  'glute_isolation',
  'calf_raise',
  'lateral_raise',
  'rear_delt',
  'elbow_flexion',
  'elbow_extension',
  'core_flexion',
  'core_stability',
  'aerobic_low_impact',
  'aerobic_full_body',
  'aerobic_high_impact',
];

const EQUIPMENT_TYPES: EquipmentType[] = [
  'pin_loaded_machine',
  'plate_loaded_machine',
  'cable',
  'barbell',
  'dumbbell',
  'smith_machine',
  'bodyweight',
  'kettlebell',
  'cardio_machine',
  'outdoor_cardio',
];

export function LibraryView() {
  const { db, version, profile, lang, gyms, activeGymId, setActiveGymId, refresh } = useApp();
  const { canDraw, drawNew } = useDrawings();
  const photos = usePhotos();
  const [search, setSearch] = useState('');
  const [area, setArea] = useState<MuscleArea | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [newGymName, setNewGymName] = useState('');

  // Add / Photo ID state
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [moreFields, setMoreFields] = useState(false);

  // Editable draft for Manual or AI-identified exercise/machine
  const [draftName, setDraftName] = useState('');
  const [draftCategory, setDraftCategory] = useState<ExerciseCategory>('strength');
  const [draftPattern, setDraftPattern] = useState<MovementPattern>('horizontal_push');
  const [draftEquip, setDraftEquip] = useState<EquipmentType>('pin_loaded_machine');
  const [draftIncrement, setDraftIncrement] = useState(5);
  const [draftUnilateral, setDraftUnilateral] = useState(false);
  const [draftPrimary, setDraftPrimary] = useState<MuscleGroup[]>(['mid_chest']);
  const [draftSecondary, setDraftSecondary] = useState<MuscleGroup[]>([]);
  const [draftBase, setDraftBase] = useState('');
  const [draftInstructions, setDraftInstructions] = useState('');
  /** The photo the user fills in the details for, in place of the AI. */
  const [draftPhoto, setDraftPhoto] = useState<PhotoJob | null>(null);
  const [draftDraw, setDraftDraw] = useState(true);
  /** Whether the exercise with this name is the very same machine; null until the user says so. */
  const [choice, setChoice] = useState<SameOrNot | null>(null);
  /** Stays the same exercise when the name is changed after the choice. */
  const [comparedId, setComparedId] = useState<string>();

  const exercises = useMemo(() => db.listExercises(), [db, version]);
  const gymEquipMap = useMemo(() => db.getGymEquipmentMap(activeGymId), [db, version, activeGymId]);

  const typed = useDeferredValue(search);
  const filtered = useMemo(() => searchExercises(exercises, typed, { area }), [exercises, typed, area]);

  const opened = exercises.find((e) => e.id === openId);
  const similar = useMemo(() => {
    if (!opened) return [];
    return findEquivalentAlternatives(opened, exercises, gymEquipMap, db.getExerciseModelStates(), 0, {
      onlyAvailableInGym: false,
      limit: 5,
      bodyweightKg: profile.bodyweightKg,
      unitSystem: profile.unitSystem,
    });
  }, [opened, exercises, gymEquipMap, db, profile.bodyweightKg, profile.unitSystem]);

  const existing = showAddModal ? findExisting(draftName, exercises, comparedId) : null;
  const isSame = existing !== null && choice === 'same';
  const sameName = !isSame && nameTaken(draftName, exercises);
  const choose = (next: SameOrNot) => {
    if (!existing) return;
    setChoice(next);
    setComparedId(existing.id);
    if (next === 'different') setDraftName(freeName([draftName], exercises));
  };

  const asksForBase = defaultLoadFields(draftEquip, draftUnilateral, draftCategory).loadMode === 'bar_plates';
  const pickPattern = (pattern: MovementPattern) => {
    setDraftPattern(pattern);
    setDraftPrimary([mainMuscleFor(pattern)]);
    setDraftSecondary([]);
  };

  const resetDraft = () => {
    setDraftName('');
    setDraftCategory('strength');
    setDraftPattern('horizontal_push');
    setDraftEquip('pin_loaded_machine');
    setDraftIncrement(5);
    setDraftUnilateral(false);
    setDraftPrimary(['mid_chest']);
    setDraftSecondary([]);
    setDraftBase('');
    setDraftInstructions('');
    setDraftPhoto(null);
    setChoice(null);
    setComparedId(undefined);
    setPhotoError(null);
    setMoreFields(false);
  };

  const handlePhotoSelected = async (file: File | undefined) => {
    if (photoInputRef.current) photoInputRef.current.value = '';
    if (!file) return;
    setPhotoError(null);
    await photos.add(file).catch((err: unknown) => setPhotoError(err instanceof Error ? err.message : String(err)));
  };

  /** The machine is there already: it gets the photo and is shown. */
  const handleUseExisting = () => {
    if (!existing) return;
    if (draftPhoto) {
      db.setExercisePhoto(existing.id, draftPhoto.photoPath);
      photos.remove(draftPhoto.id);
    }
    db.setGymEquipmentAvailability(activeGymId, existing.id, true);
    refresh();
    setShowAddModal(false);
    resetDraft();
    setArea(null);
    setSearch(existing.name);
    setOpenId(existing.id);
  };

  const handleSaveExercise = () => {
    if (!draftName.trim() || sameName) return;
    const muscles = [
      ...draftPrimary.map((mg) => ({ muscleGroup: mg, role: 'primary' as const, activationWeight: 1.0 })),
      ...draftSecondary
        .filter((mg) => !draftPrimary.includes(mg))
        .map((mg) => ({ muscleGroup: mg, role: 'secondary' as const, activationWeight: 0.5 })),
    ];

    const created = db.addExercise(
      {
        name: draftName.trim(),
        aliases: [],
        category: draftCategory,
        movementPattern: draftPattern,
        equipmentType: draftEquip,
        stabilityTier: draftEquip.includes('machine') ? 1 : 2,
        resistanceProfile: 'bell',
        isUnilateral: draftUnilateral,
        defaultIncrementKg: draftIncrement,
        conversionFactor: 0.9,
        instructions: draftInstructions,
        source: 'custom',
        photoPath: draftPhoto?.photoPath ?? null,
        muscles:
          draftCategory === 'aerobic'
            ? [{ muscleGroup: 'cardio_system', role: 'primary', activationWeight: 1.0 }]
            : muscles.length > 0
              ? muscles
              : [{ muscleGroup: mainMuscleFor(draftPattern), role: 'primary', activationWeight: 1.0 }],
      },
      [activeGymId],
    );
    if (asksForBase && draftBase.trim() !== '' && Number(draftBase) >= 0) {
      db.setEquipmentLoadSetup(activeGymId, created.id, {
        baseWeightKg: displayToKg(Number(draftBase), profile.unitSystem),
        stepKg: draftIncrement,
      });
    }
    if (draftPhoto) photos.remove(draftPhoto.id);
    refresh();
    setShowAddModal(false);
    resetDraft();
    drawNew(created.id, draftDraw);
  };

  return (
    <div className="space-y-3 pb-8">
      <h1 className="text-xl font-bold text-white">{t(lang, 'libraryTitle')}</h1>

      <Section id="library.gym" title={t(lang, 'gym')} summary={gyms.find((g) => g.id === activeGymId)?.name} icon={MapPin}>
        <div className="flex flex-wrap gap-1.5">
          {gyms.map((g) => (
            <button key={g.id} type="button" aria-pressed={g.id === activeGymId} onClick={() => setActiveGymId(g.id)} className={chip(g.id === activeGymId)}>
              {g.name}
            </button>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newGymName.trim()) return;
            setActiveGymId(db.createGym(newGymName.trim()).id);
            setNewGymName('');
          }}
        >
          <input value={newGymName} onChange={(e) => setNewGymName(e.target.value)} placeholder={t(lang, 'newGym')} aria-label={t(lang, 'newGym')} className={field} />
          <button type="submit" disabled={!newGymName.trim()} aria-label={t(lang, 'newGym')} className={quietButton}>
            <Plus className="w-4 h-4 text-emerald-400" />
          </button>
        </form>
      </Section>

      <Section id="library.add" title={t(lang, 'addMachine')} icon={Plus}>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handlePhotoSelected(e.target.files?.[0])}
        />
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => photoInputRef.current?.click()} className={`${quietButton} flex-1`}>
            <Camera className="w-4 h-4 text-emerald-400" /> {t(lang, 'snapPhoto')}
          </button>
          <button
            type="button"
            onClick={() => {
              resetDraft();
              setShowAddModal(true);
            }}
            className={`${quietButton} flex-1`}
          >
            <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addManual')}
          </button>
        </div>
        {photoError && <p role="alert" className="text-xs text-rose-300">{photoError}</p>}
      </Section>
      <PhotoJobs
        onFillIn={(job) => {
          resetDraft();
          setDraftPhoto(job);
          setShowAddModal(true);
        }}
      />

      <SearchField value={search} onChange={setSearch} />
      <AreaFilter value={area} onChange={setArea} />

      <div className="bg-surface-900 border border-slate-800 rounded-2xl px-1.5 py-1.5">
        {filtered.length === 0 && (
          <p className="py-6 px-3 text-center text-sm text-slate-400">{tf(lang, 'pickNone', { q: search.trim() })}</p>
        )}
        {filtered.map((ex) => {
          const here = gymEquipMap.get(ex.id)?.isAvailable ?? true;
          return (
            <ExerciseRow
              key={ex.id}
              exercise={ex}
              summary={
                <>
                  {[mainMusclesText(ex.muscles, lang), equipmentLabel(ex.equipmentType, lang)].filter(Boolean).join(' · ')}
                  {!here && <span className="text-amber-300"> · {t(lang, 'pickMissing')}</span>}
                </>
              }
              open={openId === ex.id}
              onToggle={() => setOpenId(openId === ex.id ? null : ex.id)}
            >
              <label className="min-h-[2.75rem] flex items-center gap-3 text-sm text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={here}
                  onChange={() => {
                    db.setGymEquipmentAvailability(activeGymId, ex.id, !here);
                    refresh();
                  }}
                  className="w-5 h-5 shrink-0 accent-emerald-500"
                />
                {t(lang, 'atGym')}
              </label>
              {ex.source !== 'seed' && <RenameField key={ex.id} exercise={ex} others={exercises.filter((e) => e.id !== ex.id)} />}
              <MuscleBreakdownPills muscles={ex.muscles} lang={lang} />
              {ex.instructions && <p className="text-xs text-slate-300" dir="auto">{ex.instructions}</p>}
              {similar.length > 0 && (
                <div className="text-xs">
                  <h3 className="font-semibold text-slate-400 mb-1">{t(lang, 'similar')}</h3>
                  {similar.map((c) => (
                    <button
                      key={c.exercise.id}
                      type="button"
                      onClick={() => {
                        setArea(null);
                        setSearch(c.exercise.name);
                        setOpenId(c.exercise.id);
                      }}
                      className="w-full min-h-[2.5rem] flex items-center justify-between gap-3 text-start text-slate-200"
                    >
                      <span dir="auto">{c.exercise.name}</span>
                      <span className="shrink-0 text-emerald-300">{tf(lang, 'match', { n: Math.round(c.similarityScore * 100) })}</span>
                    </button>
                  ))}
                </div>
              )}
            </ExerciseRow>
          );
        })}
      </div>

      {showAddModal && (
        <Sheet title={t(lang, 'addMachine')} onClose={() => setShowAddModal(false)}>
          {draftPhoto && !existing && <StoredPhoto path={draftPhoto.photoPath} className="w-full h-36 object-cover rounded-xl" />}
          {!isSame && (
            <Labeled label={t(lang, 'machineName')}>
              <input value={draftName} onChange={(e) => setDraftName(e.target.value)} className={field} />
            </Labeled>
          )}
          {existing && <AlreadyHave existing={existing} photoPath={draftPhoto?.photoPath ?? null} choice={choice} onChoose={choose} />}
          {sameName && choice === 'different' && <p role="alert" className="text-xs text-amber-300">{t(lang, 'nameTaken')}</p>}
          {isSame ? (
            <button type="button" onClick={handleUseExisting} className={mainButton}>
              <Check className="w-5 h-5" /> {t(lang, draftPhoto ? 'haveAddPhoto' : 'haveShow')}
            </button>
          ) : (
            <>
              <Labeled label={t(lang, 'machineKind')}>
                <select value={draftEquip} onChange={(e) => setDraftEquip(e.target.value as EquipmentType)} className={field}>
                  {EQUIPMENT_TYPES.map((eq) => (
                    <option key={eq} value={eq}>
                      {equipmentLabel(eq, lang)}
                    </option>
                  ))}
                </select>
              </Labeled>
              <Labeled label={t(lang, 'machineUse')}>
                <select value={draftCategory} onChange={(e) => setDraftCategory(e.target.value as ExerciseCategory)} className={field}>
                  <option value="strength">{t(lang, 'partStrength')}</option>
                  <option value="aerobic">{t(lang, 'aerobics')}</option>
                  <option value="mobility">{t(lang, 'mobility')}</option>
                </select>
              </Labeled>
              {draftCategory === 'strength' && (
                <>
                  <Labeled label={t(lang, 'movement')}>
                    <select value={draftPattern} onChange={(e) => pickPattern(e.target.value as MovementPattern)} className={field}>
                      {PATTERNS.map((p) => (
                        <option key={p} value={p}>
                          {p.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                  </Labeled>
                  <MusclePicker
                    label={t(lang, 'mainMuscles')}
                    value={draftPrimary}
                    onChange={(next) => {
                      setDraftPrimary(next);
                      setDraftSecondary((prev) => prev.filter((m) => !next.includes(m)));
                    }}
                  />
              </>
          )}
          <MoreButton open={moreFields} onClick={() => setMoreFields((v) => !v)} />
          {moreFields && (
            <>
              {draftCategory === 'strength' && (
                <MusclePicker label={t(lang, 'helperMuscles')} value={draftSecondary} exclude={draftPrimary} onChange={setDraftSecondary} />
              )}
              <Labeled label={`${t(lang, 'machineStep')} (kg)`}>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={draftIncrement}
                  onChange={(e) => setDraftIncrement(Number(e.target.value) || 2.5)}
                  className={field}
                />
              </Labeled>
              {asksForBase && (
                <Labeled label={`${t(lang, draftEquip === 'plate_loaded_machine' ? 'setupMachine' : 'setupBar')} (${profile.unitSystem})`}>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    value={draftBase}
                    onChange={(e) => setDraftBase(e.target.value)}
                    placeholder={draftEquip === 'plate_loaded_machine' ? '' : profile.unitSystem === 'lb' ? '45' : '20'}
                    className={field}
                  />
                </Labeled>
              )}
              <Labeled label={t(lang, 'machineNotes')}>
                <textarea rows={2} value={draftInstructions} onChange={(e) => setDraftInstructions(e.target.value)} className={field} />
              </Labeled>
            </>
          )}
          {canDraw && (
            <label className="min-h-[2.75rem] flex items-center gap-3 text-sm text-slate-200 cursor-pointer">
              <input type="checkbox" checked={draftDraw} onChange={(e) => setDraftDraw(e.target.checked)} className="w-5 h-5 shrink-0 accent-emerald-500" />
              {t(lang, 'drawOnAdd')}
            </label>
          )}
          <button type="button" disabled={!draftName.trim() || sameName || (existing !== null && choice === null)} onClick={handleSaveExercise} className={mainButton}>
            <Check className="w-5 h-5" /> {t(lang, 'setupSave')}
          </button>
          </>
          )}
        </Sheet>
      )}
    </div>
  );
}

/** Exercises the user added can get another name, for instance when two machines ended up with the same one. */
function RenameField({ exercise, others }: { exercise: Exercise; others: Exercise[] }) {
  const { db, lang, refresh } = useApp();
  const [name, setName] = useState(exercise.name);
  const changed = name.trim() !== '' && name.trim() !== exercise.name;
  const taken = nameTaken(name, others);
  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!changed || taken) return;
        db.renameExercise(exercise.id, name);
        refresh();
      }}
    >
      <Labeled label={t(lang, 'machineName')}>
        <span className="flex gap-2">
          <input value={name} maxLength={100} dir="auto" onChange={(e) => setName(e.target.value)} className={field} />
          {changed && (
            <button type="submit" disabled={taken} className={quietButton}>
              <Check className="w-4 h-4 text-emerald-400" /> {t(lang, 'setupSave')}
            </button>
          )}
        </span>
      </Labeled>
      {taken && <p role="alert" className="text-xs text-amber-300">{t(lang, 'nameTaken')}</p>}
    </form>
  );
}

const Labeled = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block space-y-1">
    <span className="text-xs text-slate-400">{label}</span>
    {children}
  </label>
);

function MusclePicker({
  label,
  value,
  exclude = [],
  onChange,
}: {
  label: string;
  value: MuscleGroup[];
  exclude?: MuscleGroup[];
  onChange: (next: MuscleGroup[]) => void;
}) {
  const { lang } = useApp();
  return (
    <fieldset>
      <legend className="text-xs text-slate-400 mb-1">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {ALL_MUSCLE_GROUPS.filter((mg) => !exclude.includes(mg)).map((mg) => {
          const active = value.includes(mg);
          return (
            <button
              key={mg}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(active ? value.filter((x) => x !== mg) : [...value, mg])}
              className={chip(active)}
            >
              {getMuscleLabel(mg, lang)}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
