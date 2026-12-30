export const SCHEMA_VERSION = 3;

/** Every user-data table, parents before children. Backup export and import both use this order. */
export const BACKUP_TABLES = [
  'user_profile',
  'gyms',
  'exercises',
  'exercise_muscles',
  'gym_equipment',
  'cycle_templates',
  'cycle_slots',
  'cycle_slot_exercises',
  'day_edits',
  'readiness_checkins',
  'workouts',
  'workout_exercises',
  'workout_sets',
  'heart_rate_logs',
  'aerobic_logs',
  'exercise_model_state',
  'strength_baseline',
  'bodyweight_log',
  'readiness_model_weights',
  'form_analyses',
  'coach_connection_config',
  'ai_proposals',
  'ai_audit_log',
] as const;

export const INITIAL_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_profile (
  id TEXT PRIMARY KEY,
  unit_system TEXT NOT NULL DEFAULT 'kg',
  language TEXT NOT NULL DEFAULT 'en',
  audio_coach_enabled INTEGER NOT NULL DEFAULT 1,
  bodyweight_kg REAL NOT NULL DEFAULT 78.0,
  bodyweight_confirmed INTEGER NOT NULL DEFAULT 0,
  birth_year INTEGER,
  strength_reference TEXT NOT NULL DEFAULT 'blend',
  text_scale REAL NOT NULL DEFAULT 1,
  cycle_length_days INTEGER NOT NULL DEFAULT 10,
  default_gym_id TEXT NOT NULL DEFAULT 'gym_main',
  aerobic_weekly_target_min INTEGER NOT NULL DEFAULT 120,
  keep_form_videos INTEGER NOT NULL DEFAULT 0,
  gemini_api_key_local TEXT NOT NULL DEFAULT '',
  gemini_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  gemini_proxy_url TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gyms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercises (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  category TEXT NOT NULL,
  movement_pattern TEXT NOT NULL,
  equipment_type TEXT NOT NULL,
  stability_tier INTEGER NOT NULL DEFAULT 2,
  resistance_profile TEXT NOT NULL DEFAULT 'bell',
  is_unilateral INTEGER NOT NULL DEFAULT 0,
  default_increment_kg REAL NOT NULL DEFAULT 2.5,
  conversion_factor REAL NOT NULL DEFAULT 1.0,
  instructions TEXT NOT NULL DEFAULT '',
  tracking_mode TEXT NOT NULL DEFAULT 'reps',
  load_mode TEXT NOT NULL DEFAULT '',
  base_weight_kg REAL NOT NULL DEFAULT 0,
  bodyweight_factor REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'seed',
  photo_opfs_path TEXT,
  illustration_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercise_muscles (
  exercise_id TEXT NOT NULL,
  muscle_group TEXT NOT NULL,
  role TEXT NOT NULL,
  activation_weight REAL NOT NULL DEFAULT 1.0,
  work_way TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (exercise_id, muscle_group),
  FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gym_equipment (
  gym_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  is_available INTEGER NOT NULL DEFAULT 1,
  custom_increment_kg REAL,
  custom_min_weight_kg REAL,
  custom_base_weight_kg REAL,
  base_weight_confirmed INTEGER NOT NULL DEFAULT 0,
  machine_notes TEXT NOT NULL DEFAULT '',
  photo_opfs_path TEXT,
  PRIMARY KEY (gym_id, exercise_id),
  FOREIGN KEY (gym_id) REFERENCES gyms(id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cycle_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cycle_length_days INTEGER NOT NULL DEFAULT 10,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cycle_slots (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  slot_order INTEGER NOT NULL,
  label TEXT NOT NULL,
  modality TEXT NOT NULL,
  target_muscles_json TEXT NOT NULL DEFAULT '[]',
  target_rep_min INTEGER NOT NULL DEFAULT 8,
  target_rep_max INTEGER NOT NULL DEFAULT 12,
  target_rpe REAL NOT NULL DEFAULT 8.0,
  default_rest_sec INTEGER NOT NULL DEFAULT 120,
  aerobic_target_min INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (template_id) REFERENCES cycle_templates(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cycle_slot_exercises (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  default_sets INTEGER NOT NULL DEFAULT 3,
  rep_min INTEGER NOT NULL DEFAULT 8,
  rep_max INTEGER NOT NULL DEFAULT 12,
  is_primary_lift INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (slot_id) REFERENCES cycle_slots(id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS day_edits (
  slot_id TEXT PRIMARY KEY,
  edit_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS readiness_checkins (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  hour_of_day INTEGER NOT NULL,
  time_bucket TEXT NOT NULL,
  freshness_1_5 INTEGER NOT NULL,
  sleep_1_5 INTEGER NOT NULL,
  soreness_1_5 INTEGER NOT NULL,
  sore_muscles_json TEXT NOT NULL DEFAULT '[]',
  hours_since_last_workout REAL NOT NULL DEFAULT 48.0,
  available_minutes INTEGER NOT NULL DEFAULT 60,
  focus_override TEXT,
  computed_multiplier REAL NOT NULL DEFAULT 1.0,
  explanation_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS workouts (
  id TEXT PRIMARY KEY,
  gym_id TEXT NOT NULL,
  cycle_slot_id TEXT,
  checkin_id TEXT,
  modality TEXT NOT NULL,
  title TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'in_progress',
  session_rpe REAL,
  performance_residual REAL,
  notes TEXT NOT NULL DEFAULT '',
  planned_min INTEGER,
  FOREIGN KEY (gym_id) REFERENCES gyms(id)
);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  substituted_from_exercise_id TEXT,
  order_index INTEGER NOT NULL,
  prescribed_sets INTEGER NOT NULL,
  prescribed_rep_min INTEGER NOT NULL,
  prescribed_rep_max INTEGER NOT NULL,
  prescribed_weight_kg REAL NOT NULL DEFAULT 0,
  prescribed_rest_sec INTEGER NOT NULL DEFAULT 90,
  adaptation_reason_json TEXT NOT NULL DEFAULT '[]',
  superset_group TEXT,
  prediction_error REAL,
  FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id)
);

CREATE TABLE IF NOT EXISTS workout_sets (
  id TEXT PRIMARY KEY,
  workout_exercise_id TEXT NOT NULL,
  set_number INTEGER NOT NULL,
  set_type TEXT NOT NULL DEFAULT 'working',
  prescribed_weight_kg REAL NOT NULL DEFAULT 0,
  prescribed_reps INTEGER NOT NULL DEFAULT 8,
  actual_weight_kg REAL NOT NULL DEFAULT 0,
  actual_reps INTEGER NOT NULL DEFAULT 0,
  rir REAL NOT NULL DEFAULT 2.0,
  hit_failure INTEGER NOT NULL DEFAULT 0,
  form_degraded INTEGER NOT NULL DEFAULT 0,
  set_duration_sec INTEGER NOT NULL DEFAULT 30,
  actual_rest_sec INTEGER NOT NULL DEFAULT 90,
  computed_e1rm REAL NOT NULL DEFAULT 0,
  base_weight_kg REAL NOT NULL DEFAULT 0,
  bodyweight_kg REAL NOT NULL DEFAULT 0,
  muscles_worked_json TEXT NOT NULL DEFAULT '[]',
  completed_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  side TEXT,
  FOREIGN KEY (workout_exercise_id) REFERENCES workout_exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS heart_rate_logs (
  id TEXT PRIMARY KEY,
  workout_id TEXT,
  bpm INTEGER NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.8,
  method TEXT NOT NULL DEFAULT 'camera_ppg',
  context TEXT NOT NULL DEFAULT 'mid_workout',
  recorded_at TEXT NOT NULL,
  exercise_id TEXT,
  set_number INTEGER,
  seconds_after_set INTEGER
);

CREATE TABLE IF NOT EXISTS aerobic_logs (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  zone_target TEXT NOT NULL DEFAULT 'Z2',
  duration_sec INTEGER NOT NULL DEFAULT 0,
  distance_km REAL,
  avg_hr INTEGER,
  max_hr INTEGER,
  intensity_level TEXT NOT NULL DEFAULT '',
  rpe REAL NOT NULL DEFAULT 6.0,
  completed_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  incline_pct REAL,
  speed_kmh REAL,
  machine_level REAL,
  planned_json TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id)
);

CREATE TABLE IF NOT EXISTS exercise_model_state (
  exercise_id TEXT PRIMARY KEY,
  current_e1rm REAL NOT NULL DEFAULT 0,
  endurance_slope_alpha REAL NOT NULL DEFAULT 1.0,
  avg_sec_per_rep REAL NOT NULL DEFAULT 3.2,
  consecutive_successes INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_performed_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS strength_baseline (
  exercise_id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'log',
  sets_json TEXT NOT NULL DEFAULT '[]',
  recorded_at TEXT NOT NULL,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bodyweight_log (
  id TEXT PRIMARY KEY,
  weight_kg REAL NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS readiness_model_weights (
  feature_key TEXT PRIMARY KEY,
  prior_weight REAL NOT NULL,
  learned_weight REAL NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  variance REAL NOT NULL DEFAULT 0.05,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS form_analyses (
  id TEXT PRIMARY KEY,
  workout_set_id TEXT,
  exercise_id TEXT NOT NULL,
  video_opfs_path TEXT,
  provider TEXT NOT NULL DEFAULT 'hybrid',
  overall_score REAL NOT NULL DEFAULT 0,
  safety_flag TEXT NOT NULL DEFAULT 'green',
  summary TEXT NOT NULL DEFAULT '',
  strengths_json TEXT NOT NULL DEFAULT '[]',
  corrections_json TEXT NOT NULL DEFAULT '[]',
  rep_breakdown_json TEXT NOT NULL DEFAULT '[]',
  kinematic_metrics_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (exercise_id) REFERENCES exercises(id)
);

CREATE TABLE IF NOT EXISTS ai_queue (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  media_opfs_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  result_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coach_connection_config (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'gemini',
  endpoint_url TEXT NOT NULL DEFAULT '',
  bearer_token TEXT NOT NULL DEFAULT '',
  claude_pairing_code TEXT NOT NULL DEFAULT '',
  claude_model TEXT NOT NULL DEFAULT 'default',
  ai_models_json TEXT NOT NULL DEFAULT '{}',
  permissions_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  payload_json TEXT NOT NULL,
  media_opfs_path TEXT,
  before_snapshot_json TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_audit_log (
  id TEXT PRIMARY KEY,
  proposal_id TEXT,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workouts_started_at ON workouts(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workout_exercises_workout ON workout_exercises(workout_id, order_index);
CREATE INDEX IF NOT EXISTS idx_workout_sets_we ON workout_sets(workout_exercise_id, set_number);
CREATE INDEX IF NOT EXISTS idx_exercises_pattern ON exercises(movement_pattern, equipment_type);
CREATE INDEX IF NOT EXISTS idx_form_analyses_exercise ON form_analyses(exercise_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_proposals_status ON ai_proposals(status, created_at DESC);
`;
