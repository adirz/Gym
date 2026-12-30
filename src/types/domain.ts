import type { Illustration } from 'gym-illustration-maker';

export type UnitSystem = 'kg' | 'lb';
export type AppLanguage = 'en' | 'he';

export type ExerciseCategory = 'strength' | 'aerobic' | 'mobility';

export type MovementPattern =
  | 'horizontal_push'
  | 'incline_push'
  | 'vertical_push'
  | 'horizontal_pull'
  | 'vertical_pull'
  | 'knee_dominant'
  | 'hip_hinge'
  | 'glute_isolation'
  | 'quad_isolation'
  | 'hamstring_isolation'
  | 'calf_raise'
  | 'lateral_raise'
  | 'rear_delt'
  | 'elbow_flexion'
  | 'elbow_extension'
  | 'core_flexion'
  | 'core_stability'
  | 'carry_loaded'
  | 'aerobic_low_impact'
  | 'aerobic_high_impact'
  | 'aerobic_full_body';

export type EquipmentType =
  | 'barbell'
  | 'dumbbell'
  | 'cable'
  | 'plate_loaded_machine'
  | 'pin_loaded_machine'
  | 'smith_machine'
  | 'kettlebell'
  | 'bodyweight'
  | 'cardio_machine'
  | 'outdoor_cardio';

export type ResistanceProfile = 'ascending' | 'descending' | 'bell' | 'constant';

export type MuscleGroup =
  | 'upper_chest'
  | 'mid_chest'
  | 'lower_chest'
  | 'chest' // legacy alias retained for backward compatibility with older backups
  | 'front_delts'
  | 'side_delts'
  | 'rear_delts'
  | 'lats'
  | 'upper_back'
  | 'lower_back'
  | 'biceps'
  | 'triceps'
  | 'forearms'
  | 'quads'
  | 'hamstrings'
  | 'glutes'
  | 'calves'
  | 'abs'
  | 'obliques'
  | 'core' // legacy alias of 'abs', retained for older backups and AI replies
  | 'cardio_system';

export const ALL_MUSCLE_GROUPS: MuscleGroup[] = [
  'upper_chest',
  'mid_chest',
  'lower_chest',
  'front_delts',
  'side_delts',
  'rear_delts',
  'lats',
  'upper_back',
  'lower_back',
  'biceps',
  'triceps',
  'forearms',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'abs',
  'obliques',
];

/** Direct trunk work. Stabilizer credit from squats or push-ups does not count as training abs. */
export const CORE_MUSCLES: MuscleGroup[] = ['abs', 'obliques'];

/** Maps the two retired muscle names onto the ones the app tracks today. */
export function normalizeMuscleGroup(mg: MuscleGroup): MuscleGroup {
  if (mg === 'chest') return 'mid_chest';
  if (mg === 'core') return 'abs';
  return mg;
}

export const MUSCLE_LABELS: Record<MuscleGroup, string> = {
  upper_chest: 'Upper Chest',
  mid_chest: 'Mid Chest',
  lower_chest: 'Lower Chest',
  chest: 'Mid Chest',
  front_delts: 'Front Delts',
  side_delts: 'Side Delts',
  rear_delts: 'Rear Delts',
  lats: 'Lats',
  upper_back: 'Upper Back',
  lower_back: 'Lower Back',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  abs: 'Abs',
  obliques: 'Obliques',
  core: 'Abs',
  cardio_system: 'Cardio',
};

export const MUSCLE_LABELS_HE: Record<MuscleGroup, string> = {
  upper_chest: 'חזה עליון',
  mid_chest: 'חזה אמצעי',
  lower_chest: 'חזה תחתון',
  chest: 'חזה אמצעי',
  front_delts: 'כתף קדמית',
  side_delts: 'כתף צידית',
  rear_delts: 'כתף אחורית',
  lats: 'גב רחב (לאטס)',
  upper_back: 'גב עליון',
  lower_back: 'גב תחתון',
  biceps: 'יד קדמית',
  triceps: 'יד אחורית',
  forearms: 'אמות',
  quads: 'ארבע ראשי',
  hamstrings: 'המסטרינגס',
  glutes: 'ישבן',
  calves: 'תאומים',
  abs: 'בטן',
  obliques: 'אלכסונים',
  core: 'בטן',
  cardio_system: 'אירובי / לב-ריאה',
};

