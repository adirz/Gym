import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from 'react';
import { Camera, Check, Loader2, MapPin, Plus } from 'lucide-react';
import { activeAi } from '../ai/providers';
import { identifyMachineFromPhoto, type IdentifiedMachineResult } from '../ai/vision';
import { ingestCoachResponse } from '../api/coachGateway';
import { COACH_API_VERSION } from '../api/protocol';
import { useApp } from '../context/AppContext';
import { useDrawings } from '../context/DrawingContext';
import { saveMediaBlob } from '../db/storage';
import { findEquivalentAlternatives } from '../engine/alternatives';
import { defaultLoadFields } from '../engine/load';
import { cleanMuscleNames, mainMuscleFor } from '../engine/muscleNames';
import { displayToKg } from '../engine/math';
import { equipmentLabel, searchExercises, type MuscleArea } from '../engine/searchExercises';
import { t, tf } from '../i18n/translations';
import {
  ALL_MUSCLE_GROUPS,
  getMuscleLabel,
  type EquipmentType,
  type ExerciseCategory,
  type MovementPattern,
  type MuscleGroup,
} from '../types/domain';
import { AreaFilter, SearchField } from './ExercisePicker';
import { ExerciseRow } from './ExerciseRow';
import { mainMusclesText, MuscleBreakdownPills } from './ExerciseSchematic';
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
  const { db, version, profile, lang, gyms, activeGymId, setActiveGymId, setActiveTab, setCoachSection, refresh } = useApp();
  const { canDraw, drawNew } = useDrawings();
  const [search, setSearch] = useState('');
  const [area, setArea] = useState<MuscleArea | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [newGymName, setNewGymName] = useState('');

  // Add / Photo ID state
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoQueueNotice, setPhotoQueueNotice] = useState<string | null>(null);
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
  const [draftSource, setDraftSource] = useState<'custom' | 'photo_ai'>('custom');
  const [draftPhotoPath, setDraftPhotoPath] = useState<string | null>(null);
  const [draftPhotoPreview, setDraftPhotoPreview] = useState<string | null>(null);
  const [draftDraw, setDraftDraw] = useState(true);
  const [aiMeta, setAiMeta] = useState<IdentifiedMachineResult | null>(null);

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
    setDraftSource('custom');
    setDraftPhotoPath(null);
    setDraftPhotoPreview(null);
    setAiMeta(null);
    setPhotoError(null);
    setMoreFields(false);
  };

  const handlePhotoSelected = async (file: File | undefined) => {
    if (!file) return;
    setPhotoError(null);
    setPhotoQueueNotice(null);
    setPhotoLoading(true);
    const previewUrl = URL.createObjectURL(file);

    try {
      // Offline, or no AI key yet: save locally and queue for later
      const ai = activeAi(db.getCoachConnectionConfig(), profile.geminiProxyUrl);
      if (!navigator.onLine || !ai) {
        const savedPath = await saveMediaBlob('photo', file);
        db.enqueueAiTask({
          taskType: 'machine_photo',
          payload: { gymId: activeGymId, filename: file.name },
          mediaPath: savedPath,
        });
        refresh();
        setPhotoQueueNotice(t(lang, navigator.onLine ? 'photoNoAi' : 'photoOffline'));
        resetDraft();
        setDraftPhotoPath(savedPath);
        setDraftPhotoPreview(previewUrl);
        setShowAddModal(true);
        return;
      }

      const { result, compressedBlob } = await identifyMachineFromPhoto(file, exercises, ai);

      const savedPath = await saveMediaBlob('photo', compressedBlob);

      // Route AI photo identification through the sandboxed Coach API proposal boundary
      // so AI never writes directly to SQLite — user reviews & approves [image, name, weight, reps, sets]!
      const primary = cleanMuscleNames(result.primaryMuscles);
      const secondary = cleanMuscleNames(result.secondaryMuscles).filter((m) => !primary.includes(m));
      const slots = db.getActiveCycleTemplate().slots;
      const suggestedSlot = slots.find((s) =>
        s.targetMuscles.some((tm) => primary.includes(tm)),
      );

      ingestCoachResponse(
        db,
        {
          protocol: COACH_API_VERSION,
          coachMessage: `Identified ${result.name} (${Math.round(result.confidence * 100)}% confidence).`,
          proposals: [
            {
              title: `New Machine: ${result.name}`,
              summary: `Proposes adding ${result.name} with starter set & attaching to ${suggestedSlot?.label ?? 'Library'}.`,
              payload: {
                kind: 'create_training_set',
                name: result.name,
                aliases: result.aliases,
                category: result.category,
                movementPattern: result.movementPattern,
                equipmentType: result.equipmentType,
                stabilityTier: result.stabilityTier,
                resistanceProfile: result.resistanceProfile,
                isUnilateral: result.isUnilateral,
                defaultIncrementKg: result.defaultIncrementKg || 2.5,
                conversionFactor: result.conversionFactor || 0.9,
                primaryMuscles: primary.length ? primary : [mainMuscleFor(result.movementPattern)],
                secondaryMuscles: secondary,
                instructions: result.instructions,
                initialSets: 3,
                initialWeightKg: Math.max(10, Math.round((profile.bodyweightKg * 0.45 * (result.conversionFactor || 0.9)) / 2.5) * 2.5),
                initialReps: 10,
                initialRestSec: 90,
                targetSlotId: suggestedSlot?.id ?? null,
                imagePath: savedPath,
                confidence: result.confidence,
                rationale: `Detected via photo vision (${Math.round(result.confidence * 100)}% confidence). Edit weight/reps/slot and click Approve to create.`,
              },
            },
          ],
        },
        'photo_vision',
        savedPath,
      );
      refresh();
      setCoachSection('coach_api');
      setActiveTab('coach');
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : String(err));
    } finally {
      setPhotoLoading(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleSaveExercise = () => {
    if (!draftName.trim()) return;
    const muscles = [
      ...draftPrimary.map((mg) => ({ muscleGroup: mg, role: 'primary' as const, activationWeight: 1.0 })),
      ...draftSecondary
        .filter((mg) => !draftPrimary.includes(mg))
        .map((mg) => ({ muscleGroup: mg, role: 'secondary' as const, activationWeight: 0.5 })),
    ];

    const created = db.addExercise(
      {
        name: draftName.trim(),
        aliases: aiMeta?.aliases ?? [],
        category: draftCategory,
        movementPattern: draftPattern,
        equipmentType: draftEquip,
        stabilityTier: aiMeta?.stabilityTier ?? (draftEquip.includes('machine') ? 1 : 2),
        resistanceProfile: aiMeta?.resistanceProfile ?? 'bell',
        isUnilateral: draftUnilateral,
        defaultIncrementKg: draftIncrement,
        conversionFactor: aiMeta?.conversionFactor ?? 0.9,
        instructions: draftInstructions,
        source: draftSource,
        photoPath: draftPhotoPath,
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
    refresh();
    setShowAddModal(false);
    resetDraft();
    if (canDraw && draftDraw) drawNew(created.id);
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
          <button type="button" disabled={photoLoading} onClick={() => photoInputRef.current?.click()} className={`${quietButton} flex-1`}>
            {photoLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4 text-emerald-400" />}
            {t(lang, photoLoading ? 'photoWorking' : 'snapPhoto')}
          </button>
          <button
            type="button"
            onClick={() => {
              resetDraft();
              setPhotoQueueNotice(null);
              setShowAddModal(true);
            }}
            className={`${quietButton} flex-1`}
          >
            <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addManual')}
          </button>
        </div>
        {photoError && <p role="alert" className="text-xs text-rose-300">{photoError}</p>}
        {photoQueueNotice && <p role="status" className="text-xs text-amber-200">{photoQueueNotice}</p>}
      </Section>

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
        <Sheet title={t(lang, 'addMachine')} sub={photoQueueNotice} onClose={() => setShowAddModal(false)}>
          {draftPhotoPreview && <img src={draftPhotoPreview} alt="" className="w-full h-36 object-cover rounded-xl" />}
          <Labeled label={t(lang, 'machineName')}>
            <input value={draftName} onChange={(e) => setDraftName(e.target.value)} className={field} />
          </Labeled>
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
          <button type="button" disabled={!draftName.trim()} onClick={handleSaveExercise} className={mainButton}>
            <Check className="w-5 h-5" /> {t(lang, 'setupSave')}
          </button>
        </Sheet>
      )}
    </div>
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
