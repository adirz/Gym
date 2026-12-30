import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Clock,
  Dumbbell,
  HeartPulse,
  History,
  Plus,
  SkipForward,
  Sparkles,
  SquarePen,
  Timer,
  Trash2,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import {
  announceExerciseExplanation,
  announceHeartRateResult,
  announceRestMilestone,
  announceSetComplete,
  announceWorkoutStart,
} from '../ai/audioCoach';
import { acquireWakeLock, vibratePattern, type WakeLockHandle } from '../ai/media';
import { useApp } from '../context/AppContext';
import { uid } from '../db/database';
import { finalizeAndLearnFromWorkout, prescribeExtraExercise } from '../engine/adaptive';
import { estimateMaxHr, judgePulse, ZONE_RPE, zoneOfPulse, ZONES } from '../engine/cardio';
import { prescribePicked } from '../engine/dayEdits';
import { forecastFromDb } from '../engine/forecast';
import {
  addSet,
  cardioDistance,
  cardioPulse,
  doneSets,
  fitToTime,
  followResult,
  isExerciseDone,
  isExerciseStarted,
  isSetDone,
  lastFinishedSet,
  liveCardioFromItem,
  liveExercise,
  liveFromPlan,
  loggedSets,
  removeSet,
  secondsLeft,
  setCount,
  swapLive,
  type LiveCardio,
  type LiveExercise,
  type LiveSet,
} from '../engine/liveWorkout';
import { exactWeight, isPerSideExercise, stepLoad } from '../engine/load';
import { displayToKg, formatDurationClock } from '../engine/math';
import { liftingSec, plannedMinutes } from '../engine/pace';
import { computeProgressFromDb, type AchievementId, type PersonalRecord, type RankId, type WorkoutXp } from '../engine/progress';
import { t, tf } from '../i18n/translations';
import type {
  AerobicLog,
  AlternativeCandidate,
  Exercise,
  HeartRateLog,
  SetMuscleWork,
  WorkoutExercise,
  WorkoutSet,
} from '../types/domain';
import { CardioFields, EffortHint } from './CardioFields';
import { pulseMoment, settingsText } from './cardioText';
import { ExercisePicker } from './ExercisePicker';
import { ExerciseSchematic, MuscleBreakdownPills } from './ExerciseSchematic';
import { dayName } from './ForecastSection';
import { HeartRateModal } from './HeartRateModal';
import { LoadLine, useLoadSetup } from './LoadLine';
import { SwapExerciseModal } from './SwapExerciseModal';
import { chip, Chevron, field, mainButton, MoreButton, quietButton, Sheet, Stepper, StepperGrid } from './ui';
import { usePlanContext } from './usePlanContext';
import { isolate, resultText, workText, type TextFormat } from './workText';
import { WorkoutRewards } from './WorkoutRewards';

export interface WorkoutRewardData {
  xp: WorkoutXp | null;
  levelBefore: number;
  levelAfter: number;
  scoreBefore: number | null;
  scoreAfter: number | null;
  rankAfter: RankId;
  records: PersonalRecord[];
  badges: AchievementId[];
}

/** Plan, result and what comes next for one exercise. */
interface Lesson {
  name: string;
  plan: string;
  done: string;
  next: string | null;
}

/** Someone who has done nothing this long after the start was probably held up. */
const LATE_START_SEC = 120;

/** Pulse checks later than this after a set say nothing about the recovery from it. */
const PULSE_BELONGS_TO_SET_SEC = 300;

/** Answers to "How was the whole workout?" as effort from 1 to 10. */
const EFFORT_CHOICES = [
  [5, 'feel_5'],
  [6.5, 'feel_6'],
  [8, 'feel_8'],
  [9, 'feel_9'],
  [10, 'feel_10'],
] as const;

function buildSetMusclesSnapshot(ex: Exercise): SetMuscleWork[] {
  return ex.muscles.map((mu) => ({
    muscleGroup: mu.muscleGroup,
    role: mu.role,
    activationWeight: mu.activationWeight,
    workWay: mu.workWay || (mu.role === 'primary' ? 'primary mover' : mu.role === 'secondary' ? 'synergist add-on' : 'stabilizer'),
  }));
}

const DAY_MS = 24 * 3600 * 1000;
const clockText = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The last time the clock showed `text` ("18:05"), as seen from now. */
function lastTimeAt(text: string, nowMs: number): number | null {
  const [h, m] = text.split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  const at = new Date(nowMs).setHours(h, m, 0, 0);
  // Just after midnight 23:50 was yesterday
  return at > nowMs ? at - DAY_MS : at;
}

/** Moves the start of the running workout: to now, or to a time the user picks. */
function StartTimeSheet({
  startedMs,
  firstDoneMs,
  onNow,
  onSave,
  onClose,
}: {
  startedMs: number;
  /** When the first set was finished, Infinity before that. */
  firstDoneMs: number;
  onNow: () => void;
  onSave: (ms: number) => void;
  onClose: () => void;
}) {
  const { lang } = useApp();
  const [text, setText] = useState(clockText(startedMs));
  const picked = text === clockText(startedMs) ? startedMs : lastTimeAt(text, Date.now());
  const tooLate = picked !== null && picked > firstDoneMs;
  // A time later than now is read as yesterday's, which is no workout any more
  const tooEarly = picked !== null && Date.now() - picked > DAY_MS / 2;
  const nothingDone = firstDoneMs === Infinity;
  return (
    <Sheet title={t(lang, 'startTime')} sub={t(lang, 'startTimeHint')} onClose={onClose}>
      {nothingDone && (
        <button type="button" onClick={onNow} className={mainButton}>
          <History className="w-5 h-5" /> {t(lang, 'startFromNow')}
        </button>
      )}
      <label className="block text-sm text-slate-200 space-y-1.5">
        <span>{t(lang, nothingDone ? 'startTimeOther' : 'startTimeAt')}</span>
        <input type="time" value={text} onChange={(e) => setText(e.target.value)} className={`${field} [color-scheme:dark]`} />
      </label>
      {(tooLate || tooEarly) && (
        <p role="alert" className="text-xs text-amber-300">
          {tooLate ? tf(lang, 'startTooLate', { t: clockText(firstDoneMs) }) : t(lang, 'startInFuture')}
        </p>
      )}
      <button
        type="button"
        disabled={picked === null || tooLate || tooEarly}
        onClick={() => picked !== null && onSave(picked)}
        className={nothingDone ? `${quietButton} w-full` : mainButton}
      >
        <Check className="w-5 h-5" /> {t(lang, 'startTimeSave')}
      </button>
    </Sheet>
  );
}