export function getMuscleLabel(mg: MuscleGroup, lang: AppLanguage = 'en'): string {
  return lang === 'he' ? MUSCLE_LABELS_HE[mg] ?? mg : MUSCLE_LABELS[mg] ?? mg;
}

export type SlotModality =
  | 'strength_heavy'
  | 'hypertrophy_high_rep'
  | 'aerobic_z2'
  | 'aerobic_hiit'
  | 'rest';

export type TimeBucket = 'early_am' | 'midday' | 'afternoon' | 'evening';

export type AerobicZone = 'Z1' | 'Z2' | 'Z3' | 'Z4' | 'Z5';

export type SafetyFlag = 'green' | 'caution' | 'stop_adjust';

/** Which published strength table the score compares against. 'blend' averages both. */
export type StrengthReference = 'male' | 'female' | 'blend';

export interface UserProfile {
  id: string;
  unitSystem: UnitSystem;
  language: AppLanguage;
  audioCoachEnabled: boolean;
  bodyweightKg: number;
  /** False while bodyweightKg is still the shipped 78 kg placeholder. */
  bodyweightConfirmed: boolean;
  birthYear: number | null;
  strengthReference: StrengthReference;
  /** Size of all text, 1 = normal. */
  textScale: number;
  cycleLengthDays: number;
  defaultGymId: string;
  aerobicWeeklyTargetMin: number;
  keepFormVideos: boolean;
  geminiApiKey: string;
  geminiModel: string;
  geminiProxyUrl: string;
  updatedAt: string;
}

export interface Gym {
  id: string;
  name: string;
  isDefault: boolean;
  notes: string;
  createdAt: string;
}

export type MuscleWorkRole = 'primary' | 'secondary' | 'stabilizer';

export interface ExerciseMuscle {
  muscleGroup: MuscleGroup;
  role: MuscleWorkRole;
  activationWeight: number; // 1.0 primary, 0.5 add-on/secondary, 0.25 stabilizer
  workWay?: string; // e.g. 'stretch-tension', 'lockout add-on', 'spinal brace'
}

export interface SetMuscleWork {
  muscleGroup: MuscleGroup;
  role: MuscleWorkRole;
  activationWeight: number;
  workWay: string;
}

/** 'seconds' exercises store the hold time in every "reps" field. */
export type TrackingMode = 'reps' | 'seconds';

/**
 * What the logged number means and how it is loaded:
 * - bar_plates: total = bar or empty machine + plates
 * - dumbbell_pair: weight of ONE dumbbell, two are held
 * - dumbbell_single: one dumbbell, plate or kettlebell
 * - stack: the number at the pin
 * - bodyweight: kg ADDED to the body (belt, vest, plate)
 * - assisted: kg of help taken off the body
 * - none: cardio
 */
export type LoadMode =
  | 'bar_plates'
  | 'dumbbell_pair'
  | 'dumbbell_single'
  | 'stack'
  | 'bodyweight'
  | 'assisted'
  | 'none';

export interface Exercise {
  id: string;
  name: string;
  aliases: string[];
  category: ExerciseCategory;
  movementPattern: MovementPattern;
  equipmentType: EquipmentType;
  stabilityTier: 1 | 2 | 3 | 4;
  resistanceProfile: ResistanceProfile;
  isUnilateral: boolean;
  defaultIncrementKg: number;
  conversionFactor: number;
  instructions: string;
  trackingMode: TrackingMode;
  loadMode: LoadMode;
  /** Empty bar / empty machine weight. For stacks: what the machine reads with no plate selected. */
  baseWeightKg: number;
  /** Share of bodyweight the lift moves (pull-up 1.0). 0 = load is not comparable, progress by reps. */
  bodyweightFactor: number;
  source: 'seed' | 'custom' | 'photo_ai';
  photoPath: string | null;
  /** A drawing an AI made for this exercise. Left out when the library already shows it. */
  illustration?: Illustration;
  muscles: ExerciseMuscle[];
  createdAt: string;
}

