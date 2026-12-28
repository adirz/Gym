import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Video,
} from 'lucide-react';
import { AI_PROVIDERS, activeAi } from '../ai/providers';
import { analyzeFormVideo } from '../ai/vision';
import {
  analyzeVideoKinematicsLocally,
  drawPoseOverlay,
  type PoseFrameSample,
} from '../ai/mediapipePose';
import { ingestCoachResponse } from '../api/coachGateway';
import { COACH_API_VERSION } from '../api/protocol';
import { useApp } from '../context/AppContext';
import { uid } from '../db/database';
import { readBinaryFile, saveMediaBlob } from '../db/storage';
import { exactWeight } from '../engine/load';
import { displayToKg } from '../engine/math';
import { t, tf } from '../i18n/translations';
import type { FormAnalysis, KinematicMetrics } from '../types/domain';
import { CoachApiView } from './CoachApiView';
import { ExercisePicker, useRecentExerciseIds } from './ExercisePicker';
import { ExerciseSchematic, mainMusclesText } from './ExerciseSchematic';
import { SettingsView } from './SettingsView';
import { field, mainButton, quietButton, Section } from './ui';

export function FormLabSettingsView() {
  const {
    db,
    version,
    profile,
    lang,
    refresh,
    activePlan,
    activeTab,
    coachSection: section,
    setCoachSection: setSection,
    pendingFormTarget,
    clearPendingFormTarget,
  } = useApp();

  // Most likely the exercise in hand: the one sent here, then the running workout, then the last one done
  const recentIds = useRecentExerciseIds();
  const workoutIds = activePlan?.exercises.filter((e) => e.exercise.category === 'strength').map((e) => e.exercise.id) ?? [];
  const [pickedExId, setPickedExId] = useState<string | null>(pendingFormTarget?.exerciseId ?? null);
  // This screen stays alive in the background, so a new workout starts with a new guess
  useEffect(() => setPickedExId(null), [activePlan]);
  const selectedExId =
    pickedExId ??
    workoutIds[0] ??
    recentIds.find((id) => db.getExerciseById(id)?.category === 'strength') ??
    'ex_bb_back_squat';
  const [picking, setPicking] = useState(false);
  const shownWeight = (kg?: number) => (kg ? String(exactWeight(kg, profile.unitSystem)) : '');
  const [weightInput, setWeightInput] = useState(shownWeight(pendingFormTarget?.weightKg));
  const [repsInput, setRepsInput] = useState(pendingFormTarget?.reps ? String(pendingFormTarget.reps) : '');
  const weightKg = Number(weightInput) > 0 ? displayToKg(Number(weightInput), profile.unitSystem) : undefined;

  const formShown = activeTab === 'coach' && section === 'form';
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [poseSamples, setPoseSamples] = useState<PoseFrameSample[]>([]);
  const [kinematics, setKinematics] = useState<KinematicMetrics | null>(null);
  const [poseProgress, setPoseProgress] = useState(0);
  const [analyzingPose, setAnalyzingPose] = useState(false);
  const [askingAi, setAskingAi] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [latestResult, setLatestResult] = useState<FormAnalysis | null>(null);

  const [processingQueue, setProcessingQueue] = useState(false);

  const pastAnalyses = useMemo(() => db.listFormAnalyses(15), [db, version]);
  // Photos of machines have their own queue, see PhotoContext
  const aiQueue = useMemo(() => db.listAiQueue().filter((q) => q.taskType === 'form_video'), [db, version]);
  const exById = useMemo(() => new Map(db.listExercises().map((e) => [e.id, e])), [db, version]);

  useEffect(() => {
    if (pendingFormTarget) {
      setPickedExId(pendingFormTarget.exerciseId);
      setWeightInput(shownWeight(pendingFormTarget.weightKg));
      setRepsInput(pendingFormTarget.reps ? String(pendingFormTarget.reps) : '');
    }
  }, [pendingFormTarget]);

  // Sync pose skeleton overlay with video playback time
  useEffect(() => {
    const video = videoElRef.current;
    const canvas = overlayCanvasRef.current;
    if (!video || !canvas || poseSamples.length === 0) return;

    const handleTimeUpdate = () => {
      const t = video.currentTime;
      let nearest = poseSamples[0];
      let minDiff = Math.abs(t - nearest.timestampSec);
      for (const s of poseSamples) {
        const d = Math.abs(t - s.timestampSec);
        if (d < minDiff) {
          minDiff = d;
          nearest = s;
        }
      }
      if (minDiff < 0.6) {
        drawPoseOverlay(canvas, nearest.landmarks);
      }
    };

    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('seeked', handleTimeUpdate);
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('seeked', handleTimeUpdate);
    };
  }, [poseSamples, formShown]);

  const handleVideoChosen = (file: File | undefined) => {
    if (!file) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoFile(file);
    setVideoUrl(URL.createObjectURL(file));
    setPoseSamples([]);
    setKinematics(null);
    setLatestResult(null);
    setErrorMessage(null);
    setStatusMessage(null);
  };

  const runLocalPoseAnalysis = async (): Promise<KinematicMetrics | null> => {
    const video = videoElRef.current;
    if (!video) return null;
    setAnalyzingPose(true);
    setPoseProgress(5);
    setErrorMessage(null);
    try {
      const res = await analyzeVideoKinematicsLocally(video, setPoseProgress);
      setKinematics(res.metrics);
      setPoseSamples(res.samples);
      setStatusMessage(res.note);
      if (overlayCanvasRef.current && res.samples[0]) {
        overlayCanvasRef.current.width = video.clientWidth || 320;
        overlayCanvasRef.current.height = video.clientHeight || 240;
        drawPoseOverlay(overlayCanvasRef.current, res.samples[0].landmarks);
      }
      return res.metrics;
    } catch (err) {
      setStatusMessage(`${t(lang, 'formScanFailed')} (${err instanceof Error ? err.message : String(err)})`);
      return null;
    } finally {
      setAnalyzingPose(false);
    }
  };

  const runFullHybridAnalysis = async () => {
    if (!videoFile) return;
    setErrorMessage(null);
    setLatestResult(null);

    // 1. Run local MediaPipe pose tracking first (or reuse if already computed)
    let metrics = kinematics;
    if (!metrics) {
      metrics = await runLocalPoseAnalysis();
    }

    const ex = exById.get(selectedExId);
    const exName = ex?.name ?? 'Exercise';
    let savedVideoPath: string | null = null;
    if (profile.keepFormVideos || !navigator.onLine) {
      savedVideoPath = await saveMediaBlob('video', videoFile);
    }

    // 2. Offline or no AI key: save the local MediaPipe review, and queue the AI review when offline
    const ai = activeAi(db.getCoachConnectionConfig(), profile.geminiProxyUrl);
    if (!navigator.onLine || !ai) {
      if (!navigator.onLine && savedVideoPath) {
        db.enqueueAiTask({
          taskType: 'form_video',
          payload: {
            exerciseId: selectedExId,
            exerciseName: exName,
            weightKg,
            reps: repsInput ? Number(repsInput) : undefined,
            kinematics: metrics,
          },
          mediaPath: savedVideoPath,
        });
      }

      const localOnly: FormAnalysis = {
        id: uid('fa'),
        workoutSetId: null,
        exerciseId: selectedExId,
        videoPath: savedVideoPath,
        provider: 'mediapipe',
        overallScore: metrics ? Math.max(5, Math.min(9, Math.round(metrics.symmetryScore / 11))) : 7,
        safetyFlag: 'green',
        summary: metrics
          ? `Offline kinematic scan: ~${metrics.repCountEst} reps (${metrics.avgEccentricSec}s down / ${metrics.avgConcentricSec}s up), symmetry ${metrics.symmetryScore}/100.`
          : 'Choose an AI under Coach → Connect for a full review.',
        strengths: metrics
          ? [`Left/right joint symmetry scored ${metrics.symmetryScore}/100.`]
          : [],
        corrections: [],
        repBreakdown: [],
        kinematicMetrics: metrics,
        createdAt: new Date().toISOString(),
      };
      db.saveFormAnalysis(localOnly);
      setLatestResult(localOnly);
      refresh();
      setStatusMessage(
        t(lang, navigator.onLine ? 'formSavedNoAi' : 'formSavedOffline'),
      );
      return;
    }

    // 3. Ask the chosen AI
    setAskingAi(true);
    setStatusMessage(tf(lang, 'formSending', { ai: AI_PROVIDERS[ai.provider].name }));
    try {
      const review = await analyzeFormVideo(
        videoFile,
        {
          exerciseName: exName,
          weightKg,
          reps: repsInput ? Number(repsInput) : undefined,
          kinematics: metrics,
        },
        ai,
      );

      const analysis: FormAnalysis = {
        id: uid('fa'),
        workoutSetId: null,
        exerciseId: selectedExId,
        videoPath: savedVideoPath,
        provider: metrics ? 'hybrid' : ai.provider,
        overallScore: review.overallScore,
        safetyFlag: review.safetyFlag,
        summary: review.summary,
        strengths: review.strengths,
        corrections: review.corrections,
        repBreakdown: review.repBreakdown,
        kinematicMetrics: metrics,
        createdAt: new Date().toISOString(),
      };

      db.saveFormAnalysis(analysis);
      setLatestResult(analysis);
      refresh();
      setStatusMessage(t(lang, 'formSaved'));

      // Instead of silently mutating the workout or progression model,
      // stage a validated training-adjustment proposal for explicit user approval!
      if (review.safetyFlag === 'caution' || review.safetyFlag === 'stop_adjust') {
        const { slots } = db.getActiveCycleTemplate();
        const matchingSlot =
          slots.find((s) => s.exercises.some((se) => se.exerciseId === selectedExId)) ?? slots[0];
        if (matchingSlot) {
          ingestCoachResponse(
            db,
            {
              protocol: COACH_API_VERSION,
              coachMessage: `Form review flagged ${review.safetyFlag} on ${exName}.`,
              proposals: [
                {
                  title: `Form Reset: -5% load on ${exName}`,
                  summary: review.summary,
                  payload: {
                    kind: 'change_training',
                    action: 'update_slot_exercise',
                    targetSlotId: matchingSlot.id,
                    exerciseId: selectedExId,
                    weightAdjustmentPct: review.safetyFlag === 'stop_adjust' ? -10 : -5,
                    rationale: `Video form review (${review.overallScore}/10) flagged "${review.safetyFlag}". Approve to apply a clean-technique reset.`,
                  },
                },
              ],
            },
            'form_video',
          );
          setStatusMessage(t(lang, 'formSavedProposal'));
          refresh();
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAskingAi(false);
    }
  };

  const seekVideoTo = (sec: number) => {
    const v = videoElRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, sec);
    v.play().catch(() => {});
  };

  const processPendingAiQueue = async () => {
    const pending = aiQueue.filter((q) => q.status === 'pending' || q.status === 'failed');
    if (pending.length === 0) return;
    const ai = activeAi(db.getCoachConnectionConfig(), profile.geminiProxyUrl);
    if (!ai) {
      setErrorMessage(t(lang, 'formNoAi'));
      return;
    }
    setProcessingQueue(true);
    setErrorMessage(null);
    try {
      for (const item of pending) {
        if (!item.mediaPath) continue;
        const bytes = await readBinaryFile(item.mediaPath);
        if (!bytes) {
          db.updateAiTask(item.id, 'failed', null, 'Local media file missing');
          continue;
        }
        db.updateAiTask(item.id, 'processing');
        try {
          const blob = new Blob([bytes.slice().buffer], { type: 'video/mp4' });
          const review = await analyzeFormVideo(
            blob,
            {
              exerciseName: String(item.payload.exerciseName ?? 'Exercise'),
              weightKg: item.payload.weightKg ? Number(item.payload.weightKg) : undefined,
              reps: item.payload.reps ? Number(item.payload.reps) : undefined,
              kinematics: (item.payload.kinematics as KinematicMetrics) ?? null,
            },
            ai,
          );
          db.saveFormAnalysis({
            id: uid('fa'),
            workoutSetId: null,
            exerciseId: String(item.payload.exerciseId ?? 'ex_bb_back_squat'),
            videoPath: item.mediaPath,
            provider: 'hybrid',
            overallScore: review.overallScore,
            safetyFlag: review.safetyFlag,
            summary: review.summary,
            strengths: review.strengths,
            corrections: review.corrections,
            repBreakdown: review.repBreakdown,
            kinematicMetrics: (item.payload.kinematics as KinematicMetrics) ?? null,
            createdAt: new Date().toISOString(),
          });
          db.updateAiTask(item.id, 'done', review as unknown as Record<string, unknown>);
        } catch (err) {
          db.updateAiTask(
            item.id,
            'failed',
            null,
            err instanceof Error ? err.message : String(err),
          );
        }
      }
      refresh();
    } finally {
      setProcessingQueue(false);
    }
  };

  const pendingCount = useMemo(
    () => db.listCoachProposals('pending').length,
    [db, version],
  );

  const selectedExercise = exById.get(selectedExId);
  const waiting = aiQueue.filter((q) => q.status === 'pending' || q.status === 'failed').length;
  const tabs = [
    { id: 'coach_api', label: t(lang, 'coachApiTab') },
    { id: 'form', label: t(lang, 'formLabTab') },
    { id: 'settings', label: t(lang, 'backupsTab') },
  ] as const;

  return (
    <div className="space-y-3 pb-8">
      <div role="tablist" className="flex gap-1 bg-surface-900 p-1 rounded-2xl border border-slate-800">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            onClick={() => setSection(id)}
            className={`flex-1 min-h-[2.75rem] px-1.5 rounded-xl text-xs font-bold flex flex-wrap items-center justify-center gap-x-1.5 ${
              section === id ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'
            }`}
          >
            {label}
            {id === 'coach_api' && pendingCount > 0 && (
              <span className={`px-1.5 rounded-full text-2xs ${section === id ? 'bg-slate-950 text-emerald-300' : 'bg-amber-500 text-slate-950'}`}>
                {pendingCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Stays alive, so that a question that was asked, its photo and its answer are still here later */}
      <div hidden={section !== 'coach_api'}>
        <CoachApiView />
      </div>
      {activeTab === 'coach' && section === 'settings' && <SettingsView />}
      {formShown && (
        <>
          <div className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            {selectedExercise && (
              <div className="flex items-center gap-3">
                <ExerciseSchematic exercise={selectedExercise} size="sm" />
                <div className="flex-1 min-w-0">
                  <div className="text-base font-bold text-white" dir="auto">{selectedExercise.name}</div>
                  <div className="text-xs text-slate-400">{mainMusclesText(selectedExercise.muscles, lang)}</div>
                </div>
                <button type="button" onClick={() => setPicking(true)} className={`${quietButton} shrink-0`}>
                  {t(lang, 'change')}
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                inputMode="decimal"
                aria-label={t(lang, 'stepWeight')}
                placeholder={`${t(lang, 'stepWeight')} (${profile.unitSystem})`}
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                className={field}
              />
              <input
                type="number"
                inputMode="numeric"
                aria-label={t(lang, 'stepReps')}
                placeholder={t(lang, 'stepReps')}
                value={repsInput}
                onChange={(e) => setRepsInput(e.target.value)}
                className={field}
              />
            </div>

            <input
              ref={videoInputRef}
              type="file"
              accept="video/*"
              capture="environment"
              className="hidden"
              onChange={(e) => handleVideoChosen(e.target.files?.[0])}
            />
            <button type="button" onClick={() => videoInputRef.current?.click()} className={videoFile ? `${quietButton} w-full` : mainButton}>
              <Video className="w-5 h-5" /> {t(lang, videoFile ? 'formOtherVideo' : 'formRecord')}
            </button>
            {!videoFile && <p className="text-xs text-slate-400">{t(lang, 'formHint')}</p>}

            {videoUrl && (
              <>
                <div className="relative rounded-2xl overflow-hidden bg-black">
                  <video ref={videoElRef} src={videoUrl} controls playsInline className="w-full max-h-72 object-contain" />
                  <canvas ref={overlayCanvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />
                </div>
                <button type="button" disabled={analyzingPose || askingAi} onClick={() => void runFullHybridAnalysis()} className={mainButton}>
                  {askingAi ? <Loader2 className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
                  {t(lang, askingAi ? 'formAsking' : 'formFull')}
                </button>
                <button
                  type="button"
                  disabled={analyzingPose || askingAi}
                  onClick={() => void runLocalPoseAnalysis()}
                  className={`${quietButton} w-full`}
                >
                  {analyzingPose ? <Loader2 className="w-4 h-4 animate-spin" /> : <Cpu className="w-4 h-4 text-sky-400" />}
                  {analyzingPose ? tf(lang, 'formScanning', { n: poseProgress }) : t(lang, 'formQuick')}
                </button>
              </>
            )}

            {statusMessage && <p role="status" className="text-xs text-emerald-300">{statusMessage}</p>}
            {errorMessage && <p role="alert" className="text-xs text-rose-300">{errorMessage}</p>}
          </div>

          {latestResult && <FormResultCard analysis={latestResult} onSeek={videoUrl ? seekVideoTo : undefined} />}

          {kinematics && (
            <Section id="form.measured" title={t(lang, 'formMeasured')} icon={Cpu}>
              <dl className="text-sm space-y-1.5">
                <Measured label={t(lang, 'stepReps')} value={`≈ ${kinematics.repCountEst}`} />
                <Measured label={t(lang, 'formTempo')} value={`${kinematics.avgEccentricSec} / ${kinematics.avgConcentricSec} ${t(lang, 'secShort')}`} />
                <Measured label={t(lang, 'formSymmetry')} value={`${kinematics.symmetryScore}/100`} />
                {kinematics.minKneeAngleDeg !== null && <Measured label={t(lang, 'formKnee')} value={`${kinematics.minKneeAngleDeg}°`} />}
                {kinematics.minHipAngleDeg !== null && <Measured label={t(lang, 'formHip')} value={`${kinematics.minHipAngleDeg}°`} />}
                {kinematics.torsoLeanDeg !== null && <Measured label={t(lang, 'formLean')} value={`${kinematics.torsoLeanDeg}°`} />}
              </dl>
            </Section>
          )}

          {waiting > 0 && (
            <div className="bg-surface-900 border border-amber-500/30 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-amber-200">{tf(lang, 'formWaiting', { n: waiting })}</span>
              <button type="button" disabled={processingQueue} onClick={() => void processPendingAiQueue()} className={quietButton}>
                <RefreshCw className={`w-4 h-4 ${processingQueue ? 'animate-spin' : ''}`} /> {t(lang, 'formSendNow')}
              </button>
            </div>
          )}

          {pastAnalyses.length > 0 && (
            <Section id="form.past" title={t(lang, 'pastReviews')} summary={pastAnalyses.length} icon={History}>
              {pastAnalyses.map((fa) => (
                <div key={fa.id} className="space-y-0.5 text-xs text-slate-300">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="font-semibold text-white" dir="auto">{exById.get(fa.exerciseId)?.name ?? fa.exerciseId}</span>
                    <bdi className="font-bold text-emerald-300">{fa.overallScore}/10</bdi>
                  </div>
                  <p dir="auto">{fa.summary}</p>
                  <p className="text-slate-500">{new Date(fa.createdAt).toLocaleDateString(lang)}</p>
                </div>
              ))}
            </Section>
          )}

          {picking && (
            <ExercisePicker
              title={t(lang, 'pickTitle')}
              category="strength"
              suggested={workoutIds}
              onPick={(ex) => {
                clearPendingFormTarget();
                if (ex.id !== selectedExId) {
                  setWeightInput('');
                  setRepsInput('');
                  setLatestResult(null);
                }
                setPickedExId(ex.id);
                setPicking(false);
              }}
              onClose={() => setPicking(false)}
            />
          )}
        </>
      )}
    </div>
  );
}

const Measured = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="text-slate-400">{label}</dt>
    <dd className="font-semibold text-white"><bdi>{value}</bdi></dd>
  </div>
);

const FLAGS = {
  green: { icon: CheckCircle2, color: 'text-emerald-300' },
  caution: { icon: AlertTriangle, color: 'text-amber-300' },
  stop_adjust: { icon: ShieldAlert, color: 'text-rose-300' },
} as const;

function FormResultCard({ analysis, onSeek }: { analysis: FormAnalysis; onSeek?: (sec: number) => void }) {
  const { lang } = useApp();
  const { icon: Icon, color } = FLAGS[analysis.safetyFlag];
  return (
    <div className="bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-3">
      <div className={`flex items-center gap-2 ${color}`}>
        <Icon className="w-5 h-5 shrink-0" />
        <span className="flex-1 font-bold text-base">{t(lang, `flag_${analysis.safetyFlag}`)}</span>
        <bdi className="font-bold text-lg text-white">{analysis.overallScore}/10</bdi>
      </div>
      <p className="text-sm text-slate-200" dir="auto">{analysis.summary}</p>

      {analysis.corrections.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-amber-300">{t(lang, 'formFix')}</h3>
          {analysis.corrections.map((c, i) => (
            <div key={i} className="flex items-start gap-3 text-sm">
              <div className="flex-1 min-w-0" dir="auto">
                <div className="font-semibold text-white">{c.issue}</div>
                <div className="text-slate-300">{c.cue}</div>
              </div>
              {onSeek && (
                <button type="button" onClick={() => onSeek(c.timestampSec)} className={`${quietButton} shrink-0`}>
                  <Play className="w-3.5 h-3.5 fill-current" /> <bdi>{c.timestampSec.toFixed(1)} {t(lang, 'secShort')}</bdi>
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {(analysis.strengths.length > 0 || analysis.repBreakdown.length > 0) && (
        <details className="text-xs text-slate-300">
          <summary className="min-h-[2.5rem] flex items-center cursor-pointer font-semibold text-slate-400">{t(lang, 'more')}</summary>
          <div className="space-y-3">
            {analysis.strengths.length > 0 && (
              <div dir="auto">
                <h3 className="font-semibold text-emerald-300">{t(lang, 'formGood')}</h3>
                {analysis.strengths.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </div>
            )}
            {analysis.repBreakdown.length > 0 && (
              <div dir="auto">
                <h3 className="font-semibold text-slate-400">{t(lang, 'formReps')}</h3>
                {analysis.repBreakdown.map((r, i) => (
                  <p key={i}>{r}</p>
                ))}
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