export function ActiveWorkoutView() {
  const {
    db,
    profile,
    lang,
    audioCoachEnabled,
    activeGymId,
    activePlan,
    clearActiveWorkout,
    markWorkoutSaved,
    setActiveTab,
    today,
    openFormCoachForExercise,
    refresh,
  } = useApp();

  const [workoutId] = useState(() => uid('w'));
  /** Can be moved by the user, who may have pressed start long before the first set. */
  const [startedMs, setStartedMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const elapsedSec = Math.max(0, Math.round((nowMs - startedMs) / 1000));
  const [showStartTime, setShowStartTime] = useState(false);
  const [blocks, setBlocks] = useState<LiveExercise[]>([]);
  const [aerobicBlocks, setAerobicBlocks] = useState<LiveCardio[]>([]);
  /** Planned exercises that were taken out. They are saved as skipped. */
  const [removed, setRemoved] = useState<LiveExercise[]>([]);
  const [restRemainingSec, setRestRemainingSec] = useState<number>(0);
  const [restTotalSec, setRestTotalSec] = useState<number>(0);
  const [restReason, setRestReason] = useState<string | null>(null);
  const [swapTargetIndex, setSwapTargetIndex] = useState<number | null>(null);
  const [showAddExercise, setShowAddExercise] = useState(false);
  /** Exercise opened by hand. Otherwise the next unfinished one is open. 'none' = all closed. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [editSetId, setEditSetId] = useState<string | null>(null);
  /** The set or cardio part whose note is being written. */
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const [showFinishModal, setShowFinishModal] = useState(false);
  const [sessionRpe, setSessionRpe] = useState(8);
  const [notes, setNotes] = useState('');

  // Planned Time Adjuster mid-workout
  const [showTimeModal, setShowTimeModal] = useState(false);
  const [remainingBudgetInput, setRemainingBudgetInput] = useState<number>(35);

  // Periodic Camera Heart Rate Check
  /** 'rest' from the top bar, or the id of the cardio part it was started from. */
  const [pulseFor, setPulseFor] = useState<string | null>(null);
  const [pulseNote, setPulseNote] = useState<string | null>(null);
  const [lastHrBpm, setLastHrBpm] = useState<number | null>(null);
  const [lastHrMs, setLastHrMs] = useState(0);
  const [hrDismissedMs, setHrDismissedMs] = useState(0);

  const [completionSummary, setCompletionSummary] = useState<{
    residualPct: number | null;
    lessons: Lesson[];
    totalMin: number;
    plannedMin: number | null;
    setsCompleted: number;
    aerobicMin: number;
    rewards: WorkoutRewardData;
  } | null>(null);
  const loadSetupFor = useLoadSetup();
  const planContext = usePlanContext();
  const headerRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef<HTMLElement | null>(null);

  const wakeLockRef = useRef<WakeLockHandle | null>(null);
  const hydratedPlanRef = useRef<string | null>(null);

  // Hydrate live state whenever a new plan starts
  useEffect(() => {
    if (!activePlan) {
      hydratedPlanRef.current = null;
      return;
    }
    const planKey = `${activePlan.slot.id}_${activePlan.readiness.id}`;
    if (hydratedPlanRef.current === planKey) return;
    hydratedPlanRef.current = planKey;

    const live = liveFromPlan(activePlan);
    setBlocks(live.exercises);
    setAerobicBlocks(live.cardio);
    setRemoved([]);
    setCompletionSummary(null);
    if (live.exercises.length === 0 && live.cardio.length === 0) setShowAddExercise(true);
    announceWorkoutStart(lang, audioCoachEnabled, activePlan.slot.label, activePlan.estimatedTotalMin);
  }, [activePlan, lang, audioCoachEnabled]);

  // Keep screen awake during active workout
  useEffect(() => {
    if (!activePlan) return;
    acquireWakeLock().then((handle) => {
      wakeLockRef.current = handle;
    });
    return () => {
      wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, [activePlan]);

  // Session and rest timers. They go by the clock, because Android pauses the app while the camera or
  // another app is in front.
  useEffect(() => {
    if (!activePlan || completionSummary) return;
    let lastTick = Date.now();
    const timer = setInterval(() => {
      const passed = Math.round((Date.now() - lastTick) / 1000);
      if (passed < 1) return;
      lastTick += passed * 1000;
      setNowMs(Date.now());
      setRestRemainingSec((r) => {
        const left = Math.max(0, r - passed);
        if (r > 10 && left <= 10 && left > 0) announceRestMilestone(lang, audioCoachEnabled, 10);
        if (r > 0 && left === 0) {
          vibratePattern([180, 90, 180]);
          announceRestMilestone(lang, audioCoachEnabled, 0);
        }
        return left;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [activePlan, completionSummary, lang, audioCoachEnabled]);

  const estimatedRemainingMin = useMemo(() => Math.round(secondsLeft(blocks, aerobicBlocks) / 60), [blocks, aerobicBlocks]);

  const totalCompletedSets = blocks.reduce((sum, b) => sum + doneSets(b), 0);
  const totalPlannedSets = blocks.reduce((sum, b) => sum + setCount(b), 0);
  const anySetDone = blocks.some(isExerciseStarted);

  // What to do now: the first unfinished exercise, or its superset partner when that one is behind
  const firstOpen = blocks.find((b) => !isExerciseDone(b));
  const nextBlock = firstOpen?.supersetGroup
    ? blocks
        .filter((b) => b.supersetGroup === firstOpen.supersetGroup && !isExerciseDone(b))
        .reduce((best, b) => (doneSets(b) < doneSets(best) ? b : best), firstOpen)
    : firstOpen;
  const nextId = nextBlock?.weId ?? aerobicBlocks.find((a) => a.completedAt === null)?.id ?? null;
  const openId = pickedId ?? nextId;

  // Bring the next exercise into view once the finished one has folded
  const lastNextId = useRef<string | null>(null);
  useEffect(() => {
    const moved = lastNextId.current !== null && lastNextId.current !== nextId;
    lastNextId.current = nextId;
    if (!moved || pickedId !== null || !openRef.current) return;
    const top = openRef.current.getBoundingClientRect().top + window.scrollY - (headerRef.current?.offsetHeight ?? 0) - 12;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [nextId, pickedId]);

  // Periodic heart-rate check prompt: every ~12 min (720s) OR after 6+ sets without a recent HR check
  const secSince = (ms: number) => (nowMs - Math.max(ms, startedMs)) / 1000;
  const hrCheckDue =
    Boolean(activePlan) &&
    pulseFor === null &&
    secSince(hrDismissedMs) >= 300 &&
    (secSince(lastHrMs) >= 720 || (totalCompletedSets >= 5 && lastHrBpm === null));

  if (completionSummary) {
    return (
      <div className="py-6 flex flex-col items-center text-center space-y-5">
        <div className="w-16 h-16 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center">
          <CheckCircle2 className="w-9 h-9 text-emerald-400" />
        </div>
        <div className="space-y-1">
          <h2 className="text-2xl font-bold text-white">{t(lang, 'workoutSaved')}</h2>
          <p className="text-sm text-slate-400">{t(lang, 'workoutSavedSub')}</p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(6em,1fr))] gap-2.5 w-full text-xs">
          <div className="bg-surface-900 border border-slate-800 rounded-2xl p-3">
            <div className="text-xl font-bold text-white">{completionSummary.setsCompleted}</div>
            <div className="text-2xs text-slate-400">{t(lang, 'setsLogged')}</div>
          </div>
          <div className="bg-surface-900 border border-slate-800 rounded-2xl p-3">
            <div className="text-xl font-bold text-emerald-400">
              <bdi>
                {completionSummary.residualPct === null
                  ? '–'
                  : `${completionSummary.residualPct >= 0 ? '+' : ''}${completionSummary.residualPct}%`}
              </bdi>
            </div>
            <div className="text-2xs text-slate-400">{t(lang, 'vsPrediction')}</div>
          </div>
          <div className="bg-surface-900 border border-slate-800 rounded-2xl p-3">
            <div className="text-xl font-bold text-sky-400">{tf(lang, 'nMin', { n: completionSummary.totalMin })}</div>
            <div className="text-2xs text-slate-400">
              {t(lang, 'timeTile')}
              {completionSummary.plannedMin !== null && ` (${tf(lang, 'timePlanned', { n: completionSummary.plannedMin })})`}
            </div>
          </div>
          {completionSummary.aerobicMin > 0 && (
            <div className="bg-surface-900 border border-slate-800 rounded-2xl p-3">
              <div className="text-xl font-bold text-sky-400">{tf(lang, 'nMin', { n: completionSummary.aerobicMin })}</div>
              <div className="text-2xs text-slate-400">{t(lang, 'cardioLogged')}</div>
            </div>
          )}
        </div>
        {completionSummary.lessons.length > 0 && (
          <div className="w-full bg-surface-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-start">
            <h3 className="font-semibold text-sm text-white">{t(lang, 'lessonsTitle')}</h3>
            {completionSummary.lessons.map((l, i) => (
              <div key={i} className="text-xs text-slate-400">
                <div className="text-sm font-semibold text-slate-200" dir="auto">{l.name}</div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 mt-0.5">
                  <dt>{t(lang, 'lessonPlan')}</dt>
                  <dd><bdi>{l.plan}</bdi></dd>
                  <dt>{t(lang, 'lessonDone')}</dt>
                  <dd className="text-white"><bdi>{l.done}</bdi></dd>
                  {l.next && (
                    <>
                      <dt>{t(lang, 'lessonNext')}</dt>
                      <dd className="text-emerald-300"><bdi>{l.next}</bdi></dd>
                    </>
                  )}
                </dl>
              </div>
            ))}
          </div>
        )}
        <WorkoutRewards data={completionSummary.rewards} />
        <div className="w-full space-y-2">
          <button
            onClick={() => {
              setCompletionSummary(null);
              clearActiveWorkout();
              setActiveTab('progress');
            }}
            className="w-full py-3.5 rounded-2xl bg-emerald-500 text-slate-950 font-bold text-sm"
          >
            {t(lang, 'viewProgress')}
          </button>
          <button
            onClick={() => {
              setCompletionSummary(null);
              clearActiveWorkout();
              setActiveTab('plan');
            }}
            className="w-full py-3 rounded-2xl bg-surface-900 border border-slate-700 text-slate-200 font-semibold text-sm"
          >
            {t(lang, 'viewHarmonizer')}
          </button>
        </div>
      </div>
    );
  }

  if (!activePlan) {
    return (
      <div className="py-14 text-center space-y-4">
        <Dumbbell className="w-12 h-12 text-slate-600 mx-auto" />
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-slate-200">{t(lang, 'noActiveWorkout')}</h2>
          <p className="text-sm text-slate-400 max-w-xs mx-auto">{t(lang, 'noActiveDesc')}</p>
        </div>
        <button type="button" onClick={() => setActiveTab('today')} className={mainButton}>
          {t(lang, 'goToToday')}
        </button>
      </div>
    );
  }

  const unit = profile.unitSystem;
  const maxHr = estimateMaxHr(profile.birthYear);
  const patchBlock = (index: number, change: (blk: LiveExercise) => LiveExercise) =>
    setBlocks((prev) => prev.map((blk, i) => (i === index ? change(blk) : blk)));

  /** Lets the open sets follow the result of this one. */
  const follow = (blk: LiveExercise, setIdx: number) =>
    followResult(blk, setIdx, loadSetupFor(blk.exercise), profile.bodyweightKg);

  const patchSet = (blockIdx: number, setIdx: number, patch: Partial<LiveSet>) =>
    patchBlock(blockIdx, (blk) => {
      const changesResult = 'actualWeightKg' in patch || 'actualReps' in patch;
      const next = {
        ...blk,
        sets: blk.sets.map((s, i) => (i === setIdx ? { ...s, ...patch, touched: s.touched || changesResult } : s)),
      };
      return isSetDone(blk.sets[setIdx]) && (changesResult || 'formDegraded' in patch) ? follow(next, setIdx).block : next;
    });

  const completeSet = (blockIdx: number, setIdx: number) => {
    const doneMs = Date.now();
    const block = blocks[blockIdx];
    const target = block.sets[setIdx];
    const before = lastFinishedSet(blocks);
    const gapSec = before ? (doneMs - Date.parse(before.set.completedAt!)) / 1000 : 0;
    const finished: LiveSet = {
      ...target,
      completedAt: new Date(doneMs).toISOString(),
      actualRestSec: Math.min(
        900,
        Math.max(0, Math.round(gapSec - liftingSec(block.exercise, target.actualReps, block.secPerRep, target.side))),
      ),
    };
    const { block: updated, next } = follow(
      { ...block, sets: block.sets.map((s, i) => (i === setIdx ? finished : s)) },
      setIdx,
    );
    const restSec = next.recommendedRestSec;
    const switchSides = updated.sets.some((s) => s.setNumber === target.setNumber && !isSetDone(s));
    setRestTotalSec(restSec);
    setRestRemainingSec(restSec);
    if (switchSides) setRestReason(t(lang, 'switchSides'));
    else setRestReason(restSec === block.restSec ? null : `${restSec > block.restSec ? '+' : '−'}${Math.abs(restSec - block.restSec)}s`);
    setPulseNote(null);
    vibratePattern(40);
    setEditSetId(null);
    setNoteFor(null);
    if (isExerciseDone(updated) || block.supersetGroup) setPickedId(null);
    announceSetComplete(lang, audioCoachEnabled, {
      setNumber: target.setNumber,
      nextRestSec: restSec,
      adaptationNote: next.message,
      switchSides,
    });
    patchBlock(blockIdx, () => updated);
  };

  const applyMidWorkoutTimeBudget = () => {
    const fitted = fitToTime(
      blocks,
      aerobicBlocks,
      Math.max(5, remainingBudgetInput) * 60,
      tf(lang, 'liveTrim', { n: remainingBudgetInput }),
    );
    setBlocks(fitted.exercises);
    setAerobicBlocks(fitted.cardio);
    setShowTimeModal(false);
  };

  /** The moment a pulse was taken, so that the number can be read correctly later. */
  const momentOf = (atMs: number): Pick<HeartRateLog, 'context' | 'exerciseId' | 'setNumber' | 'secondsAfterSet'> => {
    const last = lastFinishedSet(blocks);
    const sinceSet = last ? Math.max(0, Math.round((atMs - Date.parse(last.set.completedAt!)) / 1000)) : null;
    const recent = sinceSet !== null && sinceSet <= PULSE_BELONGS_TO_SET_SEC;
    const machine = aerobicBlocks.find((a) => a.id === pulseFor) ?? (recent ? undefined : aerobicBlocks.find((a) => a.id === openId));
    if (machine) return { context: 'cardio', exerciseId: machine.exercise.id, setNumber: null, secondsAfterSet: null };
    if (!last) return { context: 'pre_workout', exerciseId: null, setNumber: null, secondsAfterSet: null };
    return {
      context: recent ? 'post_set' : 'mid_workout',
      exerciseId: last.exercise.exercise.id,
      setNumber: last.set.setNumber,
      secondsAfterSet: sinceSet,
    };
  };
  const momentText = (atMs: number): string => {
    const moment = momentOf(atMs);
    const name = [...blocks, ...aerobicBlocks].find((b) => b.exercise.id === moment.exerciseId)?.exercise.name;
    return pulseMoment(moment, name, lang) ?? '';
  };

  const handleHrSaved = (res: { bpm: number; confidence: number; method: 'camera_ppg' | 'manual'; atMs: number }) => {
    const { atMs, ...reading } = res;
    const moment = momentOf(atMs);
    db.saveHeartRateLog({ workoutId, ...reading, ...moment, recordedAt: new Date(atMs).toISOString() });
    const verdict = judgePulse({ bpm: res.bpm, ...moment }, maxHr);
    if (moment.context === 'cardio') {
      setAerobicBlocks((prev) =>
        prev.map((a) => (a.exercise.id === moment.exerciseId ? { ...a, pulses: [...a.pulses, res.bpm] } : a)),
      );
    }
    if (verdict === 'still_high') {
      setRestRemainingSec((r) => r + 30);
      setRestTotalSec((tot) => (restRemainingSec > 0 ? tot : 0) + 30);
      setRestReason('+30s');
    }
    setPulseNote(tf(lang, 'pulseSaved', { n: res.bpm, when: momentText(atMs) }));
    setLastHrBpm(res.bpm);
    setLastHrMs(Date.now());
    setPulseFor(null);
    announceHeartRateResult(lang, audioCoachEnabled, res.bpm, verdict);
    refresh();
  };

  const handleSwapSelected = (
    cand: AlternativeCandidate,
    mode: 'today' | 'permanent',
    markSourceMissing: boolean,
  ) => {
    if (swapTargetIndex === null) return;
    const curBlock = blocks[swapTargetIndex];

    if (markSourceMissing) {
      db.setGymEquipmentAvailability(activeGymId, curBlock.exercise.id, false);
    }
    if (mode === 'permanent' && curBlock.slotExerciseId) {
      db.replaceSlotExercise(curBlock.slotExerciseId, cand.exercise.id);
    }
    if (markSourceMissing || mode === 'permanent') {
      refresh();
    }

    const swapped = swapLive(curBlock, {
      ...prescribePicked(
        cand.exercise,
        planContext(activePlan.slot, activePlan.readiness),
        { exercise: curBlock.exercise, prescribedRepMin: curBlock.repMin, prescribedRepMax: curBlock.repMax },
        cand.translatedWeightKg,
      ),
      adaptationReasons: [
        `Swapped (${Math.round(cand.similarityScore * 100)}% match)`,
        cand.weightSource === 'history' ? 'Weight from your history' : 'Weight converted from the other exercise',
      ],
    });
    // Sets that are done were done on the old exercise, so they keep their own block
    if (swapped.length > 1) swapped[1].toast = tf(lang, 'swapSplit', { ex: curBlock.exercise.name });
    setBlocks((prev) => prev.flatMap((blk, bi) => (bi === swapTargetIndex ? swapped : [blk])));
    setSwapTargetIndex(null);
  };

  const handleAddExtraExercise = (ex: Exercise) => {
    const item = prescribeExtraExercise(ex, planContext(activePlan.slot, activePlan.readiness));
    if (ex.category === 'aerobic') {
      const added = liveCardioFromItem(item);
      setPickedId(added.id);
      setAerobicBlocks((prev) => [...prev, added]);
    } else {
      const added = liveExercise({ ...item, adaptationReasons: ['Added mid-workout', ...item.adaptationReasons] });
      if (blocks.length > 0) setPickedId(added.weId);
      setBlocks((prev) => [...prev, added]);
    }
    setShowAddExercise(false);
  };

  const removeBlock = (weId: string) => {
    setRemoved((prev) => [...prev, ...blocks.filter((b) => b.weId === weId && b.slotExerciseId !== null)]);
    setBlocks((prev) => prev.filter((b) => b.weId !== weId));
    setPickedId(null);
    setMoreFor(null);
  };

  // On a cardio-only day finishing means the cardio was done. Next to strength work it is an
  // optional finisher and only counts when it was marked done.
  const cardioOnly = blocks.length === 0;
  const finishedCardio = aerobicBlocks.filter((a) => a.durationMin > 0 && (a.completedAt !== null || cardioOnly));
  const nothingDone = !anySetDone && finishedCardio.length === 0;

  // The workout cannot have started after something was finished in it
  const firstDoneMs = Math.min(
    ...[...blocks.flatMap((b) => b.sets), ...aerobicBlocks].flatMap((x) => (x.completedAt ? [Date.parse(x.completedAt)] : [])),
  );
  const startNow = () => {
    setStartedMs(Date.now());
    setNowMs(Date.now());
    setShowStartTime(false);
  };

  const handleFinishWorkout = () => {
    const finishedAt = new Date().toISOString();
    const before = computeProgressFromDb(db, finishedAt);

    const workoutExercises: WorkoutExercise[] = [...blocks, ...removed].map((blk, idx) => ({
      id: blk.weId,
      workoutId,
      exerciseId: blk.exercise.id,
      substitutedFromExerciseId: blk.substitutedFromId,
      orderIndex: idx,
      prescribedSets: blk.suggested.sets,
      prescribedRepMin: blk.suggested.repMin,
      prescribedRepMax: blk.suggested.repMax,
      prescribedWeightKg: blk.suggested.weightKg,
      prescribedRestSec: blk.restSec,
      adaptationReasons: blk.adaptationReasons,
      supersetGroup: blk.supersetGroup,
    }));

    const completedSets: WorkoutSet[] = [];
    for (const blk of blocks) {
      const muscleSnapshot = buildSetMusclesSnapshot(blk.exercise);
      const setup = loadSetupFor(blk.exercise);
      // Stays 0 while the machine weight is unknown, so these sets can be corrected once it is entered
      const baseWeightKg = setup.mode === 'bar_plates' ? setup.baseKg : 0;
      for (const s of blk.sets) {
        if (!isSetDone(s)) continue;
        completedSets.push({
          id: s.id,
          workoutExerciseId: blk.weId,
          setNumber: s.setNumber,
          side: s.side,
          setType: 'working',
          prescribedWeightKg: blk.suggested.weightKg,
          prescribedReps: blk.suggested.goalReps,
          actualWeightKg: s.actualWeightKg,
          actualReps: s.actualReps,
          // Both are worked out from plan and result when the workout is saved
          rir: 0,
          hitFailure: false,
          formDegraded: s.formDegraded,
          setDurationSec: liftingSec(blk.exercise, s.actualReps, blk.secPerRep, s.side),
          actualRestSec: s.actualRestSec,
          computedE1rm: 0,
          musclesWorked: muscleSnapshot,
          baseWeightKg,
          bodyweightKg: profile.bodyweightKg,
          completedAt: s.completedAt,
          notes: s.notes.trim(),
        });
      }
    }

    const aeroLogs: AerobicLog[] = finishedCardio.map((a) => ({
      id: a.id,
      workoutId,
      exerciseId: a.exercise.id,
      zoneTarget: a.zone,
      durationSec: Math.round(a.durationMin * 60),
      distanceKm: cardioDistance(a),
      avgHr: cardioPulse(a),
      maxHr: null,
      rpe: ZONE_RPE[a.felt ?? a.zone],
      completedAt: a.completedAt ?? finishedAt,
      notes: a.notes.trim(),
      ...a.settings,
      planned: a.planned,
    }));
    const totalMin = Math.round(Math.max(60, elapsedSec) / 60);
    const plannedMin = plannedMinutes(activePlan);
    const { slot } = activePlan;

    const { performanceResidual } = finalizeAndLearnFromWorkout(
      db,
      {
        id: workoutId,
        gymId: activeGymId,
        // A free workout has no plan day, and only its content says what it was
        cycleSlotId: slot.id || null,
        checkinId: activePlan.readiness.id,
        modality: slot.id || !cardioOnly ? slot.modality : 'aerobic_z2',
        title: slot.label,
        startedAt: new Date(startedMs).toISOString(),
        finishedAt,
        durationSec: Math.max(60, elapsedSec),
        status: 'completed',
        sessionRpe,
        performanceResidual: null,
        notes: notes.trim(),
        plannedMin,
      },
      workoutExercises,
      completedSets,
      aeroLogs,
    );

    const after = computeProgressFromDb(db, finishedAt);
    const xp = after.workoutXp.find((x) => x.workoutId === workoutId) ?? null;
    const hadBadge = new Set(before.achievements.filter((a) => a.unlocked).map((a) => a.id));

    // Far enough ahead for the same day of the plan to come round again
    const comingDays = forecastFromDb(db, activeGymId, {
      availableMinutes: today.availableMinutes,
      days: db.getActiveCycleTemplate().slots.length + 4,
    }).slice(1);
    const lessons = blocks.flatMap((blk): Lesson[] => {
      const done = blk.sets.filter(isSetDone);
      if (done.length === 0) return [];
      const timed = blk.exercise.trackingMode === 'seconds';
      const { sets, weightKg, goalReps } = blk.suggested;
      let next: string | null = null;
      for (const day of comingDays) {
        const item = day.plan?.exercises.find((e) => e.exercise.id === blk.exercise.id);
        if (!item) continue;
        next = `${item.prescribedSets} × ${workText(item.prescribedWeightKg, item.goalReps, format(timed))} · ${dayName(day.dateIso, lang)}`;
        break;
      }
      return [
        {
          name: blk.exercise.name,
          plan: `${sets} × ${workText(weightKg, goalReps, format(timed))}`,
          done: resultText(done, format(timed)),
          next,
        },
      ];
    });

    markWorkoutSaved();
    setShowFinishModal(false);
    setCompletionSummary({
      residualPct: performanceResidual === null ? null : Math.round(performanceResidual * 100),
      lessons,
      totalMin,
      plannedMin,
      setsCompleted: blocks.reduce((sum, b) => sum + loggedSets(b), 0),
      aerobicMin: Math.round(aeroLogs.reduce((acc, l) => acc + l.durationSec, 0) / 60),
      rewards: {
        xp,
        levelBefore: before.level,
        levelAfter: after.level,
        scoreBefore: before.ironScore,
        scoreAfter: after.ironScore,
        rankAfter: after.rank,
        records: xp?.prs ?? [],
        badges: after.achievements.filter((a) => a.unlocked && !hadBadge.has(a.id)).map((a) => a.id),
      },
    });
  };

  const patchCardio = (id: string, patch: Partial<LiveCardio>) =>
    setAerobicBlocks((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const format = (timed: boolean): TextFormat => ({ timed, unit, lang });
  const setText = (s: LiveSet, timed: boolean) => workText(s.actualWeightKg, s.actualReps, format(timed));
  /** "Plan: 85 kg × 5 (4–6)" */
  const planText = (blk: LiveExercise, timed: boolean) => {
    const { weightKg, goalReps, repMin, repMax } = blk.suggested;
    return `${workText(weightKg, goalReps, format(timed))}${repMin < repMax ? ` (${repMin}–${repMax})` : ''}`;
  };

  const noteField = (value: string, onChange: (text: string) => void) => (
    <input
      type="text"
      autoFocus
      dir="auto"
      aria-label={t(lang, 'noteAdd')}
      placeholder={t(lang, 'noteHint')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && setNoteFor(null)}
      className={field}
    />
  );

  const renderSetEditor = (blk: LiveExercise, bIdx: number, s: LiveSet, sIdx: number) => {
    const setup = loadSetupFor(blk.exercise);
    const timed = blk.exercise.trackingMode === 'seconds';
    const canAddWeight = setup.mode !== 'none' && setup.stepKg > 0;
    const showWeight = canAddWeight && !(timed && s.actualWeightKg === 0);
    const repStep = timed ? 5 : 1;
    const change = (patch: Partial<LiveSet>) => patchSet(bIdx, sIdx, patch);
    const done = isSetDone(s);
    const moreOpen = moreFor === s.id;
    return (
      <div key={s.id} className="rounded-2xl bg-surface-950/70 border border-emerald-500/35 p-3 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-sm font-bold text-white">
            {tf(lang, 'setOf', { n: s.setNumber, m: setCount(blk) })}
            {s.side && <> · {t(lang, s.side === 'left' ? 'sideLeft' : 'sideRight')}</>}
          </span>
          <span className="text-xs text-slate-400"><bdi>{tf(lang, 'planLine', { p: isolate(planText(blk, timed)) })}</bdi></span>
        </div>
        <StepperGrid>
          {showWeight && (
            <Stepper
              big
              label={t(lang, setup.mode === 'bodyweight' ? 'stepAdded' : 'stepWeight')}
              unit={unit}
              value={exactWeight(s.actualWeightKg, unit)}
              onStep={(d) => change({ actualWeightKg: Math.max(0, stepLoad(s.actualWeightKg, setup, d)) })}
              onType={(n) => change({ actualWeightKg: displayToKg(n, unit) })}
            />
          )}
          <Stepper
            big
            label={t(lang, timed ? 'stepSeconds' : 'stepReps')}
            value={s.actualReps}
            onStep={(d) => change({ actualReps: Math.max(1, s.actualReps + d * repStep) })}
            onType={(n) => change({ actualReps: Math.round(n) })}
          />
        </StepperGrid>
        <LoadLine exercise={blk.exercise} weightKg={s.actualWeightKg} />
        {done ? (
          <button type="button" onClick={() => setEditSetId(null)} className={mainButton}>
            <Check className="w-5 h-5 stroke-[3]" /> {t(lang, 'close')}
          </button>
        ) : (
          <button type="button" disabled={s.actualReps < 1} onClick={() => completeSet(bIdx, sIdx)} className={mainButton}>
            <Check className="w-5 h-5 stroke-[3]" /> {t(lang, 'setDone')}
          </button>
        )}
        {(noteFor === s.id || s.notes) && noteField(s.notes, (notes) => change({ notes }))}
        <div className="flex flex-wrap gap-2">
          {noteFor !== s.id && !s.notes && (
            <button type="button" onClick={() => setNoteFor(s.id)} className={`${quietButton} flex-1`}>
              <SquarePen className="w-4 h-4 text-emerald-400" /> {t(lang, 'noteAdd')}
            </button>
          )}
          {done && (
            <button type="button" onClick={() => change({ completedAt: null })} className={`${quietButton} flex-1`}>
              {t(lang, 'setUndo')}
            </button>
          )}
          <MoreButton open={moreOpen} onClick={() => setMoreFor(moreOpen ? null : s.id)} />
        </div>
        {moreOpen && (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={s.formDegraded} onClick={() => change({ formDegraded: !s.formDegraded })} className={chip(s.formDegraded)}>
              {t(lang, 'formBroke')}
            </button>
            {canAddWeight && !showWeight && (
              <button type="button" onClick={() => change({ actualWeightKg: stepLoad(0, setup, 1) })} className={chip(false)}>
                {t(lang, 'stepAdded')}
              </button>
            )}
            {removeSet(blk, sIdx) !== blk && (
              <button
                type="button"
                onClick={() => {
                  setEditSetId(null);
                  patchBlock(bIdx, (b) => removeSet(b, sIdx));
                }}
                className={`${chip(false)} !text-rose-300`}
              >
                {t(lang, 'removeSet')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderBlock = (blk: LiveExercise, bIdx: number) => {
    const open = openId === blk.weId;
    const timed = blk.exercise.trackingMode === 'seconds';
    const done = doneSets(blk);
    const activeSet = blk.sets.find((s) => s.id === editSetId) ?? blk.sets.find((s) => !isSetDone(s));
    const moreOpen = moreFor === blk.weId;
    const first = blk.sets.find((s) => !isSetDone(s)) ?? blk.sets[blk.sets.length - 1];
    return (
      <section
        key={blk.weId}
        ref={open ? openRef : undefined}
        className={`bg-surface-900 border rounded-2xl ${open ? 'border-slate-700' : 'border-slate-800'}`}
      >
        <div className="flex items-center gap-3 ps-2.5">
          <ExerciseSchematic exercise={blk.exercise} size={open ? 'sm' : 'xs'} />
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              setPickedId(open ? 'none' : blk.weId);
              setEditSetId(null);
            }}
            className="flex-1 min-w-0 min-h-[3.75rem] py-2 pe-3 flex items-center gap-2 text-start"
          >
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold text-white" dir="auto">
                {blk.exercise.name}
                {blk.supersetGroup && <span className="ms-1.5 text-2xs text-purple-300">{blk.supersetGroup}</span>}
              </span>
              <span className="block text-xs text-slate-400">
                <bdi>{done}/{setCount(blk)}</bdi> {t(lang, 'sets')}
                {!isExerciseDone(blk) && first && !open && <> · <bdi>{setText(first, timed)}</bdi></>}
                {open && (
                  <>
                    {' · '}
                    <bdi>{blk.repMin}–{blk.repMax}</bdi> {t(lang, timed ? 'secShort' : 'reps')}
                    {isPerSideExercise(blk.exercise) && ` ${t(lang, 'eachSide')}`}
                  </>
                )}
              </span>
            </span>
            {isExerciseDone(blk) && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
            <Chevron open={open} />
          </button>
        </div>

        {open && (
          <div className="px-3 pb-3 pt-1 space-y-2.5">
            {blk.toast && (
              <div className="text-xs bg-sky-500/10 text-sky-200 rounded-xl px-3 py-2 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="flex-1" dir="auto">{blk.toast}</span>
              </div>
            )}
            {blk.sets.map((s, sIdx) =>
              s === activeSet ? (
                renderSetEditor(blk, bIdx, s, sIdx)
              ) : (
                <div key={s.id} className="rounded-xl bg-surface-800/40">
                  <div className="flex items-center">
                    <button
                      type="button"
                      onClick={() => setEditSetId(s.id)}
                      className="flex-1 min-w-0 min-h-[2.75rem] ps-3 py-2 flex items-center gap-3 text-sm text-start"
                    >
                      <span className="text-slate-500 tabular-nums">{s.setNumber}</span>
                      {s.side && <span className="text-xs text-slate-400">{t(lang, s.side === 'left' ? 'sideLeft' : 'sideRight')}</span>}
                      <span className={`flex-1 min-w-0 ${isSetDone(s) ? 'font-semibold text-white' : 'text-slate-400'}`}>
                        <bdi>{setText(s, timed)}</bdi>
                        {isSetDone(s) && (s.actualWeightKg !== blk.suggested.weightKg || s.actualReps !== blk.suggested.goalReps) && (
                          <span className="block text-2xs font-normal text-slate-400">
                            <bdi>{tf(lang, 'plannedShort', { p: isolate(workText(blk.suggested.weightKg, blk.suggested.goalReps, format(timed))) })}</bdi>
                          </span>
                        )}
                      </span>
                      {isSetDone(s) && <Check className="w-4 h-4 text-emerald-400 stroke-[3]" />}
                    </button>
                    {isSetDone(s) && (
                      <button
                        type="button"
                        aria-label={t(lang, 'noteAdd')}
                        aria-expanded={noteFor === s.id}
                        onClick={() => setNoteFor(noteFor === s.id ? null : s.id)}
                        className="w-11 h-11 shrink-0 flex items-center justify-center"
                      >
                        <SquarePen className={`w-4 h-4 ${s.notes ? 'text-emerald-400' : 'text-slate-500'}`} />
                      </button>
                    )}
                  </div>
                  {noteFor === s.id ? (
                    <div className="px-2 pb-2">{noteField(s.notes, (notes) => patchSet(bIdx, sIdx, { notes }))}</div>
                  ) : (
                    s.notes && <p className="px-3 pb-2 text-xs text-slate-300" dir="auto">{s.notes}</p>
                  )}
                </div>
              ),
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => patchBlock(bIdx, addSet)} className={`${quietButton} flex-1`}>
                <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addSet')}
              </button>
              <button type="button" onClick={() => setSwapTargetIndex(bIdx)} className={`${quietButton} flex-1`}>
                <ArrowLeftRight className="w-4 h-4 text-emerald-400" /> {t(lang, 'swap')}
              </button>
              <MoreButton open={moreOpen} onClick={() => setMoreFor(moreOpen ? null : blk.weId)} />
            </div>
            {moreOpen && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      openFormCoachForExercise({
                        exerciseId: blk.exercise.id,
                        weightKg: first?.actualWeightKg,
                        reps: first?.actualReps,
                      })
                    }
                    className={quietButton}
                  >
                    <Video className="w-4 h-4 text-sky-300" /> {t(lang, 'formVideo')}
                  </button>
                  <button type="button" onClick={() => announceExerciseExplanation(lang, true, blk.exercise)} className={quietButton}>
                    <Volume2 className="w-4 h-4 text-emerald-400" /> {t(lang, 'explainExercise')}
                  </button>
                  {!isExerciseStarted(blk) && (
                    <button type="button" onClick={() => removeBlock(blk.weId)} className={`${quietButton} !text-rose-300`}>
                      <Trash2 className="w-4 h-4" /> {t(lang, 'removeExercise')}
                    </button>
                  )}
                </div>
                <MuscleBreakdownPills muscles={blk.exercise.muscles} lang={lang} />
                <div className="text-xs text-slate-400 space-y-1">
                  <p>
                    {t(lang, 'rest')} {blk.restSec} {t(lang, 'secShort')}
                  </p>
                  {blk.adaptationReasons.map((r) => (
                    <p key={r} dir="auto">{r}</p>
                  ))}
                  {blk.exercise.instructions && <p dir="auto">{blk.exercise.instructions}</p>}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  const renderCardio = (ab: LiveCardio) => {
    const open = openId === ab.id;
    const moreOpen = moreFor === ab.id;
    const done = ab.completedAt !== null;
    const settings = settingsText(ab.settings, lang);
    const planned = [tf(lang, 'nMin', { n: ab.planned.durationMin }), settingsText(ab.planned, lang)].filter(Boolean).join(' · ');
    const pulse = cardioPulse({ ...ab, avgHr: '' });
    const distance = cardioDistance({ ...ab, distanceKm: '' });
    return (
      <section
        key={ab.id}
        ref={open ? openRef : undefined}
        className={`bg-surface-900 border rounded-2xl ${open ? 'border-slate-700' : 'border-slate-800'}`}
      >
        <div className="flex items-center gap-3 ps-2.5">
          <ExerciseSchematic exercise={ab.exercise} size={open ? 'sm' : 'xs'} />
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setPickedId(open ? 'none' : ab.id)}
            className="flex-1 min-w-0 min-h-[3.75rem] py-2 pe-3 flex items-center gap-2 text-start"
          >
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold text-white" dir="auto">{ab.exercise.name}</span>
              <span className="block text-xs text-slate-400">
                <bdi>{[tf(lang, 'nMin', { n: ab.durationMin }), settings].filter(Boolean).join(' · ')}</bdi>
              </span>
            </span>
            {done && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
            <Chevron open={open} />
          </button>
        </div>
        {open && (
          <div className="px-3 pb-3 pt-1 space-y-3">
            <EffortHint zone={ab.zone} />
            <p className="text-xs text-slate-400"><bdi>{tf(lang, 'planLine', { p: isolate(planned) })}</bdi></p>
            <StepperGrid>
              <Stepper
                big
                label={t(lang, 'stepMinutes')}
                value={ab.durationMin}
                onStep={(d) => patchCardio(ab.id, { durationMin: Math.max(1, ab.durationMin + d) })}
                onType={(n) => patchCardio(ab.id, { durationMin: Math.round(n) })}
              />
              <CardioFields
                big
                exercise={ab.exercise}
                value={ab.settings}
                onChange={(patch) => patchCardio(ab.id, { settings: { ...ab.settings, ...patch } })}
              />
            </StepperGrid>
            <button
              type="button"
              onClick={() => {
                patchCardio(ab.id, { completedAt: done ? null : new Date().toISOString() });
                setPickedId(null);
              }}
              className={done ? `${quietButton} w-full` : mainButton}
            >
              <Check className="w-5 h-5 stroke-[3]" /> {t(lang, done ? 'cardioUndo' : 'cardioMark')}
            </button>
            {(noteFor === ab.id || ab.notes) && noteField(ab.notes, (notes) => patchCardio(ab.id, { notes }))}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setPulseFor(ab.id)} className={`${quietButton} flex-1`}>
                <HeartPulse className="w-4 h-4 text-rose-300" /> {t(lang, 'pulseMeasure')}
                {pulse !== null && <bdi>({ab.pulses.join(', ')})</bdi>}
              </button>
              {noteFor !== ab.id && !ab.notes && (
                <button type="button" onClick={() => setNoteFor(ab.id)} className={`${quietButton} flex-1`}>
                  <SquarePen className="w-4 h-4 text-emerald-400" /> {t(lang, 'noteAdd')}
                </button>
              )}
              <MoreButton open={moreOpen} onClick={() => setMoreFor(moreOpen ? null : ab.id)} />
            </div>
            {moreOpen && (
              <div className="space-y-3 text-xs text-slate-400">
                <div role="group" aria-label={t(lang, 'cardioFelt')} className="space-y-1.5">
                  <div>{t(lang, 'cardioFelt')}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {ZONES.map((z) => (
                      <button key={z} type="button" aria-pressed={ab.felt === z} onClick={() => patchCardio(ab.id, { felt: ab.felt === z ? null : z })} className={chip(ab.felt === z)}>
                        {t(lang, `zone_${z}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-2.5 text-sm grid-cols-[repeat(auto-fit,minmax(min(100%,9em),1fr))]">
                  <label className="space-y-1">
                    <span className="text-2xs">{t(lang, 'avgPulse')}</span>
                    <input type="number" inputMode="numeric" placeholder={pulse === null ? '' : String(pulse)} value={ab.avgHr} onChange={(e) => patchCardio(ab.id, { avgHr: e.target.value })} className={field} />
                  </label>
                  <label className="space-y-1">
                    <span className="text-2xs">{t(lang, 'distanceKm')}</span>
                    <input type="number" inputMode="decimal" step="any" placeholder={distance === null ? '' : String(distance)} value={ab.distanceKm} onChange={(e) => patchCardio(ab.id, { distanceKm: e.target.value })} className={field} />
                  </label>
                </div>
                {ab.exercise.instructions && <p dir="auto">{ab.exercise.instructions}</p>}
                <button
                  type="button"
                  onClick={() => {
                    setAerobicBlocks((prev) => prev.filter((x) => x.id !== ab.id));
                    setPickedId(null);
                  }}
                  className={`${quietButton} !text-rose-300`}
                >
                  <Trash2 className="w-4 h-4" /> {t(lang, 'removeExercise')}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  const resting = restRemainingSec > 0;
  const smallKey = 'min-h-[2.25rem] px-2.5 rounded-lg bg-surface-950 border border-slate-700 text-xs font-bold text-slate-200';

  return (
    <div className="space-y-3 pb-24">
      {/* Always on top: title, time, rest timer */}
      <div ref={headerRef} className="sticky top-0 z-30 -mx-4 px-4 py-2 bg-surface-950/95 backdrop-blur-md border-b border-slate-800 space-y-2">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <div className="font-bold text-sm text-white truncate" dir="auto">{activePlan.slot.label}</div>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
              <button
                type="button"
                onClick={() => setShowStartTime(true)}
                aria-label={`${formatDurationClock(elapsedSec)}, ${t(lang, 'startTimeChange')}`}
                className="-my-1.5 py-1.5 pe-1 flex items-center gap-1 tabular-nums text-emerald-300 underline decoration-dotted underline-offset-4"
              >
                <Clock className="w-3.5 h-3.5" /> {formatDurationClock(elapsedSec)}
              </button>
              {estimatedRemainingMin > 0 && <span>{tf(lang, 'minLeft', { n: estimatedRemainingMin })}</span>}
              {totalPlannedSets > 0 && (
                <span>
                  <bdi>{totalCompletedSets}/{totalPlannedSets}</bdi> {t(lang, 'sets')}
                </span>
              )}
            </div>
          </div>
          <MoreButton iconOnly open={showOptions} onClick={() => setShowOptions((v) => !v)} />
          <button
            type="button"
            onClick={() => setShowFinishModal(true)}
            className="min-h-[2.5rem] px-3.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs shrink-0"
          >
            {t(lang, 'finishAndLearn')}
          </button>
        </div>

        {showOptions && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setRemainingBudgetInput(Math.min(75, Math.max(10, Math.round(estimatedRemainingMin / 5) * 5)));
                setShowTimeModal(true);
                setShowOptions(false);
              }}
              className={`${quietButton} flex-1`}
            >
              <Clock className="w-4 h-4" /> {t(lang, 'fitTimeBtn')}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowStartTime(true);
                setShowOptions(false);
              }}
              className={`${quietButton} flex-1`}
            >
              <History className="w-4 h-4" /> {t(lang, 'startTimeChange')}
            </button>
            <button
              type="button"
              onClick={() => {
                setPulseFor('rest');
                setShowOptions(false);
              }}
              className={`${quietButton} flex-1`}
            >
              <HeartPulse className="w-4 h-4 text-rose-300" /> {t(lang, 'hrCheck')}
              {lastHrBpm !== null && ` (${lastHrBpm})`}
            </button>
          </div>
        )}

        {(anySetDone || resting) && (
          <div className="relative rounded-xl bg-surface-900 border border-slate-800 overflow-hidden">
            {resting && restTotalSec > 0 && (
              <div
                className="absolute inset-y-0 start-0 bg-emerald-500/15 transition-all duration-1000"
                style={{ width: `${Math.min(100, (restRemainingSec / restTotalSec) * 100)}%` }}
              />
            )}
            <div className="relative min-h-[2.75rem] px-3 py-1 flex flex-wrap items-center gap-2">
              <Timer className={`w-4 h-4 ${resting ? 'text-emerald-400' : 'text-slate-500'}`} />
              {resting ? (
                <>
                  <span className="text-xs text-slate-300">{t(lang, 'adaptiveRest')}</span>
                  <span className="font-extrabold text-lg text-white tabular-nums">{formatDurationClock(restRemainingSec)}</span>
                  {restReason && <bdi className="text-2xs font-semibold text-sky-300">{restReason}</bdi>}
                  <span className="ms-auto flex items-center gap-1" dir="ltr">
                    <button type="button" onClick={() => setRestRemainingSec((s) => Math.max(0, s - 15))} className={smallKey}>
                      −15
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRestRemainingSec((s) => s + 15);
                        setRestTotalSec((tot) => tot + 15);
                      }}
                      className={smallKey}
                    >
                      +15
                    </button>
                    <button type="button" onClick={() => setRestRemainingSec(0)} className={smallKey} aria-label={t(lang, 'skipRest')}>
                      <SkipForward className="w-4 h-4" />
                    </button>
                  </span>
                </>
              ) : (
                <span className="text-xs font-semibold text-emerald-300">{t(lang, 'readyToLift')}</span>
              )}
            </div>
          </div>
        )}
      </div>

      {nothingDone && elapsedSec >= LATE_START_SEC && (
        <div className="ps-3 pe-1.5 py-1.5 rounded-xl bg-emerald-500/10 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-emerald-100">
          <span className="flex-1 min-w-[9em]">{tf(lang, 'lateStart', { n: Math.floor(elapsedSec / 60) })}</span>
          <button type="button" onClick={startNow} className={`${quietButton} shrink-0`}>
            <History className="w-4 h-4 text-emerald-400" /> {t(lang, 'startFromNow')}
          </button>
        </div>
      )}

      {hrCheckDue && (
        <div className="ps-3 rounded-xl bg-rose-500/10 flex items-center gap-2 text-xs text-rose-200">
          <button type="button" onClick={() => setPulseFor('rest')} className="flex-1 min-h-[2.5rem] flex items-center gap-2 text-start">
            <HeartPulse className="w-4 h-4 text-rose-400 shrink-0" /> {t(lang, 'hrDueBanner')}
          </button>
          <button type="button" onClick={() => setHrDismissedMs(Date.now())} className="p-3" aria-label={t(lang, 'close')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {pulseNote && (
        <button type="button" onClick={() => setPulseNote(null)} className="w-full px-3 py-2 rounded-xl bg-surface-900 border border-slate-800 flex items-center gap-2 text-xs text-slate-200 text-start">
          <HeartPulse className="w-4 h-4 text-rose-400 shrink-0" /> <span className="flex-1" dir="auto">{pulseNote}</span>
          <X className="w-4 h-4 text-slate-500" />
        </button>
      )}

      {blocks.map(renderBlock)}
      {aerobicBlocks.map(renderCardio)}

      <button type="button" onClick={() => setShowAddExercise(true)} className={`${quietButton} w-full`}>
        <Plus className="w-4 h-4 text-emerald-400" /> {t(lang, 'addExerciseMid')}
      </button>
      {nextId === null && !nothingDone && (
        <button type="button" onClick={() => setShowFinishModal(true)} className={mainButton}>
          <Check className="w-5 h-5 stroke-[3]" /> {t(lang, 'finishAndLearn')}
        </button>
      )}

      {pulseFor !== null && (
        <HeartRateModal
          lang={lang}
          moment={momentText}
          judge={(bpm, atMs) => ({ verdict: judgePulse({ bpm, ...momentOf(atMs) }, maxHr), zone: zoneOfPulse(bpm, maxHr) })}
          onSave={handleHrSaved}
          onClose={() => setPulseFor(null)}
        />
      )}

      {showStartTime && (
        <StartTimeSheet
          startedMs={startedMs}
          firstDoneMs={firstDoneMs}
          onNow={startNow}
          onSave={(ms) => {
            setStartedMs(ms);
            setShowStartTime(false);
          }}
          onClose={() => setShowStartTime(false)}
        />
      )}

      {showTimeModal && (
        <Sheet title={t(lang, 'fitTimeTitle')} onClose={() => setShowTimeModal(false)}>
          <p className="text-sm text-slate-400">{t(lang, 'fitTimeHint')}</p>
          <div className="flex flex-wrap gap-1.5">
            {[15, 25, 35, 45].map((m) => (
              <button key={m} type="button" aria-pressed={remainingBudgetInput === m} onClick={() => setRemainingBudgetInput(m)} className={`${chip(remainingBudgetInput === m)} flex-1`}>
                {m}
              </button>
            ))}
          </div>
          <input
            type="range"
            min={10}
            max={75}
            step={5}
            value={remainingBudgetInput}
            onChange={(e) => setRemainingBudgetInput(Number(e.target.value))}
            aria-label={t(lang, 'fitTimeTitle')}
            className="w-full accent-emerald-500"
          />
          <button type="button" onClick={applyMidWorkoutTimeBudget} className={mainButton}>
            {t(lang, 'applyTimeBudget')} · {tf(lang, 'nMin', { n: remainingBudgetInput })}
          </button>
        </Sheet>
      )}

      {swapTargetIndex !== null && blocks[swapTargetIndex] && (
        <SwapExerciseModal
          sourceExercise={blocks[swapTargetIndex].exercise}
          sourceWeightKg={blocks[swapTargetIndex].sets.at(-1)?.actualWeightKg ?? 0}
          targetReps={blocks[swapTargetIndex].repMin}
          canSaveToPlan={blocks[swapTargetIndex].slotExerciseId !== null}
          onSelect={handleSwapSelected}
          onClose={() => setSwapTargetIndex(null)}
        />
      )}

      {showAddExercise && (
        <ExercisePicker
          title={t(lang, 'addExerciseMid')}
          exclude={[...blocks.map((b) => b.exercise.id), ...aerobicBlocks.map((a) => a.exercise.id)]}
          recommendFor={{ slot: activePlan.slot, items: blocks.map((b) => ({ exercise: b.exercise, sets: setCount(b) })) }}
          onPick={handleAddExtraExercise}
          onClose={() => setShowAddExercise(false)}
        />
      )}

      {showFinishModal && (
        <Sheet
          title={t(lang, 'finishAndLearn')}
          sub={
            <>
              <bdi>{totalCompletedSets}/{totalPlannedSets}</bdi> {t(lang, 'sets')} · {formatDurationClock(elapsedSec)}
              {lastHrBpm !== null && <> · {tf(lang, 'lastPulse', { n: lastHrBpm })}</>}
            </>
          }
          onClose={() => {
            setShowFinishModal(false);
            setAskDiscard(false);
          }}
        >
          {nothingDone ? (
            <p className="text-sm text-amber-200">{t(lang, 'nothingYet')}</p>
          ) : (
            <>
              <div role="group" aria-label={t(lang, 'effort')} className="space-y-2">
                <div className="text-sm text-slate-200">{t(lang, 'effort')}</div>
                <div className="flex flex-wrap gap-1.5">
                  {EFFORT_CHOICES.map(([rpe, label]) => (
                    <button key={rpe} type="button" aria-pressed={sessionRpe === rpe} onClick={() => setSessionRpe(rpe)} className={`${chip(sessionRpe === rpe)} flex-1`}>
                      {t(lang, label)}
                    </button>
                  ))}
                </div>
              </div>
              <label className="block text-sm text-slate-200 space-y-1.5">
                <span>{t(lang, 'notes')}</span>
                <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={field} />
              </label>
              <button type="button" onClick={handleFinishWorkout} className={mainButton}>
                {t(lang, 'saveWorkout')}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              if (!askDiscard && anySetDone) {
                setAskDiscard(true);
                return;
              }
              clearActiveWorkout();
              setActiveTab('today');
            }}
            className={`${quietButton} w-full !text-rose-300`}
          >
            {t(lang, askDiscard ? 'discardSure' : 'discard')}
          </button>
        </Sheet>
      )}
    </div>
  );
}
