import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Bot, Camera, Check, ClipboardCopy, History, Loader2, PlugZap, RotateCcw, Send, Wrench, X } from 'lucide-react';
import {
  approveAndApplyProposal,
  buildReadOnlyContextSnapshot,
  ingestCoachResponse,
  rejectProposal,
  requestCoachProposals,
  revertApprovedProposal,
  testCoachConnection,
} from '../api/coachGateway';
import type { ClaudeModelChoice } from '../api/claudeBridgeContract';
import type {
  CoachConnectionConfig,
  CoachProposal,
  CoachProviderMode,
  CoachRequestIntent,
  CreateTrainingSetProposalPayload,
} from '../api/protocol';
import { AI_PROVIDERS, isAiProvider, pickModel, type AiProvider } from '../ai/providers';
import { useApp } from '../context/AppContext';
import { useDrawings } from '../context/DrawingContext';
import { isAndroidApp } from '../native';
import { saveMediaBlob } from '../db/storage';
import { displayToKg, kgToDisplay } from '../engine/math';
import { findExisting, freeName, nameTaken } from '../engine/sameExercise';
import { equipmentLabel } from '../engine/searchExercises';
import { t, tf } from '../i18n/translations';
import { getMuscleLabel } from '../types/domain';
import { AlreadyHave, type SameOrNot } from './AlreadyHave';
import { StoredPhoto } from './PhotoJobs';
import { chip, field, mainButton, MoreButton, quietButton, Section } from './ui';

const INTENTS = [
  { id: 'generate_insights', label: 'askTips', example: 'askTipsExample' },
  { id: 'propose_training_changes', label: 'askChange', example: 'askChangeExample' },
  { id: 'create_training_set', label: 'askNew', example: 'askNewExample' },
] as const;

const PERMISSIONS = [
  ['allowInsights', 'permInsights'],
  ['allowTrainingChanges', 'permChanges'],
  ['allowCreateTrainingSet', 'permNew'],
  ['shareWorkoutHistory', 'permHistory'],
  ['shareMuscleFatigue', 'permFatigue'],
  ['shareReadinessModel', 'permReadiness'],
] as const;

/** Whether an answer can be expected at all; whether it works is what "Save and test" finds out. */
function isConnected(c: CoachConnectionConfig, geminiProxyUrl: string): boolean {
  if (c.mode === 'gemini') return Boolean(c.geminiApiKey || geminiProxyUrl);
  if (isAiProvider(c.mode)) return Boolean(c.aiKeys[c.mode]);
  if (c.mode === 'claude_subscription') return Boolean(c.claudePairingCode);
  return c.mode === 'custom_http' && Boolean(c.endpointUrl);
}