export interface GymEquipment {
  gymId: string;
  exerciseId: string;
  isAvailable: boolean;
  customIncrementKg: number | null;
  customMinWeightKg: number | null;
  /** This gym's own bar / empty machine weight; null = use the exercise default. */
  customBaseWeightKg: number | null;
  /** True once the user has checked the base weight, false while it is an estimate. */
  baseWeightConfirmed: boolean;
  machineNotes: string;
  photoPath: string | null;
}

export interface CycleTemplate {
  id: string;
  name: string;
  cycleLengthDays: number;
  isActive: boolean;
  createdAt: string;
}

export interface CycleSlotExercise {
  id: string;
  slotId: string;
  exerciseId: string;
  orderIndex: number;
  defaultSets: number;
  repMin: number;
  repMax: number;
  isPrimaryLift: boolean;
}

export interface CycleSlot {
  id: string;
  templateId: string;
  slotOrder: number;
  label: string;
  modality: SlotModality;
  targetMuscles: MuscleGroup[];
  targetRepMin: number;
  targetRepMax: number;
  targetRpe: number;
  defaultRestSec: number;
  aerobicTargetMin: number;
  exercises: CycleSlotExercise[];
}

export interface ReadinessCheckin {
  id: string;
  timestamp: string;
  hourOfDay: number;
  timeBucket: TimeBucket;
  freshness: number;
  sleep: number;
  soreness: number;
  soreMuscles: MuscleGroup[];
  hoursSinceLastWorkout: number;
  availableMinutes: number;
  focusOverride: string | null;
  computedMultiplier: number;
  explanation: string[];
}

export interface Workout {
  id: string;
  gymId: string;
  cycleSlotId: string | null;
  checkinId: string | null;
  modality: SlotModality;
  title: string;
  startedAt: string;
  finishedAt: string | null;
  durationSec: number;
  status: 'planned' | 'in_progress' | 'completed' | 'abandoned';
  sessionRpe: number | null;
  /** How far the results were above (+) or below (-) what the app predicted, 0.05 = 5%. */
  performanceResidual: number | null;
  notes: string;
  /** Length the user counted on before the start: the time they set, or the length of a cardio day. */
  plannedMin?: number | null;
}

/** The `prescribed` fields are what the app suggested. They are never changed by what was lifted. */
export interface WorkoutExercise {
  id: string;
  workoutId: string;
  exerciseId: string;
  substitutedFromExerciseId: string | null;
  orderIndex: number;
  prescribedSets: number;
  prescribedRepMin: number;
  prescribedRepMax: number;
  prescribedWeightKg: number;
  prescribedRestSec: number;
  adaptationReasons: string[];
  supersetGroup: string | null;
  /** Result against the suggestion, 0.05 = 5% stronger. Null when the suggestion was only a first guess. */
  predictionError?: number | null;
}

export type Side = 'left' | 'right';

export interface WorkoutSet {
  id: string;
  workoutExerciseId: string;
  /** Left and right of the same set share their number. */
  setNumber: number;
  /** Which side was trained. Empty for exercises that train both sides at once. */
  side?: Side | null;
  setType: 'warmup' | 'working' | 'backoff';
  prescribedWeightKg: number;
  prescribedReps: number;
  actualWeightKg: number;
  actualReps: number;
  /** Reps that were probably left. Never asked for: worked out from the plan, the result and the effort. */
  rir: number;
  /** Stopped below the planned reps at a weight that was not heavier than planned. */
  hitFailure: boolean;
  formDegraded: boolean;
  /** Estimated from the reps. */
  setDurationSec: number;
  /** Pause before this set: time since the previous one, without the lifting itself. */
  actualRestSec: number;
  computedE1rm: number;
  musclesWorked?: SetMuscleWork[];
  /** Bar / empty machine part of actualWeightKg at the time of the set. */
  baseWeightKg?: number;
  /** Bodyweight on the day, so bodyweight lifts stay comparable later. */
  bodyweightKg?: number;
  completedAt: string | null;
  notes?: string;
}

export interface BaselineSet {
  weightKg: number;
  /** Reps, or seconds for timed holds. */
  reps: number;
  rir: number;
}

/** Strength known from before the app had history: the user's own log, or a cautious estimate. */
export interface StrengthBaseline {
  exerciseId: string;
  source: 'log' | 'estimate';
  sets: BaselineSet[];
  recordedAt: string;
}

export interface BodyweightEntry {
  id: string;
  weightKg: number;
  recordedAt: string;
}

export interface HeartRateLog {
  id: string;
  workoutId: string | null;
  bpm: number;
  confidence: number; // 0..1
  method: 'camera_ppg' | 'manual';
  context: 'pre_workout' | 'mid_workout' | 'post_set' | 'cardio';
  recordedAt: string;
  /** The moment of the check: the exercise, its last finished set and the seconds since that set. */
  exerciseId?: string | null;
  setNumber?: number | null;
  secondsAfterSet?: number | null;
}

/** What is set on the machine. A treadmill has incline and speed, other machines a level. */
export interface CardioSettings {
  inclinePct: number | null;
  speedKmh: number | null;
  level: number | null;
}

/** What the app suggested for a cardio part, kept next to what was done. */
export interface CardioPlan extends CardioSettings {
  zone: AerobicZone;
  durationMin: number;
}

export interface AerobicLog {
  id: string;
  workoutId: string;
  exerciseId: string;
  /** How hard it was meant to be. How hard it was follows from avgHr, or else from rpe. */
  zoneTarget: AerobicZone;
  durationSec: number;
  distanceKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  rpe: number;
  completedAt: string;
  notes: string;
  inclinePct: number | null;
  speedKmh: number | null;
  level: number | null;
  planned: CardioPlan | null;
}

export interface ExerciseModelState {
  exerciseId: string;
  currentE1rm: number;
  enduranceSlopeAlpha: number;
  consecutiveSuccesses: number;
  consecutiveFailures: number;
  lastPerformedAt: string | null;
  updatedAt: string;
  /** Unset once learned from workouts; 'log' or 'estimate' while it still comes from the baseline. */
  baselineSource?: StrengthBaseline['source'];
}

export interface ReadinessModelWeight {
  featureKey: string;
  priorWeight: number;
  learnedWeight: number;
  sampleCount: number;
  variance: number;
  updatedAt: string;
}

export interface MuscleFatigueState {
  muscleGroup: MuscleGroup;
  acuteFatigue: number;
  effectiveSets10d: number;
  lastTrainedAt: string | null;
  updatedAt: string;
}

export interface FormCorrection {
  timestampSec: number;
  issue: string;
  cue: string;
  severity: 'minor' | 'moderate' | 'high';
}

export interface KinematicMetrics {
  repCountEst: number;
  avgEccentricSec: number;
  avgConcentricSec: number;
  minKneeAngleDeg: number | null;
  minHipAngleDeg: number | null;
  minElbowAngleDeg: number | null;
  torsoLeanDeg: number | null;
  symmetryScore: number;
  framesAnalyzed: number;
}

export interface FormAnalysis {
  id: string;
  workoutSetId: string | null;
  exerciseId: string;
  videoPath: string | null;
  provider: 'mediapipe' | 'hybrid' | 'gemini' | 'claude_api' | 'openai' | 'xai';
  overallScore: number;
  safetyFlag: SafetyFlag;
  summary: string;
  strengths: string[];
  corrections: FormCorrection[];
  repBreakdown: string[];
  kinematicMetrics: KinematicMetrics | null;
  createdAt: string;
}