export function CoachApiView() {
  const { db, version, profile, lang, activeGymId, refresh } = useApp();
  const { drawNew } = useDrawings();

  const [config, setConfig] = useState<CoachConnectionConfig>(() => db.getCoachConnectionConfig());
  const [testingConn, setTestingConn] = useState(false);
  const [moreWays, setMoreWays] = useState(false);
  const [showPermissions, setShowPermissions] = useState(false);
  const [connStatus, setConnStatus] = useState<{ ok: boolean; message: string } | null>(null);

  // Ask Coach state
  const [intent, setIntent] = useState<CoachRequestIntent>('generate_insights');
  const [promptText, setPromptText] = useState('');
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedPreview, setAttachedPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [coachBanner, setCoachBanner] = useState<string | null>(null);
  const [rejectedNotices, setRejectedNotices] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** The question that got no answer can be sent again as it is, photo included. */
  const [canResend, setCanResend] = useState(false);
  const photoRef = useRef<HTMLInputElement | null>(null);
  /** Already on the phone, so sending it again does not store it twice. */
  const storedPhoto = useRef<{ file: File; path: string } | null>(null);

  // Manual JSON bridge
  const [manualJsonText, setManualJsonText] = useState('');
  const [copiedContext, setCopiedContext] = useState(false);

  const proposals = useMemo(() => db.listCoachProposals(), [db, version]);
  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals],
  );
  const decidedProposals = useMemo(
    () => proposals.filter((p) => p.status !== 'pending').slice(0, 15),
    [proposals],
  );
  const auditLog = useMemo(() => db.listCoachAuditLog(15), [db, version]);
  const slots = useMemo(() => db.getActiveCycleTemplate().slots, [db, version]);

  // Only when the stored settings changed: other changes must not wipe a key that is being typed
  const storedConfig = JSON.stringify(db.getCoachConnectionConfig());
  useEffect(() => setConfig(JSON.parse(storedConfig) as CoachConnectionConfig), [storedConfig]);

  const handleTestConnection = async () => {
    setTestingConn(true);
    setConnStatus(null);
    try {
      db.saveCoachConnectionConfig(config);
      const res = await testCoachConnection(db, config, activeGymId);
      setConnStatus(res);
      refresh();
    } catch (err) {
      setConnStatus({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingConn(false);
    }
  };

  const handleAttachPhoto = (file: File | undefined) => {
    if (!file) return;
    if (attachedPreview) URL.revokeObjectURL(attachedPreview);
    setAttachedFile(file);
    setAttachedPreview(URL.createObjectURL(file));
    setIntent('create_training_set');
  };

  const handleSendToCoach = async () => {
    const msg =
      promptText.trim() ||
      (intent === 'generate_insights'
        ? 'Look at my recent strength, high-rep, recovery and cardio work and give me the 2 or 3 most useful insights.'
        : intent === 'propose_training_changes'
          ? 'Review my current plan and propose concrete changes (sets, reps, swaps, or cardio).'
          : 'Identify this training/machine from the image or description and propose a complete new exercise + starting set (name, weight, reps, sets, rest, target slot).');

    setSending(true);
    setErrorMsg(null);
    setCanResend(false);
    setCoachBanner(null);
    setRejectedNotices([]);

    try {
      let savedImgPath: string | null = null;
      if (attachedFile) {
        if (storedPhoto.current?.file !== attachedFile) {
          storedPhoto.current = { file: attachedFile, path: await saveMediaBlob('photo', attachedFile) };
        }
        savedImgPath = storedPhoto.current.path;
      }

      const res = await requestCoachProposals({
        db,
        activeGymId,
        intent,
        userMessage: msg,
        imageFile: attachedFile,
        savedImagePath: savedImgPath,
      });

      setCoachBanner(res.coachMessage);
      setRejectedNotices(res.rejectedReasons);
      setPromptText('');
      setAttachedFile(null);
      if (attachedPreview) {
        URL.revokeObjectURL(attachedPreview);
        setAttachedPreview(null);
      }
      refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanResend(true);
    } finally {
      setSending(false);
    }
  };

  const handleCopyContext = async () => {
    const snap = buildReadOnlyContextSnapshot(db, config.permissions, activeGymId);
    await navigator.clipboard.writeText(JSON.stringify(snap, null, 2));
    setCopiedContext(true);
    setTimeout(() => setCopiedContext(false), 2000);
  };

  const handleIngestManualJson = () => {
    setErrorMsg(null);
    setCanResend(false);
    setRejectedNotices([]);
    try {
      const parsed = JSON.parse(manualJsonText);
      const res = ingestCoachResponse(db, parsed, 'manual_json');
      setCoachBanner(res.coachMessage);
      setRejectedNotices(res.rejectedReasons);
      setManualJsonText('');
      refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid JSON payload.');
    }
  };

  const saved = useMemo(() => db.getCoachConnectionConfig(), [db, version]);
  const connected = isConnected(saved, profile.geminiProxyUrl);
  const modeName = (mode: CoachProviderMode) =>
    isAiProvider(mode)
      ? AI_PROVIDERS[mode].name
      : t(lang, mode === 'claude_subscription' ? 'modeComputer' : mode === 'custom_http' ? 'modeServer' : 'modeManual');
  const otherModes: CoachProviderMode[] = [
    // Needs IronPulse to be served by the computer, which the Android app never is.
    ...(isAndroidApp ? [] : (['claude_subscription'] as const)),
    'custom_http',
    'manual_json',
  ];
  const showOther = moreWays || !isAiProvider(config.mode);

  const connectForm = (
    <>
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(AI_PROVIDERS) as AiProvider[]).map((m) => (
          <button key={m} type="button" aria-pressed={config.mode === m} onClick={() => setConfig((c) => ({ ...c, mode: m }))} className={`${chip(config.mode === m)} min-h-[2.75rem]`}>
            {modeName(m)}
          </button>
        ))}
        {showOther &&
          otherModes.map((m) => (
            <button key={m} type="button" aria-pressed={config.mode === m} onClick={() => setConfig((c) => ({ ...c, mode: m }))} className={`${chip(config.mode === m)} min-h-[2.75rem]`}>
              {modeName(m)}
            </button>
          ))}
      </div>

      {isAiProvider(config.mode) && <AiKeyForm provider={config.mode} config={config} setConfig={setConfig} />}
      {config.mode === 'claude_subscription' && <ComputerForm config={config} setConfig={setConfig} />}
      {config.mode === 'custom_http' && (
        <div className="space-y-2">
          <input
            type="url"
            value={config.endpointUrl}
            onChange={(e) => setConfig((c) => ({ ...c, endpointUrl: e.target.value }))}
            placeholder="https://your-coach-api.example.com/v1/coach"
            aria-label={t(lang, 'serverAddress')}
            className={field}
          />
          <input
            type="password"
            value={config.bearerToken}
            onChange={(e) => setConfig((c) => ({ ...c, bearerToken: e.target.value }))}
            placeholder={t(lang, 'serverToken')}
            aria-label={t(lang, 'serverToken')}
            className={field}
          />
        </div>
      )}
      {config.mode === 'manual_json' && <p className="text-xs text-slate-300">{t(lang, 'manualHint')}</p>}

      <button type="button" disabled={testingConn} onClick={() => void handleTestConnection()} className={mainButton}>
        {testingConn ? <Loader2 className="w-5 h-5 animate-spin" /> : <PlugZap className="w-5 h-5" />}
        {t(lang, 'connectSave')}
      </button>
      {connStatus && (
        <p role="status" className={`text-xs ${connStatus.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{connStatus.message}</p>
      )}

      <div className="flex flex-wrap gap-2">
        {!showOther && <MoreButton open={false} label={t(lang, 'connectOther')} onClick={() => setMoreWays(true)} />}
        <MoreButton open={showPermissions} label={t(lang, 'permTitle')} onClick={() => setShowPermissions((v) => !v)} />
      </div>
      {showPermissions && (
        <div>
          {PERMISSIONS.map(([key, label]) => (
            <label key={key} className="min-h-[2.75rem] flex items-center gap-3 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={config.permissions[key]}
                onChange={(e) => {
                  const permissions = { ...config.permissions, [key]: e.target.checked };
                  setConfig((c) => ({ ...c, permissions }));
                  // Saved at once, apart from a key that is still being typed
                  db.saveCoachConnectionConfig({ permissions });
                }}
                className="w-5 h-5 shrink-0 accent-emerald-500"
              />
              {t(lang, label)}
            </label>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-3">
      {coachBanner && (
        <p role="status" className="text-sm bg-emerald-500/10 text-emerald-100 rounded-2xl p-3.5" dir="auto">{coachBanner}</p>
      )}
      {rejectedNotices.length > 0 && (
        <div className="text-xs bg-amber-500/10 text-amber-200 rounded-2xl p-3.5 space-y-1">
          <p className="font-semibold">{t(lang, 'coachBlocked')}</p>
          {rejectedNotices.map((r, i) => (
            <p key={i}>{r}</p>
          ))}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="text-xs bg-rose-500/10 text-rose-200 rounded-2xl p-3.5 space-y-2.5">
          <p>{errorMsg}</p>
          {canResend && (
            <button type="button" onClick={() => void handleSendToCoach()} className={`${quietButton} w-full`}>
              <RotateCcw className="w-4 h-4 text-emerald-400" /> {t(lang, 'tryAgain')}
            </button>
          )}
        </div>
      )}

      {pendingProposals.map((prop) => (
        <PendingProposalCard
          key={prop.id}
          proposal={prop}
          unitSystem={profile.unitSystem}
          slots={slots}
          onApprove={(editedPayload) => {
            const res = approveAndApplyProposal(db, prop.id, activeGymId, editedPayload);
            setCoachBanner(res.message);
            refresh();
            if (res.createdExerciseId) drawNew(res.createdExerciseId);
          }}
          onReject={() => {
            rejectProposal(db, prop.id);
            refresh();
          }}
        />
      ))}

      <div className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5 text-emerald-400 shrink-0" />
          <h2 className="flex-1 font-bold text-base text-white">{t(lang, connected ? 'askTitle' : 'connectTitle')}</h2>
        </div>
        {!connected ? (
          <>
            <p className="text-xs text-slate-300">{t(lang, 'connectWhy')}</p>
            {connectForm}
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5">
              {INTENTS.map((opt) => (
                <button key={opt.id} type="button" aria-pressed={intent === opt.id} onClick={() => setIntent(opt.id)} className={`${chip(intent === opt.id)} flex-1`}>
                  {t(lang, opt.label)}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder={t(lang, INTENTS.find((o) => o.id === intent)?.example ?? 'askTipsExample')}
              aria-label={t(lang, 'askTitle')}
              className={field}
            />
            {intent === 'create_training_set' && (
              <>
                <input ref={photoRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleAttachPhoto(e.target.files?.[0])} />
                {attachedPreview && <img src={attachedPreview} alt="" className="w-full h-32 object-cover rounded-xl" />}
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => photoRef.current?.click()} className={`${quietButton} flex-1`}>
                    <Camera className="w-4 h-4 text-emerald-400" /> {t(lang, attachedFile ? 'askOtherPhoto' : 'askPhoto')}
                  </button>
                  {attachedFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setAttachedFile(null);
                        setAttachedPreview(null);
                      }}
                      className={`${quietButton} !text-rose-300`}
                    >
                      <X className="w-4 h-4" /> {t(lang, 'remove')}
                    </button>
                  )}
                </div>
              </>
            )}
            <button type="button" disabled={sending} onClick={() => void handleSendToCoach()} className={mainButton}>
              {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
              {t(lang, sending ? 'askSending' : 'askSend')}
            </button>
            <p className="text-xs text-slate-400">{t(lang, sending ? 'askWait' : 'askSafe')}</p>
          </>
        )}
      </div>

      {connected && (
        <Section id="coach.connect" title={t(lang, 'connectTitle')} summary={modeName(saved.mode)} icon={PlugZap}>
          {connectForm}
        </Section>
      )}

      {decidedProposals.length > 0 && (
        <Section id="coach.history" title={t(lang, 'coachHistory')} summary={decidedProposals.length} icon={History}>
          {decidedProposals.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm text-slate-200" dir="auto">{p.title}</div>
                <div className="text-xs text-slate-400">
                  {t(lang, p.status === 'approved' ? 'coachAccepted' : p.status === 'rejected' ? 'coachDeclined' : 'coachUndone')}
                </div>
              </div>
              {p.status === 'approved' &&
                typeof p.beforeSnapshot?.revertType === 'string' &&
                p.beforeSnapshot.revertType !== 'none' && (
                  <button
                    type="button"
                    onClick={() => {
                      const res = revertApprovedProposal(db, p.id);
                      setCoachBanner(res.message);
                      refresh();
                    }}
                    className={`${quietButton} shrink-0`}
                  >
                    <RotateCcw className="w-4 h-4" /> {t(lang, 'coachUndo')}
                  </button>
                )}
            </div>
          ))}
        </Section>
      )}

      <Section id="coach.advanced" title={t(lang, 'coachAdvanced')} icon={Wrench}>
        <p className="text-xs text-slate-400">{t(lang, 'bridgeHint')}</p>
        <button type="button" onClick={() => void handleCopyContext()} className={`${quietButton} w-full`}>
          <ClipboardCopy className="w-4 h-4 text-sky-400" /> {t(lang, copiedContext ? 'bridgeCopied' : 'bridgeCopy')}
        </button>
        <textarea
          rows={3}
          dir="ltr"
          value={manualJsonText}
          onChange={(e) => setManualJsonText(e.target.value)}
          placeholder='{"protocol":"ironpulse-coach-v1", …}'
          aria-label={t(lang, 'bridgePaste')}
          className={`${field} font-mono`}
        />
        <button type="button" disabled={!manualJsonText.trim()} onClick={handleIngestManualJson} className={`${quietButton} w-full`}>
          {t(lang, 'bridgePaste')}
        </button>
        {auditLog.length > 0 && (
          <div className="text-xs text-slate-400 space-y-1">
            <h3 className="font-semibold">{t(lang, 'coachLog')}</h3>
            {auditLog.slice(0, 6).map((a) => (
              <p key={a.id}>
                {new Date(a.createdAt).toLocaleDateString(lang)} · <span dir="auto">{a.summary}</span>
              </p>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function PendingProposalCard({
  proposal,
  unitSystem,
  slots,
  onApprove,
  onReject,
}: {
  proposal: CoachProposal;
  unitSystem: 'kg' | 'lb';
  slots: { id: string; label: string }[];
  onApprove: (editedPayload?: CoachProposal['payload']) => void;
  onReject: () => void;
}) {
  const { db, version, lang } = useApp();
  // A new exercise can be corrected before it is accepted
  const [draft, setDraft] = useState<CreateTrainingSetProposalPayload | null>(
    proposal.payload.kind === 'create_training_set' ? proposal.payload : null,
  );

  const [choice, setChoice] = useState<SameOrNot | null>(null);
  /** Stays the same exercise when the name is changed after the choice. */
  const [comparedId, setComparedId] = useState<string>();
  const exercises = useMemo(() => db.listExercises(), [db, version]);
  const existing = draft && findExisting(draft.name, exercises, comparedId ?? draft.matchedExerciseId);
  const isSame = existing !== null && choice === 'same';
  const sameName = draft !== null && !isSame && nameTaken(draft.name, exercises);
  const choose = (next: SameOrNot) => {
    if (!draft || !existing || proposal.payload.kind !== 'create_training_set') return;
    setChoice(next);
    setComparedId(existing.id);
    // The day was picked for a new exercise. One the user already has may well be in the plan.
    const targetSlotId = next === 'same' && proposal.source === 'photo_vision' ? null : proposal.payload.targetSlotId;
    const name = next === 'different' && nameTaken(draft.name, exercises) ? freeName([draft.distinctName, draft.name], exercises) : draft.name;
    setDraft({ ...draft, name, targetSlotId });
  };
  const days = isSame
    ? db.getActiveCycleTemplate().slots.filter((s) => !s.exercises.some((e) => e.exerciseId === existing.id))
    : slots;
  /** How often and how heavy only matters for something that is new or put on a day. */
  const asksForSets = !isSame || Boolean(draft?.targetSlotId);
  const approve = () => onApprove(draft ? { ...draft, existingExerciseId: isSame ? existing.id : undefined } : undefined);

  const numberField = (label: string, value: number, onNumber: (n: number) => void) => (
    <label className="block space-y-1">
      <span className="text-2xs text-slate-400">{label}</span>
      <input type="number" inputMode="decimal" step="any" value={value} onChange={(e) => onNumber(Number(e.target.value))} className={field} />
    </label>
  );

  const { payload } = proposal;
  return (
    <div className="bg-surface-900 border border-amber-500/40 rounded-2xl p-4 space-y-3">
      <div>
        <div className="text-xs font-semibold text-amber-300">
          {t(lang, proposal.kind === 'insight' ? 'askTips' : proposal.kind === 'change_training' ? 'askChange' : 'askNew')}
        </div>
        <h3 className="font-bold text-base text-white" dir="auto">{proposal.title}</h3>
      </div>

      {payload.kind === 'insight' && <p className="text-sm text-slate-200" dir="auto">{payload.details}</p>}

      {payload.kind === 'change_training' && (
        <div className="space-y-1.5 text-sm text-slate-200">
          <p className="font-semibold">
            <span dir="auto">{slots.find((s) => s.id === payload.targetSlotId)?.label ?? payload.targetSlotId}</span>
          </p>
          <p className="text-emerald-300">
            {[
              payload.newSets !== undefined && `${t(lang, 'stepSets')}: ${payload.newSets}`,
              payload.newRepMin !== undefined && `${t(lang, 'stepReps')}: ${payload.newRepMin}–${payload.newRepMax ?? payload.newRepMin}`,
              payload.newAerobicTargetMin !== undefined && `${t(lang, 'aerobics')}: ${tf(lang, 'nMin', { n: payload.newAerobicTargetMin })}`,
              payload.weightAdjustmentPct !== undefined &&
                `${t(lang, 'stepWeight')}: ${payload.weightAdjustmentPct > 0 ? '+' : ''}${payload.weightAdjustmentPct}%`,
            ]
              .filter(Boolean)
              .join(' · ') || payload.action.replace(/_/g, ' ')}
          </p>
          <p className="text-slate-300" dir="auto">{payload.rationale}</p>
        </div>
      )}

      {draft && (
        <div className="space-y-3">
          {existing ? (
            <AlreadyHave existing={existing} photoPath={proposal.mediaPath} difference={draft.difference} choice={choice} onChoose={choose} />
          ) : (
            proposal.mediaPath && <StoredPhoto path={proposal.mediaPath} className="w-full h-36 object-cover rounded-xl" />
          )}
          {!isSame && (
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label={t(lang, 'machineName')} className={`${field} font-semibold`} />
          )}
          {sameName && choice === 'different' && <p role="alert" className="text-xs text-amber-300">{t(lang, 'nameTaken')}</p>}
          <p className="text-xs text-slate-400">
            {[...draft.primaryMuscles.map((m) => getMuscleLabel(m, lang)), equipmentLabel(draft.equipmentType, lang)].join(' · ')}
          </p>
          {asksForSets && (
            <div className="grid grid-cols-2 gap-2">
              {numberField(t(lang, 'stepSets'), draft.initialSets, (n) => setDraft({ ...draft, initialSets: Math.max(1, n || 3) }))}
              {numberField(t(lang, 'stepReps'), draft.initialReps, (n) => setDraft({ ...draft, initialReps: Math.max(1, n || 8) }))}
              {/* For an exercise the user has, the weight follows from what they lifted */}
              {!isSame && numberField(`${t(lang, 'stepWeight')} (${unitSystem})`, kgToDisplay(draft.initialWeightKg, unitSystem), (n) =>
                setDraft({ ...draft, initialWeightKg: displayToKg(n || 0, unitSystem) }),
              )}
              {!isSame && numberField(t(lang, 'stepRest'), draft.initialRestSec, (n) => setDraft({ ...draft, initialRestSec: Math.max(0, n || 90) }))}
            </div>
          )}
          <label className="block space-y-1">
            <span className="text-2xs text-slate-400">{t(lang, 'coachDay')}</span>
            <select value={draft.targetSlotId ?? ''} onChange={(e) => setDraft({ ...draft, targetSlotId: e.target.value || null })} className={field}>
              <option value="">{t(lang, 'coachNoDay')}</option>
              {days.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {!isSame && <p className="text-xs text-slate-300" dir="auto">{draft.rationale}</p>}
        </div>
      )}

      <div className="flex gap-2">
        <button type="button" onClick={onReject} className={`${quietButton} flex-1`}>
          <X className="w-4 h-4 text-rose-400" /> {t(lang, 'coachDecline')}
        </button>
        <button type="button" disabled={(existing !== null && choice === null) || sameName || draft?.name.trim() === ''} onClick={approve} className={`${quietButton} flex-1 !bg-emerald-500 !text-slate-950 !border-emerald-500`}>
          <Check className="w-4 h-4" /> {t(lang, proposal.kind === 'insight' ? 'coachKeep' : 'coachAccept')}
        </button>
      </div>
    </div>
  );
}

function AiKeyForm({
  provider,
  config,
  setConfig,
}: {
  provider: AiProvider;
  config: CoachConnectionConfig;
  setConfig: Dispatch<SetStateAction<CoachConnectionConfig>>;
}) {
  const { lang } = useApp();
  const [more, setMore] = useState(false);
  const ai = AI_PROVIDERS[provider];
  const isGemini = provider === 'gemini';
  const setKey = (key: string) =>
    setConfig((c) => (isGemini ? { ...c, geminiApiKey: key } : { ...c, aiKeys: { ...c.aiKeys, [provider]: key.trim() } }));
  const setModel = (model: string) =>
    setConfig((c) => (isGemini ? { ...c, geminiModel: model } : { ...c, aiModels: { ...c.aiModels, [provider]: model } }));

  return (
    <div className="space-y-2.5">
      <p className="text-sm text-slate-300">
        {t(lang, 'keyFrom')}{' '}
        <a href={ai.keyUrl} target="_blank" rel="noreferrer" className="text-emerald-300 underline underline-offset-4">
          {ai.console}
        </a>
      </p>
      <input
        type="password"
        autoComplete="off"
        dir="ltr"
        aria-label={tf(lang, 'keyOf', { ai: ai.name })}
        value={(isGemini ? config.geminiApiKey : config.aiKeys[provider]) ?? ''}
        onChange={(e) => setKey(e.target.value)}
        placeholder={ai.keyHint}
        className={`${field} font-mono`}
      />
      <MoreButton open={more} label={t(lang, 'keyMore')} onClick={() => setMore((v) => !v)} />
      {more && (
        <>
          <select
            aria-label={t(lang, 'keyModel')}
            value={pickModel(provider, isGemini ? config.geminiModel : config.aiModels[provider])}
            onChange={(e) => setModel(e.target.value)}
            className={field}
          >
            {ai.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-400">
            {ai.payment} {t(lang, 'keyNotInBackup')}
            {!isGemini && ` ${t(lang, 'keyPictures')}`}
          </p>
        </>
      )}
    </div>
  );
}

function ComputerForm({
  config,
  setConfig,
}: {
  config: CoachConnectionConfig;
  setConfig: Dispatch<SetStateAction<CoachConnectionConfig>>;
}) {
  return (
    <div className="space-y-2.5 text-xs" dir="ltr">
      <p className="text-slate-300">
        Uses your own Claude plan through Claude Code on your home computer, which can stay at home. Only questions to the coach and drawings
        need it; workouts run on this phone alone. IronPulse never sees your Claude login.
      </p>
      <ol className="list-decimal ps-4 space-y-1 text-slate-400">
        <li>
          On your home computer, install{' '}
          <a href="https://claude.com/claude-code" target="_blank" rel="noreferrer" className="text-emerald-300 underline">
            Claude Code
          </a>{' '}
          and sign in once with <code className="text-emerald-300">claude auth login</code>.
        </li>
        <li>
          Start IronPulse there with <code className="text-emerald-300">npm run preview</code> and leave it on.
        </li>
        <li>
          To reach it from the gym, set up Tailscale on the computer and this phone, then install IronPulse from its
          Tailscale address. The README lists the steps.
        </li>
        <li>Enter the pairing code shown in the terminal on the computer.</li>
      </ol>
      <input
        type="text"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        aria-label="Pairing code"
        value={config.claudePairingCode}
        onChange={(e) => setConfig((c) => ({ ...c, claudePairingCode: e.target.value }))}
        placeholder="XXXXX-XXXXX"
        className={`${field} font-mono`}
      />
      <select
        aria-label="Model"
        value={config.claudeModel}
        onChange={(e) => setConfig((c) => ({ ...c, claudeModel: e.target.value as ClaudeModelChoice }))}
        className={field}
      >
        <option value="default">Your plan&apos;s default</option>
        <option value="opus">Opus (deepest reasoning)</option>
        <option value="sonnet">Sonnet (balanced)</option>
        <option value="haiku">Haiku (fastest, lightest on your limits)</option>
      </select>
      <p className="text-slate-400">Each request counts towards your plan&apos;s usage limits. Testing does not.</p>
    </div>
  );
}