export interface AiQueueItem {
  id: string;
  taskType: 'machine_photo' | 'form_video' | 'alt_suggest';
  payload: Record<string, unknown>;
  mediaPath: string | null;
  status: 'pending' | 'processing' | 'done' | 'failed';
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface AlternativeCandidate {
  exercise: Exercise;
  similarityScore: number;
  isAvailableInGym: boolean;
  translatedWeightKg: number;
  weightSource: 'history' | 'converted';
  reasons: string[];
}

/** The app's own suggestion for one exercise. Stays as it was when the user changes the workout. */
export interface SuggestedWork {
  sets: number;
  repMin: number;
  repMax: number;
  /** The number of reps the app expects in each set. */
  goalReps: number;
  weightKg: number;
  cardio?: CardioPlan;
}

/** Time that comes on top of lifting and planned rests, learned from the user's own workouts. */
export interface Pace {
  /** Per set: getting into position, putting the weight back, resting a little longer. */
  setOverheadSec: number;
  /** Per exercise: walking over, setting up, loading plates, warming up. */
  changeoverSec: number;
  /** Workouts this was learned from, 0 = still the default. */
  workouts: number;
}

export interface TimeParts {
  liftSec: number;
  restSec: number;
  setupSec: number;
  cardioSec: number;
}

export interface PrescribedExercisePlan {
  exercise: Exercise;
  slotExerciseId: string;
  isPrimaryLift: boolean;
  prescribedSets: number;
  prescribedRepMin: number;
  prescribedRepMax: number;
  /** One number to aim for inside the range: what the app expects the user to manage. */
  goalReps: number;
  prescribedWeightKg: number;
  prescribedRestSec: number;
  adaptationReasons: string[];
  supersetGroup: string | null;
  suggested: SuggestedWork;
  /** Settings for cardio; the minutes are in prescribedRepMin. */
  cardio?: CardioPlan;
  /** Kept so that the time can be worked out again after an edit. */
  secPerRep?: number;
  pace?: Pace;
  estimatedDurationSec: number;
  wasSubstitutedFrom?: Exercise;
  /** Set when the user put this exercise here, with the weight they were shown while choosing it. */
  picked?: { startKg: number };
  /** What the user changed by hand. */
  changes?: ExerciseEdit;
}

/** What the user can change about one exercise before starting. */
export type ExerciseEdit = Partial<
  Pick<
    PrescribedExercisePlan,
    'prescribedSets' | 'prescribedRepMin' | 'prescribedRepMax' | 'prescribedWeightKg' | 'prescribedRestSec' | 'cardio'
  >
>;

/**
 * The user's changes to a day of the plan, for the next time it comes up. Only the changes are kept,
 * so that everything else still follows the workouts in between.
 */
export interface DayEdit {
  exercises: {
    slotExerciseId: string;
    /** Null for the exercise the plan has there. */
    exerciseId: string | null;
    startKg: number;
    changes: ExerciseEdit;
  }[];
  /** Exercises of the plan that were taken out. */
  removed: string[];
}

export interface HarmonizerSlotScore {
  slot: CycleSlot;
  score: number;
  avgMuscleRecovery: number;
  daysSinceLastDone: number | null;
  interferencePenalty: number;
  reasons: string[];
  recommendedAerobicFinisherMin: number;
}

export interface GeneratedWorkoutPlan {
  slot: CycleSlot;
  readiness: ReadinessCheckin;
  exercises: PrescribedExercisePlan[];
  aerobicFinisher: {
    exercise: Exercise;
    zone: AerobicZone;
    durationMin: number;
    reason: string;
    cardio: CardioPlan;
  } | null;
  estimatedTotalMin: number;
  time: TimeParts;
  harmonizerNotes: string[];
}
