import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import {
  DEFAULT_COACH_PERMISSIONS,
  type CoachAuditEntry,
  type CoachConnectionConfig,
  type CoachPermissions,
  type CoachProposal,
  type CoachProposalPayload,
  type CoachProviderMode,
  type ProposalStatus,
} from '../api/protocol';
import { CLAUDE_MODEL_CHOICES } from '../api/claudeBridgeContract';
import {
  type AerobicLog,
  type AiQueueItem,
  type BaselineSet,
  type BodyweightEntry,
  type CardioPlan,
  type CycleSlot,
  type CycleSlotExercise,
  type CycleTemplate,
  type DayEdit,
  type Exercise,
  type ExerciseModelState,
  type ExerciseMuscle,
  type FormAnalysis,
  type Gym,
  type GymEquipment,
  type HeartRateLog,
  type MuscleFatigueState,
  type MuscleGroup,
  type ReadinessCheckin,
  type ReadinessModelWeight,
  type SetMuscleWork,
  type Side,
  type StrengthBaseline,
  type UserProfile,
  type Workout,
  type WorkoutExercise,
  type WorkoutSet,
} from '../types/domain';
import type { Illustration } from 'gym-illustration-maker';
import { usableIllustration } from '../components/sketch/illustrations';
import { recomputeMuscleFatigueAndVolume } from '../engine/harmonizer';
import { inferEffort, learnFromWorkout, type PredictionNote } from '../engine/learning';
import { convertRepRange, defaultLoadFields, e1rmOfSets } from '../engine/load';
import { clamp } from '../engine/math';
import { liftingSec, type PacedWorkout } from '../engine/pace';
import { updateReadinessWeightsOnline } from '../engine/readiness';
import { uid } from '../engine/uid';
import { expandTables, packTables, type PackedTables, type Tables } from './backupFormat';
import { RENAMED_DAYS, V1_DEFAULT_SLOT_EXERCISES } from './legacyDefaults';
import { BACKUP_TABLES, INITIAL_SCHEMA_SQL, SCHEMA_VERSION } from './schema';
import { STARTING_POINT } from './startingPoint';
import {
  DEFAULT_CYCLE_SLOTS,
  DEFAULT_READINESS_PRIORS,
  SEED_EXERCISES,
  type DefaultSlotDef,
  type SeedExerciseDef,
} from './seedExercises';
import { DEFAULT_PLAN_ID, PLANS, planDefOf } from './seedPlans';
import { loadAiKeys, loadPersistedSqlite, saveAiKeys, savePersistedSqlite } from './storage';

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Columns with a password or key. They stay on the phone and never go into a backup. */
const SECRET_COLUMNS: Record<string, string[]> = {
  user_profile: ['gemini_api_key_local'],
  coach_connection_config: ['bearer_token', 'claude_pairing_code'],
};

/** The JSON backup format. 1 had every row of every table in full. */
const BACKUP_FORMAT = 3;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const isBrowser = typeof window !== 'undefined';
    sqlJsPromise = initSqlJs(
      isBrowser
        ? { locateFile: () => '/sql-wasm.wasm' }
        : undefined,
    );
  }
  return sqlJsPromise;
}

export { uid };

type SqlRow = Record<string, string | number | Uint8Array | null>;

function queryAll(db: Database, sql: string, params: (string | number | null)[] = []): SqlRow[] {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows: SqlRow[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as SqlRow);
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function queryOne(db: Database, sql: string, params: (string | number | null)[] = []): SqlRow | null {
  const rows = queryAll(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function seedLoadFields(ex: SeedExerciseDef) {
  const defaults = defaultLoadFields(ex.equipmentType, ex.isUnilateral, ex.category);
  return {
    trackingMode: ex.trackingMode ?? 'reps',
    loadMode: ex.loadMode ?? defaults.loadMode,
    baseWeightKg: ex.baseWeightKg ?? defaults.baseWeightKg,
    bodyweightFactor: ex.bodyweightFactor ?? defaults.bodyweightFactor,
  };
}

export class GymDatabase {
  private db: Database;
  private persistEnabled: boolean;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private withBaseline: boolean;
  private transactionOpen = false;

  constructor(db: Database, persistEnabled = true, withBaseline = true) {
    this.db = db;
    this.persistEnabled = persistEnabled;
    this.withBaseline = withBaseline;
  }

  static async openPersistent(): Promise<GymDatabase> {
    const SQL = await getSqlJs();
    const saved = await loadPersistedSqlite();
    const rawDb = saved ? new SQL.Database(saved) : new SQL.Database();
    const instance = new GymDatabase(rawDb, true);
    instance.ensureInitialized();
    return instance;
  }

  /** `sqliteBytes` opens an existing database (runs migrations), `baseline: false` skips the starting point. */
  static async createInMemory(
    options: { baseline?: boolean; sqliteBytes?: Uint8Array } = {},
  ): Promise<GymDatabase> {
    const SQL = await getSqlJs();
    const rawDb = options.sqliteBytes ? new SQL.Database(options.sqliteBytes) : new SQL.Database();
    const instance = new GymDatabase(rawDb, false, options.baseline ?? true);
    instance.ensureInitialized();
    return instance;
  }

  private schedulePersist(): void {
    if (!this.persistEnabled) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      void this.flush();
    }, 150);
  }

  async flush(): Promise<void> {
    if (!this.persistEnabled) return;
    const bytes = this.db.export();
    await savePersistedSqlite(bytes);
  }

  private ensureColumnExists(table: string, column: string, colDef: string): void {
    const cols = queryAll(this.db, `PRAGMA table_info(${table})`);
    if (!cols.some((c) => String(c.name) === column)) {
      this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${colDef}`);
    }
  }

  private ensureInitialized(): void {
    this.db.run(INITIAL_SCHEMA_SQL);
    // Safe forward migrations for existing persisted SQLite databases
    this.ensureColumnExists('user_profile', 'language', `TEXT NOT NULL DEFAULT 'en'`);
    this.ensureColumnExists('user_profile', 'audio_coach_enabled', `INTEGER NOT NULL DEFAULT 1`);
    this.ensureColumnExists('exercise_muscles', 'work_way', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('workout_sets', 'muscles_worked_json', `TEXT NOT NULL DEFAULT '[]'`);
    this.ensureColumnExists('coach_connection_config', 'claude_pairing_code', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('coach_connection_config', 'claude_model', `TEXT NOT NULL DEFAULT 'default'`);
    this.ensureColumnExists('coach_connection_config', 'ai_models_json', `TEXT NOT NULL DEFAULT '{}'`);
    this.ensureColumnExists('user_profile', 'bodyweight_confirmed', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumnExists('user_profile', 'birth_year', 'INTEGER');
    this.ensureColumnExists('user_profile', 'strength_reference', `TEXT NOT NULL DEFAULT 'blend'`);
    this.ensureColumnExists('user_profile', 'text_scale', 'REAL NOT NULL DEFAULT 1');
    this.ensureColumnExists('exercises', 'illustration_json', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('exercises', 'tracking_mode', `TEXT NOT NULL DEFAULT 'reps'`);
    this.ensureColumnExists('exercises', 'load_mode', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('exercises', 'base_weight_kg', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumnExists('exercises', 'bodyweight_factor', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumnExists('gym_equipment', 'custom_base_weight_kg', 'REAL');
    this.ensureColumnExists('gym_equipment', 'base_weight_confirmed', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumnExists('workout_sets', 'base_weight_kg', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumnExists('workout_sets', 'bodyweight_kg', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumnExists('workout_sets', 'notes', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('workout_sets', 'side', 'TEXT');
    this.ensureColumnExists('workouts', 'planned_min', 'INTEGER');
    this.ensureColumnExists('workout_exercises', 'prediction_error', 'REAL');
    this.ensureColumnExists('heart_rate_logs', 'exercise_id', 'TEXT');
    this.ensureColumnExists('heart_rate_logs', 'set_number', 'INTEGER');
    this.ensureColumnExists('heart_rate_logs', 'seconds_after_set', 'INTEGER');
    this.ensureColumnExists('aerobic_logs', 'notes', `TEXT NOT NULL DEFAULT ''`);
    this.ensureColumnExists('aerobic_logs', 'incline_pct', 'REAL');
    this.ensureColumnExists('aerobic_logs', 'speed_kmh', 'REAL');
    this.ensureColumnExists('aerobic_logs', 'machine_level', 'REAL');
    this.ensureColumnExists('aerobic_logs', 'planned_json', `TEXT NOT NULL DEFAULT ''`);

    const versionRow = queryOne(this.db, `SELECT value FROM schema_meta WHERE key = 'schema_version'`);
    const now = new Date().toISOString();
    const exerciseCount = Number(queryOne(this.db, `SELECT COUNT(*) as c FROM exercises`)?.c ?? 0);
    const isEmpty = !versionRow || exerciseCount === 0;

    if (isEmpty) {
      this.seedDefaults(now);
      this.inTransaction(() => this.applyBaseline(now));
    } else {
      this.upgradeFrom(Number(versionRow.value), now);
    }
    if (isEmpty || Number(versionRow.value) < SCHEMA_VERSION) {
      this.db.run(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)`, [
        String(SCHEMA_VERSION),
      ]);
      this.schedulePersist();
    }
    this.ensurePlans(now);
    this.ensureDayOrder();
  }

  /** Days cannot be moved in the app, so their order is always that of the built-in plan. */
  private ensureDayOrder(): void {
    const stored = new Map(queryAll(this.db, `SELECT id, slot_order FROM cycle_slots`).map((r) => [String(r.id), Number(r.slot_order)]));
    const moved = PLANS.flatMap((p) => p.slots).filter((s) => stored.has(s.id) && stored.get(s.id) !== s.slotOrder);
    if (moved.length === 0) return;
    for (const s of moved) this.db.run(`UPDATE cycle_slots SET slot_order = ? WHERE id = ?`, [s.slotOrder, s.id]);
    this.schedulePersist();
  }

  private upgradeFrom(version: number, now: string): void {
    if (version < 2) this.migrateToV2(now);
    if (version < 3) this.migrateToV3();
  }

  /** Everything or nothing. Inside another transaction it simply belongs to that one. */
  private inTransaction(work: () => void): void {
    if (this.transactionOpen) {
      work();
      return;
    }
    this.db.run('BEGIN TRANSACTION');
    this.transactionOpen = true;
    try {
      work();
      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    } finally {
      this.transactionOpen = false;
    }
  }

  /**
   * v2: abs and obliques replace "core", corrected muscle maps, 18 new exercises, load setup
   * (bar or machine vs added weight), a rebalanced default plan and the strength baseline.
   * Logged workouts are kept. Exercises are updated in place, because replacing a row would
   * cascade-delete its plan entries and learned state.
   */
  private migrateToV2(now: string): void {
    this.inTransaction(() => {
      // A bodyweight other than the 78 kg placeholder was typed in by the user
      this.db.run(`UPDATE user_profile SET bodyweight_confirmed = 1 WHERE bodyweight_kg != 78`);

      for (const ex of SEED_EXERCISES) this.upsertSeedExercise(ex, now);

      // Custom exercises: rename the retired muscle and fill in how they are loaded
      this.db.run(
        `UPDATE OR IGNORE exercise_muscles SET muscle_group = 'abs' WHERE muscle_group = 'core'`,
      );
      this.db.run(`DELETE FROM exercise_muscles WHERE muscle_group = 'core'`);
      for (const r of queryAll(
        this.db,
        `SELECT id, category, equipment_type, is_unilateral FROM exercises WHERE load_mode = ''`,
      )) {
        const f = defaultLoadFields(
          r.equipment_type as Exercise['equipmentType'],
          Boolean(r.is_unilateral),
          r.category as Exercise['category'],
        );
        this.db.run(`UPDATE exercises SET load_mode = ?, base_weight_kg = ?, bodyweight_factor = ? WHERE id = ?`, [
          f.loadMode,
          f.baseWeightKg,
          f.bodyweightFactor,
          String(r.id),
        ]);
      }

      // Plan: swap in the rebalanced day only where the old default was never edited
      for (const slot of DEFAULT_CYCLE_SLOTS) {
        const legacy = V1_DEFAULT_SLOT_EXERCISES[slot.id];
        if (!legacy) continue;
        const current = queryAll(
          this.db,
          `SELECT exercise_id, default_sets, rep_min, rep_max FROM cycle_slot_exercises
           WHERE slot_id = ? ORDER BY order_index ASC`,
          [slot.id],
        ).map((r) => [String(r.exercise_id), Number(r.default_sets), Number(r.rep_min), Number(r.rep_max)]);
        if (JSON.stringify(current) === JSON.stringify(legacy)) this.writeSlotExercises(slot);
      }
      for (const r of queryAll(this.db, `SELECT id, target_muscles_json FROM cycle_slots`)) {
        const muscles = safeJson<MuscleGroup[]>(r.target_muscles_json, []);
        if (!muscles.includes('core')) continue;
        const next = [...new Set(muscles.flatMap((m) => (m === 'core' ? (['abs', 'obliques'] as const) : [m])))];
        this.db.run(`UPDATE cycle_slots SET target_muscles_json = ? WHERE id = ?`, [
          JSON.stringify(next),
          String(r.id),
        ]);
      }

      // Strength is worked out again from the workouts in v3
      this.applyBaseline(now);
    });
  }

  /**
   * v3: plan and result are kept apart, reps left are worked out instead of asked for, pulse checks
   * know their moment, cardio has real machine settings, and "Zone 2" is called easy cardio.
   */
  private migrateToV3(): void {
    this.inTransaction(() => {
      this.db.run('DROP TABLE IF EXISTS workout_set_muscles');
      this.db.run('DROP TABLE IF EXISTS muscle_fatigue_state');

      // Lifting a weight used to overwrite the plan of the sets after it
      this.db.run(
        `UPDATE workout_sets SET prescribed_weight_kg =
           (SELECT we.prescribed_weight_kg FROM workout_exercises we WHERE we.id = workout_sets.workout_exercise_id)`,
      );
      this.repairEffort();
      this.repairRests();
      this.placeOldPulseChecks();

      this.db.run(`UPDATE aerobic_logs SET notes = intensity_level WHERE notes = ''`);
      this.db.run(`UPDATE aerobic_logs SET notes = '' WHERE notes = 'Zone 2 Finisher'`);
      for (const r of queryAll(this.db, `SELECT id, notes FROM aerobic_logs WHERE notes != ''`)) {
        const incline = /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(String(r.notes));
        if (!incline || Number(incline[1]) > 40) continue;
        this.db.run(`UPDATE aerobic_logs SET incline_pct = ?, notes = '' WHERE id = ?`, [Number(incline[1]), String(r.id)]);
      }
      for (const [id, { inclinePct, speedKmh }] of Object.entries(STARTING_POINT.cardioSettings)) {
        this.db.run(
          `UPDATE aerobic_logs SET incline_pct = ?, speed_kmh = ? WHERE id = ? AND incline_pct IS NULL AND speed_kmh IS NULL`,
          [inclinePct, speedKmh, id],
        );
      }

      for (const ex of SEED_EXERCISES) {
        if (ex.category !== 'aerobic') continue;
        this.db.run(`UPDATE exercises SET name = ?, aliases_json = ?, instructions = ? WHERE id = ? AND source = 'seed'`, [
          ex.name,
          JSON.stringify(ex.aliases),
          ex.instructions,
          ex.id,
        ]);
      }
      for (const [from, to] of Object.entries(RENAMED_DAYS)) {
        this.db.run(`UPDATE cycle_slots SET label = ? WHERE label = ?`, [to, from]);
        this.db.run(`UPDATE workouts SET title = ? WHERE title = ?`, [to, from]);
      }

      this.db.run(`UPDATE readiness_model_weights SET learned_weight = prior_weight, sample_count = 0, variance = 0.05`);
      this.relearnFromHistory(true);
    });
  }

  /**
   * "Reps you had left: 0" was read as "nothing left to do", so finished sets were saved as
   * all-out efforts. Those are worked out again from how the workout felt.
   */
  private repairEffort(): void {
    const byWorkout = queryAll(this.db, `SELECT id, modality, session_rpe FROM workouts WHERE status = 'completed'`);
    for (const w of byWorkout) {
      const { exercises, sets } = this.getWorkoutDetails(String(w.id));
      const inferred = inferEffort(
        {
          modality: w.modality as Workout['modality'],
          sessionRpe: w.session_rpe != null ? Number(w.session_rpe) : null,
          finishedAt: '',
          exercises,
          sets,
        },
        new Map(this.listExercises().map((e) => [e.id, e])),
        this.getUserProfile().bodyweightKg,
      );
      sets.forEach((s, i) => {
        if (s.rir > 0.5) return;
        this.db.run(`UPDATE workout_sets SET rir = ?, hit_failure = ? WHERE id = ?`, [
          inferred[i].rir,
          inferred[i].hitFailure ? 1 : 0,
          s.id,
        ]);
      });
    }
  }

  /** The time between two sets was saved as rest, lifting included, and every set as 30 seconds. */
  private repairRests(): void {
    const exById = new Map(this.listExercises().map((e) => [e.id, e]));
    for (const w of queryAll(this.db, `SELECT id, started_at FROM workouts`)) {
      const { exercises, sets } = this.getWorkoutDetails(String(w.id));
      const exIdByWe = new Map(exercises.map((we) => [we.id, we.exerciseId]));
      let previous = Date.parse(String(w.started_at));
      for (const s of sets.filter((x) => x.completedAt).sort((a, b) => a.completedAt!.localeCompare(b.completedAt!))) {
        const ex = exById.get(exIdByWe.get(s.workoutExerciseId) ?? '');
        const lifting = ex ? liftingSec(ex, s.actualReps) : 30;
        const at = Date.parse(s.completedAt!);
        const rest = clamp(Math.round((at - previous) / 1000) - lifting, 0, 900);
        previous = at;
        this.db.run(`UPDATE workout_sets SET set_duration_sec = ?, actual_rest_sec = ? WHERE id = ?`, [lifting, rest, s.id]);
      }
    }
  }

  /** Finds the set that came before each saved pulse. */
  private placeOldPulseChecks(): void {
    this.db.run(
      `UPDATE heart_rate_logs SET (exercise_id, set_number, seconds_after_set) = (
         SELECT we.exercise_id, ws.set_number,
                CAST(ROUND((julianday(heart_rate_logs.recorded_at) - julianday(ws.completed_at)) * 86400) AS INTEGER)
         FROM workout_sets ws INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
         WHERE we.workout_id = heart_rate_logs.workout_id AND ws.completed_at <= heart_rate_logs.recorded_at
         ORDER BY ws.completed_at DESC LIMIT 1)
       WHERE workout_id IS NOT NULL AND exercise_id IS NULL`,
    );
    this.db.run(
      `UPDATE heart_rate_logs SET context = 'post_set' WHERE context = 'mid_workout' AND seconds_after_set <= 600`,
    );
  }

  /** Adds built-in plans this database does not have yet. Existing plans keep the user's edits. */
  private ensurePlans(now: string): void {
    const known = new Set(queryAll(this.db, `SELECT id FROM cycle_templates`).map((r) => String(r.id)));
    if (PLANS.every((p) => known.has(p.id))) return;
    this.inTransaction(() => this.insertMissingPlans(now));
    this.schedulePersist();
  }

  private insertMissingPlans(now: string): void {
    const idsOf = (table: string) => new Set(queryAll(this.db, `SELECT id FROM ${table}`).map((r) => String(r.id)));
    const templates = idsOf('cycle_templates');
    const exercises = idsOf('exercises');
    const hasActive = queryOne(this.db, `SELECT id FROM cycle_templates WHERE is_active = 1`) !== null;

    for (const plan of PLANS) {
      if (templates.has(plan.id)) continue;
      const used = new Set(plan.slots.flatMap((s) => s.exercises.map((e) => e.exerciseId)));
      for (const ex of SEED_EXERCISES) {
        if (!used.has(ex.id) || exercises.has(ex.id)) continue;
        this.upsertSeedExercise(ex, now);
        exercises.add(ex.id);
        if (ex.equipmentType === 'dumbbell') this.copyDumbbellStep(ex.id);
      }
      this.db.run(
        `INSERT INTO cycle_templates (id, name, cycle_length_days, is_active, created_at) VALUES (?, ?, ?, ?, ?)`,
        [plan.id, plan.name, plan.slots.length, !hasActive && plan.id === DEFAULT_PLAN_ID ? 1 : 0, now],
      );
      for (const slot of plan.slots) {
        this.db.run(
          `INSERT INTO cycle_slots (
            id, template_id, slot_order, label, modality, target_muscles_json,
            target_rep_min, target_rep_max, target_rpe, default_rest_sec, aerobic_target_min
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            slot.id,
            plan.id,
            slot.slotOrder,
            slot.label,
            slot.modality,
            JSON.stringify(slot.targetMuscles),
            slot.targetRepMin,
            slot.targetRepMax,
            slot.targetRpe,
            slot.defaultRestSec,
            slot.aerobicTargetMin,
          ],
        );
        this.writeSlotExercises(slot);
      }
    }
  }

  /** An added dumbbell exercise uses the same rack as the ones that were already there. */
  private copyDumbbellStep(exerciseId: string): void {
    this.db.run(
      `UPDATE gym_equipment SET custom_increment_kg = (
         SELECT other.custom_increment_kg FROM gym_equipment other
         INNER JOIN exercises e ON e.id = other.exercise_id
         WHERE other.gym_id = gym_equipment.gym_id AND e.equipment_type = 'dumbbell'
           AND other.custom_increment_kg IS NOT NULL
         GROUP BY other.custom_increment_kg ORDER BY COUNT(*) DESC LIMIT 1
       ) WHERE exercise_id = ?`,
      [exerciseId],
    );
  }

  private upsertSeedExercise(ex: SeedExerciseDef, now: string): void {
    const load = seedLoadFields(ex);
    this.db.run(
      `INSERT INTO exercises (
        id, name, aliases_json, category, movement_pattern, equipment_type,
        stability_tier, resistance_profile, is_unilateral, default_increment_kg,
        conversion_factor, instructions, tracking_mode, load_mode, base_weight_kg, bodyweight_factor,
        source, photo_opfs_path, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, aliases_json = excluded.aliases_json,
        movement_pattern = excluded.movement_pattern, conversion_factor = excluded.conversion_factor,
        default_increment_kg = excluded.default_increment_kg, instructions = excluded.instructions,
        tracking_mode = excluded.tracking_mode, load_mode = excluded.load_mode,
        base_weight_kg = excluded.base_weight_kg, bodyweight_factor = excluded.bodyweight_factor`,
      [
        ex.id,
        ex.name,
        JSON.stringify(ex.aliases),
        ex.category,
        ex.movementPattern,
        ex.equipmentType,
        ex.stabilityTier,
        ex.resistanceProfile,
        ex.isUnilateral ? 1 : 0,
        ex.defaultIncrementKg,
        ex.conversionFactor,
        ex.instructions,
        load.trackingMode,
        load.loadMode,
        load.baseWeightKg,
        load.bodyweightFactor,
        now,
      ],
    );

    this.db.run(`DELETE FROM exercise_muscles WHERE exercise_id = ?`, [ex.id]);
    for (const mu of ex.muscles) {
      this.db.run(
        `INSERT INTO exercise_muscles (exercise_id, muscle_group, role, activation_weight, work_way)
         VALUES (?, ?, ?, ?, ?)`,
        [ex.id, mu.muscleGroup, mu.role, mu.activationWeight, mu.workWay ?? ''],
      );
    }

    // Travel gym has dumbbells, cables, bodyweight and cardio; every other gym has it all by default
    const travelAvailable = ['dumbbell', 'cable', 'bodyweight', 'cardio_machine', 'outdoor_cardio'].includes(
      ex.equipmentType,
    );
    for (const g of queryAll(this.db, `SELECT id FROM gyms`)) {
      this.db.run(
        `INSERT OR IGNORE INTO gym_equipment (gym_id, exercise_id, is_available, machine_notes)
         VALUES (?, ?, ?, '')`,
        [String(g.id), ex.id, g.id === 'gym_hotel' && !travelAvailable ? 0 : 1],
      );
    }
  }

  private writeSlotExercises(slot: DefaultSlotDef): void {
    this.db.run(`DELETE FROM cycle_slot_exercises WHERE slot_id = ?`, [slot.id]);
    slot.exercises.forEach((se, idx) => {
      this.db.run(
        `INSERT INTO cycle_slot_exercises (
          id, slot_id, exercise_id, order_index, default_sets, rep_min, rep_max, is_primary_lift
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `${slot.id}_ex_${idx + 1}`,
          slot.id,
          se.exerciseId,
          idx,
          se.defaultSets,
          se.repMin,
          se.repMax,
          se.isPrimaryLift ? 1 : 0,
        ],
      );
    });
    this.db.run(`UPDATE cycle_slots SET target_muscles_json = ? WHERE id = ?`, [
      JSON.stringify(slot.targetMuscles),
      slot.id,
    ]);
  }

  /** Stores what was known before the first workout. Never touches equipment values already set. */
  private applyBaseline(now: string): void {
    if (!this.withBaseline) return;
    const known = new Set(queryAll(this.db, `SELECT id FROM exercises`).map((r) => String(r.id)));
    const save = (exerciseId: string, source: StrengthBaseline['source'], sets: BaselineSet[]) => {
      if (!known.has(exerciseId)) return;
      this.db.run(
        `INSERT OR IGNORE INTO strength_baseline (exercise_id, source, sets_json, recorded_at) VALUES (?, ?, ?, ?)`,
        [exerciseId, source, JSON.stringify(sets), now],
      );
    };
    const { log, estimates, equipment, dumbbellStepKg } = STARTING_POINT;
    for (const [id, sets] of Object.entries(log)) save(id, 'log', sets);
    for (const [id, sets] of Object.entries(estimates)) save(id, 'estimate', sets);

    this.db.run(
      `UPDATE gym_equipment SET custom_increment_kg = ?
       WHERE gym_id = 'gym_main' AND custom_increment_kg IS NULL
         AND exercise_id IN (SELECT id FROM exercises WHERE equipment_type = 'dumbbell')`,
      [dumbbellStepKg],
    );
    for (const [id, eq] of Object.entries(equipment)) {
      this.db.run(
        `UPDATE gym_equipment SET
           base_weight_confirmed = CASE WHEN custom_base_weight_kg IS NULL THEN ? ELSE base_weight_confirmed END,
           custom_base_weight_kg = COALESCE(custom_base_weight_kg, ?),
           custom_increment_kg = COALESCE(custom_increment_kg, ?)
         WHERE gym_id = 'gym_main' AND exercise_id = ?`,
        [eq.baseConfirmed ? 1 : 0, eq.baseWeightKg ?? null, eq.incrementKg ?? null, id],
      );
    }
  }

  /**
   * Goes through all workouts again, oldest first: strength of every lift, prediction errors, and
   * (after a change to how effort is judged) what readiness means for this user.
   */
  private relearnFromHistory(withReadiness = false): void {
    const exById = new Map(this.listExercises().map((e) => [e.id, e]));
    const bodyweightKg = this.getUserProfile().bodyweightKg;
    this.db.run(
      `DELETE FROM exercise_model_state WHERE last_performed_at IS NOT NULL AND exercise_id IN (
         SELECT we.exercise_id FROM workout_exercises we INNER JOIN workouts w ON w.id = we.workout_id
         WHERE w.status = 'completed')`,
    );
    const states = this.getExerciseModelStates();
    const completed = this.listWorkouts(100000)
      .filter((w) => w.status === 'completed')
      .reverse();
    for (const w of completed) {
      const { exercises, sets } = this.getWorkoutDetails(w.id);
      const learned = learnFromWorkout(
        states,
        { modality: w.modality, sessionRpe: w.sessionRpe, finishedAt: w.finishedAt ?? w.startedAt, exercises, sets },
        exById,
        bodyweightKg,
      );
      for (const st of learned.states) states.set(st.exerciseId, st);
      for (const s of learned.sets) {
        this.db.run(`UPDATE workout_sets SET computed_e1rm = ?, bodyweight_kg = ? WHERE id = ?`, [
          s.computedE1rm,
          s.bodyweightKg ?? bodyweightKg,
          s.id,
        ]);
      }
      for (const we of learned.exercises) {
        this.db.run(`UPDATE workout_exercises SET prediction_error = ? WHERE id = ?`, [we.predictionError ?? null, we.id]);
      }
      this.db.run(`UPDATE workouts SET performance_residual = ? WHERE id = ?`, [learned.performanceResidual, w.id]);
      const checkin = withReadiness && w.checkinId ? this.getCheckinById(w.checkinId) : null;
      if (checkin && learned.readinessResidual !== null) {
        this.saveReadinessWeights(
          updateReadinessWeightsOnline(this.getReadinessWeights(), checkin, learned.readinessResidual),
        );
      }
    }
    for (const st of states.values()) if (st.lastPerformedAt) this.upsertExerciseModelState(st);
  }

  private seedDefaults(now: string): void {
    this.db.run('BEGIN TRANSACTION');
    try {
      // Default Gyms
      this.db.run(
        `INSERT OR IGNORE INTO gyms (id, name, is_default, notes, created_at) VALUES (?, ?, ?, ?, ?)`,
        ['gym_main', 'Main Commercial Gym', 1, 'Full free weights, cables, pin & plate machines, cardio floor', now],
      );
      this.db.run(
        `INSERT OR IGNORE INTO gyms (id, name, is_default, notes, created_at) VALUES (?, ?, ?, ?, ?)`,
        ['gym_hotel', 'Minimal / Travel Gym', 0, 'Dumbbells, cables, pull-up bar, cardio', now],
      );

      // Default User Profile
      this.db.run(
        `INSERT OR IGNORE INTO user_profile (
          id, unit_system, bodyweight_kg, cycle_length_days, default_gym_id,
          aerobic_weekly_target_min, keep_form_videos, gemini_api_key_local,
          gemini_model, gemini_proxy_url, updated_at
        ) VALUES ('default', 'kg', 78.0, 10, 'gym_main', 120, 0, '', 'gemini-2.5-flash', '', ?)`,
        [now],
      );

      // Seed Exercises + Muscles + Gym availability
      for (const ex of SEED_EXERCISES) this.upsertSeedExercise(ex, now);

      this.insertMissingPlans(now);

      // Seed Readiness Model Priors
      for (const p of DEFAULT_READINESS_PRIORS) {
        this.db.run(
          `INSERT OR IGNORE INTO readiness_model_weights (
            feature_key, prior_weight, learned_weight, sample_count, variance, updated_at
          ) VALUES (?, ?, ?, 0, 0.05, ?)`,
          [p.featureKey, p.priorWeight, p.priorWeight, now],
        );
      }

      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    }
  }

  // ==================== USER PROFILE ====================
  getUserProfile(): UserProfile {
    const r = queryOne(this.db, `SELECT * FROM user_profile WHERE id = 'default'`);
    if (!r) throw new Error('User profile missing');
    return {
      id: String(r.id),
      unitSystem: (r.unit_system as UserProfile['unitSystem']) || 'kg',
      language: (r.language as UserProfile['language']) || 'en',
      audioCoachEnabled: r.audio_coach_enabled === undefined ? true : Boolean(r.audio_coach_enabled),
      bodyweightKg: Number(r.bodyweight_kg ?? 78),
      bodyweightConfirmed: Boolean(r.bodyweight_confirmed),
      birthYear: r.birth_year != null ? Number(r.birth_year) : null,
      strengthReference: (r.strength_reference as UserProfile['strengthReference']) || 'blend',
      textScale: Number(r.text_scale ?? 1) || 1,
      cycleLengthDays: Number(r.cycle_length_days ?? 10),
      defaultGymId: String(r.default_gym_id ?? 'gym_main'),
      aerobicWeeklyTargetMin: Number(r.aerobic_weekly_target_min ?? 120),
      keepFormVideos: Boolean(r.keep_form_videos),
      geminiApiKey: String(r.gemini_api_key_local ?? ''),
      geminiModel: String(r.gemini_model ?? 'gemini-2.5-flash'),
      geminiProxyUrl: String(r.gemini_proxy_url ?? ''),
      updatedAt: String(r.updated_at),
    };
  }

  updateUserProfile(patch: Partial<UserProfile>): UserProfile {
    const cur = this.getUserProfile();
    const next: UserProfile = {
      ...cur,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (patch.bodyweightKg !== undefined) {
      next.bodyweightConfirmed = patch.bodyweightConfirmed ?? true;
      if (next.bodyweightConfirmed && (!cur.bodyweightConfirmed || patch.bodyweightKg !== cur.bodyweightKg)) {
        this.db.run(`INSERT INTO bodyweight_log (id, weight_kg, recorded_at) VALUES (?, ?, ?)`, [
          uid('bw'),
          next.bodyweightKg,
          next.updatedAt,
        ]);
      }
    }
    this.db.run(
      `UPDATE user_profile SET
        unit_system = ?, language = ?, audio_coach_enabled = ?, bodyweight_kg = ?,
        bodyweight_confirmed = ?, birth_year = ?, strength_reference = ?, text_scale = ?, cycle_length_days = ?,
        default_gym_id = ?, aerobic_weekly_target_min = ?, keep_form_videos = ?, gemini_api_key_local = ?,
        gemini_model = ?, gemini_proxy_url = ?, updated_at = ?
       WHERE id = 'default'`,
      [
        next.unitSystem,
        next.language,
        next.audioCoachEnabled ? 1 : 0,
        next.bodyweightKg,
        next.bodyweightConfirmed ? 1 : 0,
        next.birthYear,
        next.strengthReference,
        next.textScale,
        next.cycleLengthDays,
        next.defaultGymId,
        next.aerobicWeeklyTargetMin,
        next.keepFormVideos ? 1 : 0,
        next.geminiApiKey,
        next.geminiModel,
        next.geminiProxyUrl,
        next.updatedAt,
      ],
    );
    this.schedulePersist();
    return next;
  }

  listBodyweightLog(): BodyweightEntry[] {
    return queryAll(this.db, `SELECT * FROM bodyweight_log ORDER BY recorded_at ASC`).map((r) => ({
      id: String(r.id),
      weightKg: Number(r.weight_kg),
      recordedAt: String(r.recorded_at),
    }));
  }

  // ==================== GYMS & EQUIPMENT ====================
  listGyms(): Gym[] {
    return queryAll(this.db, `SELECT * FROM gyms ORDER BY is_default DESC, name ASC`).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      isDefault: Boolean(r.is_default),
      notes: String(r.notes ?? ''),
      createdAt: String(r.created_at),
    }));
  }

  createGym(name: string, notes = ''): Gym {
    const id = uid('gym');
    const now = new Date().toISOString();
    this.db.run(`INSERT INTO gyms (id, name, is_default, notes, created_at) VALUES (?, ?, 0, ?, ?)`, [
      id,
      name.trim(),
      notes,
      now,
    ]);
    // Default all seed exercises to available, user can toggle off missing machines
    const exIds = queryAll(this.db, `SELECT id FROM exercises`);
    for (const row of exIds) {
      this.db.run(
        `INSERT OR IGNORE INTO gym_equipment (gym_id, exercise_id, is_available, machine_notes) VALUES (?, ?, 1, '')`,
        [id, String(row.id)],
      );
    }
    this.schedulePersist();
    return { id, name: name.trim(), isDefault: false, notes, createdAt: now };
  }

  getGymEquipmentMap(gymId: string): Map<string, GymEquipment> {
    const rows = queryAll(this.db, `SELECT * FROM gym_equipment WHERE gym_id = ?`, [gymId]);
    const map = new Map<string, GymEquipment>();
    for (const r of rows) {
      map.set(String(r.exercise_id), {
        gymId: String(r.gym_id),
        exerciseId: String(r.exercise_id),
        isAvailable: Boolean(r.is_available),
        customIncrementKg: r.custom_increment_kg != null ? Number(r.custom_increment_kg) : null,
        customMinWeightKg: r.custom_min_weight_kg != null ? Number(r.custom_min_weight_kg) : null,
        customBaseWeightKg: r.custom_base_weight_kg != null ? Number(r.custom_base_weight_kg) : null,
        baseWeightConfirmed: Boolean(r.base_weight_confirmed),
        machineNotes: String(r.machine_notes ?? ''),
        photoPath: r.photo_opfs_path ? String(r.photo_opfs_path) : null,
      });
    }
    return map;
  }

  setGymEquipmentAvailability(
    gymId: string,
    exerciseId: string,
    isAvailable: boolean,
    customIncrementKg?: number | null,
    machineNotes?: string,
  ): void {
    this.db.run(
      `INSERT INTO gym_equipment (gym_id, exercise_id, is_available, custom_increment_kg, machine_notes)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(gym_id, exercise_id) DO UPDATE SET
         is_available = excluded.is_available,
         custom_increment_kg = COALESCE(excluded.custom_increment_kg, gym_equipment.custom_increment_kg),
         machine_notes = CASE WHEN excluded.machine_notes != '' THEN excluded.machine_notes ELSE gym_equipment.machine_notes END`,
      [gymId, exerciseId, isAvailable ? 1 : 0, customIncrementKg ?? null, machineNotes ?? ''],
    );
    this.schedulePersist();
  }

  /**
   * Saves what the empty bar or machine weighs at this gym, and the smallest step.
   * When the machine weight was unknown until now, sets logged there held plates only. They are
   * raised by the new base so old and new numbers mean the same thing (returns how many).
   * A base that was wrong is only corrected in the logged sets with `correctSets`: when the gym got
   * another machine, the old sets are right as they are.
   * A base of null leaves the empty weight as it is, known or not, and saves only the step.
   */
  setEquipmentLoadSetup(
    gymId: string,
    exerciseId: string,
    { baseWeightKg, stepKg, correctSets = false }: { baseWeightKg: number | null; stepKg: number; correctSets?: boolean },
  ): number {
    const ex = this.getExerciseById(exerciseId);
    if (!ex) return 0;
    if (baseWeightKg === null) {
      this.db.run(
        `INSERT INTO gym_equipment (gym_id, exercise_id, is_available, custom_increment_kg) VALUES (?, ?, 1, ?)
         ON CONFLICT(gym_id, exercise_id) DO UPDATE SET custom_increment_kg = excluded.custom_increment_kg`,
        [gymId, exerciseId, stepKg],
      );
      this.schedulePersist();
      return 0;
    }
    const prev = this.getGymEquipmentMap(gymId).get(exerciseId);
    const prevBase = prev?.customBaseWeightKg ?? ex.baseWeightKg;
    const wasUnknown = prevBase === 0 && !prev?.baseWeightConfirmed && baseWeightKg > 0;
    const sets = ex.loadMode === 'bar_plates' && (wasUnknown || correctSets) ? this.setsLoggedWithBase(gymId, exerciseId, prevBase) : [];
    const change = baseWeightKg - prevBase;
    this.inTransaction(() => {
      this.db.run(
        `INSERT INTO gym_equipment (gym_id, exercise_id, is_available, custom_base_weight_kg, base_weight_confirmed, custom_increment_kg)
         VALUES (?, ?, 1, ?, 1, ?)
         ON CONFLICT(gym_id, exercise_id) DO UPDATE SET
           custom_base_weight_kg = excluded.custom_base_weight_kg,
           base_weight_confirmed = 1,
           custom_increment_kg = excluded.custom_increment_kg`,
        [gymId, exerciseId, baseWeightKg, stepKg],
      );
      if (sets.length === 0 || change === 0) return;
      for (const { id } of sets) {
        this.db.run(
          `UPDATE workout_sets SET actual_weight_kg = actual_weight_kg + ?,
             prescribed_weight_kg = prescribed_weight_kg + ?, base_weight_kg = ? WHERE id = ?`,
          [change, change, baseWeightKg, id],
        );
      }
      const touched = new Set(sets.map((s) => s.workoutExerciseId));
      for (const r of queryAll(
        this.db,
        `SELECT we.id FROM workout_exercises we INNER JOIN workouts w ON w.id = we.workout_id WHERE we.exercise_id = ? AND w.gym_id = ?`,
        [exerciseId, gymId],
      )) {
        // Without a known base every plan was for plates only, also of exercises that were skipped
        if (!wasUnknown && !touched.has(String(r.id))) continue;
        this.db.run(`UPDATE workout_exercises SET prescribed_weight_kg = prescribed_weight_kg + ? WHERE id = ?`, [change, String(r.id)]);
      }
      this.relearnFromHistory();
    });
    this.schedulePersist();
    return change === 0 ? 0 : sets.length;
  }

  /** Sets of a bar or plate machine that were counted with this empty weight. */
  setsLoggedWithBase(gymId: string, exerciseId: string, baseWeightKg: number): { id: string; workoutExerciseId: string }[] {
    return queryAll(
      this.db,
      `SELECT ws.id, ws.workout_exercise_id FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       INNER JOIN workouts w ON w.id = we.workout_id
       WHERE we.exercise_id = ? AND w.gym_id = ? AND ABS(ws.base_weight_kg - ?) < 0.001 AND ws.actual_weight_kg > 0`,
      [exerciseId, gymId, baseWeightKg],
    ).map((r) => ({ id: String(r.id), workoutExerciseId: String(r.workout_exercise_id) }));
  }

  // ==================== EXERCISES ====================
  listExercises(): Exercise[] {
    const exRows = queryAll(this.db, `SELECT * FROM exercises ORDER BY name ASC`);
    const muscleRows = queryAll(this.db, `SELECT * FROM exercise_muscles`);
    const musclesByEx = new Map<string, ExerciseMuscle[]>();
    for (const mr of muscleRows) {
      const exId = String(mr.exercise_id);
      const list = musclesByEx.get(exId) ?? [];
      list.push({
        muscleGroup: mr.muscle_group as MuscleGroup,
        role: mr.role as ExerciseMuscle['role'],
        activationWeight: Number(mr.activation_weight),
        workWay: String(mr.work_way ?? ''),
      });
      musclesByEx.set(exId, list);
    }

    return exRows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      aliases: safeJson<string[]>(r.aliases_json, []),
      category: r.category as Exercise['category'],
      movementPattern: r.movement_pattern as Exercise['movementPattern'],
      equipmentType: r.equipment_type as Exercise['equipmentType'],
      stabilityTier: Number(r.stability_tier) as 1 | 2 | 3 | 4,
      resistanceProfile: r.resistance_profile as Exercise['resistanceProfile'],
      isUnilateral: Boolean(r.is_unilateral),
      defaultIncrementKg: Number(r.default_increment_kg),
      conversionFactor: Number(r.conversion_factor),
      instructions: String(r.instructions ?? ''),
      trackingMode: r.tracking_mode === 'seconds' ? 'seconds' : 'reps',
      loadMode: r.load_mode as Exercise['loadMode'],
      baseWeightKg: Number(r.base_weight_kg ?? 0),
      bodyweightFactor: Number(r.bodyweight_factor ?? 0),
      source: r.source as Exercise['source'],
      photoPath: r.photo_opfs_path ? String(r.photo_opfs_path) : null,
      illustration: this.readIllustration(String(r.illustration_json ?? '')),
      muscles: musclesByEx.get(String(r.id)) ?? [],
      createdAt: String(r.created_at),
    }));
  }

  getExerciseById(id: string): Exercise | null {
    return this.listExercises().find((e) => e.id === id) ?? null;
  }

  /** Checked once per text: a restored backup can hold anything. */
  private illustrations = new Map<string, Illustration | undefined>();
  private readIllustration(json: string): Illustration | undefined {
    if (!json) return undefined;
    if (!this.illustrations.has(json)) this.illustrations.set(json, usableIllustration(json));
    return this.illustrations.get(json);
  }

  /** Null goes back to the drawing from the library. */
  setExerciseIllustration(id: string, illustration: Illustration | null): void {
    this.db.run(`UPDATE exercises SET illustration_json = ? WHERE id = ?`, [illustration ? JSON.stringify(illustration) : '', id]);
    this.schedulePersist();
  }

  renameExercise(id: string, name: string): void {
    if (!name.trim()) return;
    this.db.run(`UPDATE exercises SET name = ? WHERE id = ?`, [name.trim(), id]);
    this.schedulePersist();
  }

  /** The picture of the machine as it stands in the gym. */
  setExercisePhoto(id: string, photoPath: string | null): void {
    this.db.run(`UPDATE exercises SET photo_opfs_path = ? WHERE id = ?`, [photoPath, id]);
    this.schedulePersist();
  }

  /** Load fields may be left out; they then follow from the equipment type. */
  addExercise(
    draft: Omit<Exercise, 'id' | 'createdAt' | keyof ReturnType<typeof seedLoadFields>> &
      Partial<ReturnType<typeof seedLoadFields>> & { id?: string },
    availableGymIds: string[] = [],
  ): Exercise {
    const defaults = defaultLoadFields(draft.equipmentType, draft.isUnilateral, draft.category);
    const input = {
      ...draft,
      trackingMode: draft.trackingMode ?? ('reps' as const),
      loadMode: draft.loadMode ?? defaults.loadMode,
      baseWeightKg: draft.baseWeightKg ?? defaults.baseWeightKg,
      bodyweightFactor: draft.bodyweightFactor ?? defaults.bodyweightFactor,
    };
    const id = input.id ?? uid('ex_custom');
    const now = new Date().toISOString();
    this.db.run('BEGIN TRANSACTION');
    try {
      this.db.run(
        `INSERT INTO exercises (
          id, name, aliases_json, category, movement_pattern, equipment_type,
          stability_tier, resistance_profile, is_unilateral, default_increment_kg,
          conversion_factor, instructions, tracking_mode, load_mode, base_weight_kg, bodyweight_factor,
          source, photo_opfs_path, illustration_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.name.trim(),
          JSON.stringify(input.aliases),
          input.category,
          input.movementPattern,
          input.equipmentType,
          input.stabilityTier,
          input.resistanceProfile,
          input.isUnilateral ? 1 : 0,
          input.defaultIncrementKg,
          input.conversionFactor,
          input.instructions,
          input.trackingMode,
          input.loadMode,
          input.baseWeightKg,
          input.bodyweightFactor,
          input.source,
          input.photoPath,
          input.illustration ? JSON.stringify(input.illustration) : '',
          now,
        ],
      );

      for (const mu of input.muscles) {
        this.db.run(
          `INSERT OR REPLACE INTO exercise_muscles (exercise_id, muscle_group, role, activation_weight, work_way)
           VALUES (?, ?, ?, ?, ?)`,
          [id, mu.muscleGroup, mu.role, mu.activationWeight, mu.workWay ?? ''],
        );
      }

      const gyms = this.listGyms();
      for (const gym of gyms) {
        const avail = availableGymIds.length === 0 ? true : availableGymIds.includes(gym.id);
        this.db.run(
          `INSERT OR REPLACE INTO gym_equipment (gym_id, exercise_id, is_available, photo_opfs_path, machine_notes)
           VALUES (?, ?, ?, ?, '')`,
          [gym.id, id, avail ? 1 : 0, input.photoPath],
        );
      }

      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    }
    this.schedulePersist();
    return { ...input, id, name: input.name.trim(), createdAt: now };
  }

  // ==================== TRAINING PLANS ====================
  private mapTemplate(r: SqlRow): CycleTemplate {
    return {
      id: String(r.id),
      name: String(r.name),
      cycleLengthDays: Number(r.cycle_length_days),
      isActive: Boolean(r.is_active),
      createdAt: String(r.created_at),
    };
  }

  getActiveCycleTemplate(): { template: CycleTemplate; slots: CycleSlot[] } {
    const row = queryOne(this.db, `SELECT * FROM cycle_templates WHERE is_active = 1 LIMIT 1`);
    if (!row) throw new Error('No active cycle template');
    return this.loadSlots(this.mapTemplate(row));
  }

  /** All plans, built-in ones first and in their own order. */
  listPlans(): { template: CycleTemplate; slots: CycleSlot[] }[] {
    const rank = (id: string) => {
      const i = PLANS.findIndex((p) => p.id === id);
      return i < 0 ? PLANS.length : i;
    };
    return queryAll(this.db, `SELECT * FROM cycle_templates`)
      .map((r) => this.loadSlots(this.mapTemplate(r)))
      .sort((a, b) => rank(a.template.id) - rank(b.template.id));
  }

  /** Switches the plan. Workout history and changes made to the other plans are kept. */
  setActivePlan(templateId: string): void {
    if (!queryOne(this.db, `SELECT id FROM cycle_templates WHERE id = ?`, [templateId])) return;
    this.db.run(`UPDATE cycle_templates SET is_active = CASE WHEN id = ? THEN 1 ELSE 0 END`, [templateId]);
    this.schedulePersist();
  }

  private loadSlots(template: CycleTemplate): { template: CycleTemplate; slots: CycleSlot[] } {
    const slotRows = queryAll(
      this.db,
      `SELECT * FROM cycle_slots WHERE template_id = ? ORDER BY slot_order ASC`,
      [template.id],
    );
    const exRows = queryAll(
      this.db,
      `SELECT cse.* FROM cycle_slot_exercises cse
       INNER JOIN cycle_slots cs ON cs.id = cse.slot_id
       WHERE cs.template_id = ?
       ORDER BY cse.order_index ASC`,
      [template.id],
    );

    const exBySlot = new Map<string, CycleSlotExercise[]>();
    for (const er of exRows) {
      const slotId = String(er.slot_id);
      const list = exBySlot.get(slotId) ?? [];
      list.push({
        id: String(er.id),
        slotId,
        exerciseId: String(er.exercise_id),
        orderIndex: Number(er.order_index),
        defaultSets: Number(er.default_sets),
        repMin: Number(er.rep_min),
        repMax: Number(er.rep_max),
        isPrimaryLift: Boolean(er.is_primary_lift),
      });
      exBySlot.set(slotId, list);
    }

    const slots: CycleSlot[] = slotRows.map((sr) => ({
      id: String(sr.id),
      templateId: String(sr.template_id),
      slotOrder: Number(sr.slot_order),
      label: String(sr.label),
      modality: sr.modality as CycleSlot['modality'],
      targetMuscles: safeJson<MuscleGroup[]>(sr.target_muscles_json, []),
      targetRepMin: Number(sr.target_rep_min),
      targetRepMax: Number(sr.target_rep_max),
      targetRpe: Number(sr.target_rpe),
      defaultRestSec: Number(sr.default_rest_sec),
      aerobicTargetMin: Number(sr.aerobic_target_min),
      exercises: exBySlot.get(String(sr.id)) ?? [],
    }));

    return { template, slots };
  }

  replaceSlotExercise(slotExerciseId: string, newExerciseId: string): void {
    const row = queryOne(this.db, `SELECT * FROM cycle_slot_exercises WHERE id = ?`, [slotExerciseId]);
    if (!row) return;
    const from = this.getExerciseById(String(row.exercise_id));
    const to = this.getExerciseById(newExerciseId);
    const range = { repMin: Number(row.rep_min), repMax: Number(row.rep_max) };
    const next = from && to ? convertRepRange(from, to, range.repMin, range.repMax) : range;
    this.db.run(`UPDATE cycle_slot_exercises SET exercise_id = ?, rep_min = ?, rep_max = ? WHERE id = ?`, [
      newExerciseId,
      next.repMin,
      next.repMax,
      slotExerciseId,
    ]);
    this.schedulePersist();
  }

  /** Puts the recommended exercises back on every day of the plan in use. Workout history is not affected. */
  resetPlanToDefault(): void {
    const { template, slots } = this.getActiveCycleTemplate();
    const existing = new Set(slots.map((s) => s.id));
    this.inTransaction(() => {
      for (const slot of planDefOf(template.id)?.slots ?? []) {
        if (existing.has(slot.id)) this.writeSlotExercises(slot);
      }
      this.db.run('DELETE FROM day_edits');
    });
    this.schedulePersist();
  }

  /** The user's own changes to coming days, by day of the plan. They hold until that day is done. */
  getDayEdits(): Map<string, DayEdit> {
    return new Map(
      queryAll(this.db, `SELECT slot_id, edit_json FROM day_edits`).flatMap((r) => {
        const edit = safeJson<DayEdit | null>(r.edit_json, null);
        return edit && Array.isArray(edit.exercises) && Array.isArray(edit.removed) ? [[String(r.slot_id), edit] as const] : [];
      }),
    );
  }

  /** Null goes back to the plan as the app made it. */
  saveDayEdit(slotId: string, edit: DayEdit | null): void {
    if (edit) {
      this.db.run(`INSERT OR REPLACE INTO day_edits (slot_id, edit_json, updated_at) VALUES (?, ?, ?)`, [
        slotId,
        JSON.stringify(edit),
        new Date().toISOString(),
      ]);
    } else {
      this.db.run(`DELETE FROM day_edits WHERE slot_id = ?`, [slotId]);
    }
    this.schedulePersist();
  }

  updateSlotExercisePrescription(
    slotExerciseId: string,
    patch: { defaultSets?: number; repMin?: number; repMax?: number },
  ): void {
    const row = queryOne(this.db, `SELECT * FROM cycle_slot_exercises WHERE id = ?`, [slotExerciseId]);
    if (!row) return;
    this.db.run(
      `UPDATE cycle_slot_exercises SET default_sets = ?, rep_min = ?, rep_max = ? WHERE id = ?`,
      [
        patch.defaultSets ?? Number(row.default_sets),
        patch.repMin ?? Number(row.rep_min),
        patch.repMax ?? Number(row.rep_max),
        slotExerciseId,
      ],
    );
    this.schedulePersist();
  }

  deleteExerciseById(exerciseId: string): void {
    this.db.run(`DELETE FROM exercises WHERE id = ?`, [exerciseId]);
    this.schedulePersist();
  }

  addExerciseToSlot(
    slotId: string,
    exerciseId: string,
    defaultSets = 3,
    repMin = 8,
    repMax = 12,
    isPrimaryLift = false,
  ): string {
    const id = uid('cse');
    const maxRow = queryOne(
      this.db,
      `SELECT COALESCE(MAX(order_index), -1) as m FROM cycle_slot_exercises WHERE slot_id = ?`,
      [slotId],
    );
    const nextOrder = Number(maxRow?.m ?? -1) + 1;
    this.db.run(
      `INSERT INTO cycle_slot_exercises (id, slot_id, exercise_id, order_index, default_sets, rep_min, rep_max, is_primary_lift)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, slotId, exerciseId, nextOrder, defaultSets, repMin, repMax, isPrimaryLift ? 1 : 0],
    );
    this.schedulePersist();
    return id;
  }

  /** Moves an exercise one place up (-1) or down (1) within its day. */
  moveSlotExercise(slotExerciseId: string, by: 1 | -1): void {
    const row = queryOne(this.db, `SELECT slot_id FROM cycle_slot_exercises WHERE id = ?`, [slotExerciseId]);
    if (!row) return;
    const ids = queryAll(
      this.db,
      `SELECT id FROM cycle_slot_exercises WHERE slot_id = ? ORDER BY order_index ASC`,
      [String(row.slot_id)],
    ).map((r) => String(r.id));
    const from = ids.indexOf(slotExerciseId);
    const to = from + by;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    this.inTransaction(() => {
      ids.forEach((id, i) => this.db.run(`UPDATE cycle_slot_exercises SET order_index = ? WHERE id = ?`, [i, id]));
    });
    this.schedulePersist();
  }

  removeExerciseFromSlot(slotExerciseId: string): void {
    this.db.run(`DELETE FROM cycle_slot_exercises WHERE id = ?`, [slotExerciseId]);
    this.schedulePersist();
  }

  updateSlotMeta(
    slotId: string,
    patch: Partial<Pick<CycleSlot, 'label' | 'targetMuscles' | 'aerobicTargetMin' | 'defaultRestSec'>>,
  ): void {
    const cur = this.listPlans().flatMap((p) => p.slots).find((s) => s.id === slotId);
    if (!cur) return;
    this.db.run(
      `UPDATE cycle_slots SET label = ?, target_muscles_json = ?, aerobic_target_min = ?, default_rest_sec = ? WHERE id = ?`,
      [
        patch.label ?? cur.label,
        JSON.stringify(patch.targetMuscles ?? cur.targetMuscles),
        patch.aerobicTargetMin ?? cur.aerobicTargetMin,
        patch.defaultRestSec ?? cur.defaultRestSec,
        slotId,
      ],
    );
    this.schedulePersist();
  }

  // ==================== READINESS CHECK-INS & MODEL WEIGHTS ====================
  saveReadinessCheckin(checkin: ReadinessCheckin): void {
    this.db.run(
      `INSERT OR REPLACE INTO readiness_checkins (
        id, timestamp, hour_of_day, time_bucket, freshness_1_5, sleep_1_5, soreness_1_5,
        sore_muscles_json, hours_since_last_workout, available_minutes, focus_override,
        computed_multiplier, explanation_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        checkin.id,
        checkin.timestamp,
        checkin.hourOfDay,
        checkin.timeBucket,
        checkin.freshness,
        checkin.sleep,
        checkin.soreness,
        JSON.stringify(checkin.soreMuscles),
        checkin.hoursSinceLastWorkout,
        checkin.availableMinutes,
        checkin.focusOverride,
        checkin.computedMultiplier,
        JSON.stringify(checkin.explanation),
      ],
    );
    this.schedulePersist();
  }

  getLatestReadinessCheckin(): ReadinessCheckin | null {
    const r = queryOne(this.db, `SELECT * FROM readiness_checkins ORDER BY timestamp DESC LIMIT 1`);
    if (!r) return null;
    return this.mapCheckin(r);
  }

  getCheckinById(id: string): ReadinessCheckin | null {
    const r = queryOne(this.db, `SELECT * FROM readiness_checkins WHERE id = ?`, [id]);
    return r ? this.mapCheckin(r) : null;
  }

  private mapCheckin(r: SqlRow): ReadinessCheckin {
    return {
      id: String(r.id),
      timestamp: String(r.timestamp),
      hourOfDay: Number(r.hour_of_day),
      timeBucket: r.time_bucket as ReadinessCheckin['timeBucket'],
      freshness: Number(r.freshness_1_5),
      sleep: Number(r.sleep_1_5),
      soreness: Number(r.soreness_1_5),
      soreMuscles: safeJson<MuscleGroup[]>(r.sore_muscles_json, []),
      hoursSinceLastWorkout: Number(r.hours_since_last_workout),
      availableMinutes: Number(r.available_minutes),
      focusOverride: r.focus_override ? String(r.focus_override) : null,
      computedMultiplier: Number(r.computed_multiplier),
      explanation: safeJson<string[]>(r.explanation_json, []),
    };
  }

  getReadinessWeights(): ReadinessModelWeight[] {
    return queryAll(this.db, `SELECT * FROM readiness_model_weights`).map((r) => ({
      featureKey: String(r.feature_key),
      priorWeight: Number(r.prior_weight),
      learnedWeight: Number(r.learned_weight),
      sampleCount: Number(r.sample_count),
      variance: Number(r.variance),
      updatedAt: String(r.updated_at),
    }));
  }

  saveReadinessWeights(weights: ReadinessModelWeight[]): void {
    this.inTransaction(() => {
      for (const w of weights) {
        this.db.run(
          `INSERT OR REPLACE INTO readiness_model_weights (
            feature_key, prior_weight, learned_weight, sample_count, variance, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [w.featureKey, w.priorWeight, w.learnedWeight, w.sampleCount, w.variance, w.updatedAt],
        );
      }
    });
    this.schedulePersist();
  }

  // ==================== MODEL STATES (EXERCISE & MUSCLE FATIGUE) ====================
  /** Learned states, plus a starting state from the baseline for lifts not yet done in the app. */
  getExerciseModelStates(): Map<string, ExerciseModelState> {
    const rows = queryAll(this.db, `SELECT * FROM exercise_model_state`);
    const map = new Map<string, ExerciseModelState>();
    const bodyweightKg = this.getUserProfile().bodyweightKg;
    const exById = new Map(this.listExercises().map((e) => [e.id, e]));
    for (const b of this.getStrengthBaselines().values()) {
      const ex = exById.get(b.exerciseId);
      const e1rm = ex ? e1rmOfSets(ex, b.sets, bodyweightKg) : 0;
      if (e1rm <= 0) continue;
      map.set(b.exerciseId, {
        exerciseId: b.exerciseId,
        currentE1rm: Number(e1rm.toFixed(2)),
        enduranceSlopeAlpha: 1,
        consecutiveSuccesses: 0,
        consecutiveFailures: 0,
        lastPerformedAt: null,
        updatedAt: b.recordedAt,
        baselineSource: b.source,
      });
    }
    for (const r of rows) {
      map.set(String(r.exercise_id), {
        exerciseId: String(r.exercise_id),
        currentE1rm: Number(r.current_e1rm),
        enduranceSlopeAlpha: Number(r.endurance_slope_alpha),
        consecutiveSuccesses: Number(r.consecutive_successes),
        consecutiveFailures: Number(r.consecutive_failures),
        lastPerformedAt: r.last_performed_at ? String(r.last_performed_at) : null,
        updatedAt: String(r.updated_at),
        // Proposed by an AI or typed in, but never lifted
        ...(r.last_performed_at ? {} : { baselineSource: 'estimate' as const }),
      });
    }
    return map;
  }

  getStrengthBaselines(): Map<string, StrengthBaseline> {
    return new Map(
      queryAll(this.db, `SELECT * FROM strength_baseline`).map((r) => [
        String(r.exercise_id),
        {
          exerciseId: String(r.exercise_id),
          source: r.source === 'estimate' ? 'estimate' : 'log',
          sets: safeJson<BaselineSet[]>(r.sets_json, []),
          recordedAt: String(r.recorded_at),
        },
      ]),
    );
  }

  upsertExerciseModelState(state: ExerciseModelState): void {
    this.db.run(
      `INSERT OR REPLACE INTO exercise_model_state (
        exercise_id, current_e1rm, endurance_slope_alpha,
        consecutive_successes, consecutive_failures, last_performed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        state.exerciseId,
        state.currentE1rm,
        state.enduranceSlopeAlpha,
        state.consecutiveSuccesses,
        state.consecutiveFailures,
        state.lastPerformedAt,
        state.updatedAt,
      ],
    );
    this.schedulePersist();
  }

  /** How tired every muscle is at this moment, and its sets of the last 10 days. */
  getMuscleFatigueStates(nowIso = new Date().toISOString()): Map<MuscleGroup, MuscleFatigueState> {
    const since = new Date(new Date(nowIso).getTime() - 10 * 24 * 3600 * 1000).toISOString();
    const states = recomputeMuscleFatigueAndVolume(this.listExercises(), this.getRecentCompletedSetsSince(since), nowIso);
    return new Map(states.map((m) => [m.muscleGroup, m]));
  }

  // ==================== WORKOUTS, EXERCISES, SETS & AEROBICS ====================
  saveCompletedWorkoutBundle(
    workout: Workout,
    workoutExercises: WorkoutExercise[],
    sets: WorkoutSet[],
    aerobicLogs: AerobicLog[],
  ): void {
    this.db.run('BEGIN TRANSACTION');
    try {
      this.db.run(
        `INSERT OR REPLACE INTO workouts (
          id, gym_id, cycle_slot_id, checkin_id, modality, title, started_at,
          finished_at, duration_sec, status, session_rpe, performance_residual, notes, planned_min
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          workout.id,
          workout.gymId,
          workout.cycleSlotId,
          workout.checkinId,
          workout.modality,
          workout.title,
          workout.startedAt,
          workout.finishedAt,
          workout.durationSec,
          workout.status,
          workout.sessionRpe,
          workout.performanceResidual,
          workout.notes,
          workout.plannedMin ?? null,
        ],
      );

      for (const we of workoutExercises) {
        this.db.run(
          `INSERT OR REPLACE INTO workout_exercises (
            id, workout_id, exercise_id, substituted_from_exercise_id, order_index,
            prescribed_sets, prescribed_rep_min, prescribed_rep_max, prescribed_weight_kg,
            prescribed_rest_sec, adaptation_reason_json, superset_group, prediction_error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            we.id,
            we.workoutId,
            we.exerciseId,
            we.substitutedFromExerciseId,
            we.orderIndex,
            we.prescribedSets,
            we.prescribedRepMin,
            we.prescribedRepMax,
            we.prescribedWeightKg,
            we.prescribedRestSec,
            JSON.stringify(we.adaptationReasons),
            we.supersetGroup,
            we.predictionError ?? null,
          ],
        );
      }

      // Map workoutExerciseId -> exercise's exact muscle breakdown so every set persists it
      const exById = new Map(this.listExercises().map((e) => [e.id, e]));
      const exByWeId = new Map(workoutExercises.map((we) => [we.id, exById.get(we.exerciseId)]));

      for (const s of sets) {
        const weEx = exByWeId.get(s.workoutExerciseId);
        const musclesWorked: SetMuscleWork[] =
          s.musclesWorked && s.musclesWorked.length > 0
            ? s.musclesWorked
            : (weEx?.muscles ?? []).map((mu) => ({
                muscleGroup: mu.muscleGroup,
                role: mu.role,
                activationWeight: mu.activationWeight,
                workWay: mu.workWay ?? (mu.role === 'primary' ? 'primary mover' : 'synergist add-on'),
              }));

        this.db.run(
          `INSERT OR REPLACE INTO workout_sets (
            id, workout_exercise_id, set_number, set_type, prescribed_weight_kg, prescribed_reps,
            actual_weight_kg, actual_reps, rir, hit_failure, form_degraded,
            set_duration_sec, actual_rest_sec, computed_e1rm, base_weight_kg, bodyweight_kg,
            muscles_worked_json, completed_at, notes, side
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            s.id,
            s.workoutExerciseId,
            s.setNumber,
            s.setType,
            s.prescribedWeightKg,
            s.prescribedReps,
            s.actualWeightKg,
            s.actualReps,
            s.rir,
            s.hitFailure ? 1 : 0,
            s.formDegraded ? 1 : 0,
            s.setDurationSec,
            s.actualRestSec,
            s.computedE1rm,
            s.baseWeightKg ?? 0,
            s.bodyweightKg ?? 0,
            JSON.stringify(musclesWorked),
            s.completedAt,
            s.notes ?? '',
            s.side ?? null,
          ],
        );
      }

      for (const al of aerobicLogs) {
        this.db.run(
          `INSERT OR REPLACE INTO aerobic_logs (
            id, workout_id, exercise_id, zone_target, duration_sec, distance_km,
            avg_hr, max_hr, rpe, completed_at, notes, incline_pct, speed_kmh, machine_level, planned_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            al.id,
            al.workoutId,
            al.exerciseId,
            al.zoneTarget,
            al.durationSec,
            al.distanceKm,
            al.avgHr,
            al.maxHr,
            al.rpe,
            al.completedAt,
            al.notes,
            al.inclinePct,
            al.speedKmh,
            al.level,
            al.planned ? JSON.stringify(al.planned) : '',
          ],
        );
      }

      // The changes to this day were for this one time
      this.db.run(`DELETE FROM day_edits WHERE slot_id = ?`, [workout.cycleSlotId ?? '']);

      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    }
    this.schedulePersist();
  }

  listWorkouts(limit = 50): Workout[] {
    return queryAll(this.db, `SELECT * FROM workouts ORDER BY started_at DESC LIMIT ?`, [limit]).map(
      (r) => ({
        id: String(r.id),
        gymId: String(r.gym_id),
        cycleSlotId: r.cycle_slot_id ? String(r.cycle_slot_id) : null,
        checkinId: r.checkin_id ? String(r.checkin_id) : null,
        modality: r.modality as Workout['modality'],
        title: String(r.title),
        startedAt: String(r.started_at),
        finishedAt: r.finished_at ? String(r.finished_at) : null,
        durationSec: Number(r.duration_sec),
        status: r.status as Workout['status'],
        sessionRpe: r.session_rpe != null ? Number(r.session_rpe) : null,
        performanceResidual: r.performance_residual != null ? Number(r.performance_residual) : null,
        notes: String(r.notes ?? ''),
        plannedMin: r.planned_min != null ? Number(r.planned_min) : null,
      }),
    );
  }

  getWorkoutDetails(workoutId: string): {
    exercises: WorkoutExercise[];
    sets: WorkoutSet[];
    aerobicLogs: AerobicLog[];
  } {
    const weRows = queryAll(
      this.db,
      `SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY order_index ASC`,
      [workoutId],
    );
    const exercises: WorkoutExercise[] = weRows.map((r) => ({
      id: String(r.id),
      workoutId: String(r.workout_id),
      exerciseId: String(r.exercise_id),
      substitutedFromExerciseId: r.substituted_from_exercise_id
        ? String(r.substituted_from_exercise_id)
        : null,
      orderIndex: Number(r.order_index),
      prescribedSets: Number(r.prescribed_sets),
      prescribedRepMin: Number(r.prescribed_rep_min),
      prescribedRepMax: Number(r.prescribed_rep_max),
      prescribedWeightKg: Number(r.prescribed_weight_kg),
      prescribedRestSec: Number(r.prescribed_rest_sec),
      adaptationReasons: safeJson<string[]>(r.adaptation_reason_json, []),
      supersetGroup: r.superset_group ? String(r.superset_group) : null,
      predictionError: r.prediction_error != null ? Number(r.prediction_error) : null,
    }));

    const setRows = queryAll(
      this.db,
      `SELECT ws.* FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       WHERE we.workout_id = ?
       ORDER BY we.order_index ASC, ws.set_number ASC, ws.side ASC`,
      [workoutId],
    );
    const sets = setRows.map((r) => this.mapSet(r));

    const aerobicLogs = queryAll(this.db, `SELECT * FROM aerobic_logs WHERE workout_id = ?`, [workoutId]).map((r) =>
      this.mapAerobic(r),
    );

    return { exercises, sets, aerobicLogs };
  }

  private mapAerobic(r: SqlRow): AerobicLog {
    const number = (v: SqlRow[string]) => (v != null ? Number(v) : null);
    return {
      id: String(r.id),
      workoutId: String(r.workout_id),
      exerciseId: String(r.exercise_id),
      zoneTarget: r.zone_target as AerobicLog['zoneTarget'],
      durationSec: Number(r.duration_sec),
      distanceKm: number(r.distance_km),
      avgHr: number(r.avg_hr),
      maxHr: number(r.max_hr),
      rpe: Number(r.rpe),
      completedAt: String(r.completed_at),
      notes: String(r.notes ?? ''),
      inclinePct: number(r.incline_pct),
      speedKmh: number(r.speed_kmh),
      level: number(r.machine_level),
      planned: safeJson<CardioPlan | null>(r.planned_json, null),
    };
  }

  private mapSet(r: SqlRow): WorkoutSet {
    return {
      id: String(r.id),
      workoutExerciseId: String(r.workout_exercise_id),
      setNumber: Number(r.set_number),
      setType: r.set_type as WorkoutSet['setType'],
      prescribedWeightKg: Number(r.prescribed_weight_kg),
      prescribedReps: Number(r.prescribed_reps),
      actualWeightKg: Number(r.actual_weight_kg),
      actualReps: Number(r.actual_reps),
      rir: Number(r.rir),
      hitFailure: Boolean(r.hit_failure),
      formDegraded: Boolean(r.form_degraded),
      setDurationSec: Number(r.set_duration_sec),
      actualRestSec: Number(r.actual_rest_sec),
      computedE1rm: Number(r.computed_e1rm),
      baseWeightKg: Number(r.base_weight_kg ?? 0),
      bodyweightKg: Number(r.bodyweight_kg ?? 0),
      musclesWorked: safeJson<SetMuscleWork[]>(r.muscles_worked_json, []),
      completedAt: r.completed_at ? String(r.completed_at) : null,
      notes: String(r.notes ?? ''),
      side: r.side === 'left' || r.side === 'right' ? r.side : null,
    };
  }

  /** Every completed set with its exercise, oldest first. The score is derived from this. */
  listCompletedSets(): (WorkoutSet & { workoutId: string; exerciseId: string; startedAt: string })[] {
    return queryAll(
      this.db,
      `SELECT ws.*, we.exercise_id, w.id as workout_id, w.started_at
       FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       INNER JOIN workouts w ON w.id = we.workout_id
       WHERE w.status = 'completed'
       ORDER BY w.started_at ASC, we.order_index ASC, ws.set_number ASC, ws.side ASC`,
    ).map((r) => ({
      ...this.mapSet(r),
      workoutId: String(r.workout_id),
      exerciseId: String(r.exercise_id),
      startedAt: String(r.started_at),
    }));
  }

  /** Planned strength sets per workout, to tell a finished plan from a shortened one. */
  getPlannedSetsByWorkout(): Map<string, number> {
    return new Map(
      queryAll(
        this.db,
        `SELECT we.workout_id, SUM(we.prescribed_sets) as n FROM workout_exercises we
         INNER JOIN exercises e ON e.id = we.exercise_id
         WHERE e.category = 'strength' GROUP BY we.workout_id`,
      ).map((r) => [String(r.workout_id), Number(r.n)]),
    );
  }

  /** Sets from the most recent session of each exercise, for planning the next one. */
  getLatestSetsByExercise(): Map<string, WorkoutSet[]> {
    const latest = new Map<string, { workoutExerciseId: string; sets: WorkoutSet[] }>();
    for (const s of this.listCompletedSets()) {
      const cur = latest.get(s.exerciseId);
      if (cur && cur.workoutExerciseId === s.workoutExerciseId) cur.sets.push(s);
      else latest.set(s.exerciseId, { workoutExerciseId: s.workoutExerciseId, sets: [s] });
    }
    return new Map([...latest].map(([id, v]) => [id, v.sets]));
  }

  listRecentAerobicLogs(sinceIso: string): AerobicLog[] {
    return queryAll(
      this.db,
      `SELECT * FROM aerobic_logs WHERE completed_at >= ? ORDER BY completed_at DESC`,
      [sinceIso],
    ).map((r) => this.mapAerobic(r));
  }

  /** The latest prediction error of every lift trained in the last three weeks. */
  getPredictionNotes(nowIso = new Date().toISOString()): PredictionNote[] {
    const since = new Date(new Date(nowIso).getTime() - 21 * 24 * 3600 * 1000).toISOString();
    const latest = new Map<string, PredictionNote>();
    for (const r of queryAll(
      this.db,
      `SELECT we.exercise_id, we.prediction_error, COALESCE(w.finished_at, w.started_at) as at
       FROM workout_exercises we INNER JOIN workouts w ON w.id = we.workout_id
       WHERE w.status = 'completed' AND we.prediction_error IS NOT NULL AND w.started_at >= ?
       ORDER BY w.started_at ASC`,
      [since],
    )) {
      latest.set(String(r.exercise_id), {
        exerciseId: String(r.exercise_id),
        error: Number(r.prediction_error),
        at: String(r.at),
      });
    }
    return [...latest.values()];
  }

  /** The last workouts with the times of their sets, to learn the user's pace. */
  listPacedWorkouts(limit = 8): PacedWorkout[] {
    return this.listWorkouts(limit * 2)
      .filter((w) => w.status === 'completed')
      .map((w) => ({ startedAt: w.startedAt, ...this.getWorkoutDetails(w.id) }))
      .filter((w) => w.sets.length > 0)
      .slice(0, limit);
  }

  getLastExerciseHistory(
    exerciseId: string,
    limit = 6,
  ): {
    workoutId: string;
    startedAt: string;
    sets: WorkoutSet[];
  }[] {
    const weRows = queryAll(
      this.db,
      `SELECT we.id as we_id, w.id as workout_id, w.started_at
       FROM workout_exercises we
       INNER JOIN workouts w ON w.id = we.workout_id
       WHERE we.exercise_id = ? AND w.status = 'completed'
       ORDER BY w.started_at DESC
       LIMIT ?`,
      [exerciseId, limit],
    );
    return weRows.map((row) => {
      const sets = queryAll(
        this.db,
        `SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_number ASC, side ASC`,
        [String(row.we_id)],
      ).map((r) => this.mapSet(r));
      return {
        workoutId: String(row.workout_id),
        startedAt: String(row.started_at),
        sets,
      };
    });
  }

  getRecentCompletedSetsSince(sinceIso: string): {
    exerciseId: string;
    completedAt: string;
    rir: number;
    hitFailure: boolean;
    setType: string;
    musclesWorked: SetMuscleWork[];
    side: Side | null;
  }[] {
    return queryAll(
      this.db,
      `SELECT we.exercise_id, COALESCE(ws.completed_at, w.started_at) as completed_at,
              ws.rir, ws.hit_failure, ws.set_type, ws.muscles_worked_json, ws.side
       FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       INNER JOIN workouts w ON w.id = we.workout_id
       WHERE w.status = 'completed' AND w.started_at >= ?`,
      [sinceIso],
    ).map((r) => ({
      exerciseId: String(r.exercise_id),
      completedAt: String(r.completed_at),
      rir: Number(r.rir),
      hitFailure: Boolean(r.hit_failure),
      setType: String(r.set_type),
      musclesWorked: safeJson<SetMuscleWork[]>(r.muscles_worked_json, []),
      side: r.side as Side | null,
    }));
  }

  // ==================== HEART RATE LOGS ====================
  saveHeartRateLog(log: Omit<HeartRateLog, 'id' | 'recordedAt'> & { id?: string; recordedAt?: string }): HeartRateLog {
    const id = log.id ?? uid('hr');
    const recordedAt = log.recordedAt ?? new Date().toISOString();
    this.db.run(
      `INSERT INTO heart_rate_logs (
         id, workout_id, bpm, confidence, method, context, recorded_at, exercise_id, set_number, seconds_after_set
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, log.workoutId, Math.round(log.bpm), log.confidence, log.method, log.context, recordedAt,
        log.exerciseId ?? null, log.setNumber ?? null, log.secondsAfterSet ?? null,
      ],
    );
    this.schedulePersist();
    return {
      id,
      workoutId: log.workoutId,
      bpm: Math.round(log.bpm),
      confidence: log.confidence,
      method: log.method,
      context: log.context,
      recordedAt,
      exerciseId: log.exerciseId ?? null,
      setNumber: log.setNumber ?? null,
      secondsAfterSet: log.secondsAfterSet ?? null,
    };
  }

  listHeartRateLogs(limit = 30): HeartRateLog[] {
    return queryAll(
      this.db,
      `SELECT * FROM heart_rate_logs ORDER BY recorded_at DESC LIMIT ?`,
      [limit],
    ).map((r) => ({
      id: String(r.id),
      workoutId: r.workout_id ? String(r.workout_id) : null,
      bpm: Number(r.bpm),
      confidence: Number(r.confidence),
      method: r.method as HeartRateLog['method'],
      context: r.context as HeartRateLog['context'],
      recordedAt: String(r.recorded_at),
      exerciseId: r.exercise_id ? String(r.exercise_id) : null,
      setNumber: r.set_number != null ? Number(r.set_number) : null,
      secondsAfterSet: r.seconds_after_set != null ? Number(r.seconds_after_set) : null,
    }));
  }

  // ==================== FORM ANALYSES ====================
  saveFormAnalysis(analysis: FormAnalysis): void {
    this.db.run(
      `INSERT OR REPLACE INTO form_analyses (
        id, workout_set_id, exercise_id, video_opfs_path, provider, overall_score,
        safety_flag, summary, strengths_json, corrections_json, rep_breakdown_json,
        kinematic_metrics_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        analysis.id,
        analysis.workoutSetId,
        analysis.exerciseId,
        analysis.videoPath,
        analysis.provider,
        analysis.overallScore,
        analysis.safetyFlag,
        analysis.summary,
        JSON.stringify(analysis.strengths),
        JSON.stringify(analysis.corrections),
        JSON.stringify(analysis.repBreakdown),
        analysis.kinematicMetrics ? JSON.stringify(analysis.kinematicMetrics) : null,
        analysis.createdAt,
      ],
    );
    this.schedulePersist();
  }

  listFormAnalyses(limit = 30): FormAnalysis[] {
    return queryAll(this.db, `SELECT * FROM form_analyses ORDER BY created_at DESC LIMIT ?`, [limit]).map(
      (r) => ({
        id: String(r.id),
        workoutSetId: r.workout_set_id ? String(r.workout_set_id) : null,
        exerciseId: String(r.exercise_id),
        videoPath: r.video_opfs_path ? String(r.video_opfs_path) : null,
        provider: r.provider as FormAnalysis['provider'],
        overallScore: Number(r.overall_score),
        safetyFlag: r.safety_flag as FormAnalysis['safetyFlag'],
        summary: String(r.summary ?? ''),
        strengths: safeJson<string[]>(r.strengths_json, []),
        corrections: safeJson<FormAnalysis['corrections']>(r.corrections_json, []),
        repBreakdown: safeJson<string[]>(r.rep_breakdown_json, []),
        kinematicMetrics: safeJson<FormAnalysis['kinematicMetrics']>(r.kinematic_metrics_json, null),
        createdAt: String(r.created_at),
      }),
    );
  }

  // ==================== OFFLINE AI QUEUE ====================
  enqueueAiTask(item: Omit<AiQueueItem, 'id' | 'createdAt' | 'status' | 'result' | 'errorMessage'>): AiQueueItem {
    const id = uid('aiq');
    const createdAt = new Date().toISOString();
    this.db.run(
      `INSERT INTO ai_queue (id, task_type, payload_json, media_opfs_path, status, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
      [id, item.taskType, JSON.stringify(item.payload), item.mediaPath, createdAt],
    );
    this.schedulePersist();
    return {
      id,
      taskType: item.taskType,
      payload: item.payload,
      mediaPath: item.mediaPath,
      status: 'pending',
      result: null,
      errorMessage: null,
      createdAt,
    };
  }

  listAiQueue(): AiQueueItem[] {
    return queryAll(this.db, `SELECT * FROM ai_queue ORDER BY created_at DESC LIMIT 50`).map((r) => ({
      id: String(r.id),
      taskType: r.task_type as AiQueueItem['taskType'],
      payload: safeJson<Record<string, unknown>>(r.payload_json, {}),
      mediaPath: r.media_opfs_path ? String(r.media_opfs_path) : null,
      status: r.status as AiQueueItem['status'],
      result: safeJson<Record<string, unknown> | null>(r.result_json, null),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: String(r.created_at),
    }));
  }

  updateAiTask(
    id: string,
    status: AiQueueItem['status'],
    result: Record<string, unknown> | null = null,
    errorMessage: string | null = null,
  ): void {
    this.db.run(
      `UPDATE ai_queue SET status = ?, result_json = ?, error_message = ? WHERE id = ?`,
      [status, result ? JSON.stringify(result) : null, errorMessage, id],
    );
    this.schedulePersist();
  }

  deleteAiTask(id: string): void {
    this.db.run(`DELETE FROM ai_queue WHERE id = ?`, [id]);
    this.schedulePersist();
  }

  // ==================== COACH API CONFIG, PROPOSALS & AUDIT ====================
  getCoachConnectionConfig(): CoachConnectionConfig {
    const profile = this.getUserProfile();
    const row = queryOne(this.db, `SELECT * FROM coach_connection_config WHERE id = 'default'`);
    const perms = row
      ? { ...DEFAULT_COACH_PERMISSIONS, ...safeJson<Partial<CoachPermissions>>(row.permissions_json, {}) }
      : { ...DEFAULT_COACH_PERMISSIONS };
    return {
      mode: (row?.mode as CoachProviderMode) || 'gemini',
      endpointUrl: String(row?.endpoint_url ?? ''),
      bearerToken: String(row?.bearer_token ?? ''),
      geminiApiKey: profile.geminiApiKey,
      geminiModel: profile.geminiModel,
      claudePairingCode: String(row?.claude_pairing_code ?? ''),
      claudeModel: CLAUDE_MODEL_CHOICES.find((m) => m === row?.claude_model) ?? 'default',
      aiKeys: loadAiKeys(),
      aiModels: safeJson<CoachConnectionConfig['aiModels']>(row?.ai_models_json, {}),
      permissions: perms,
    };
  }

  saveCoachConnectionConfig(patch: Partial<CoachConnectionConfig>): CoachConnectionConfig {
    const cur = this.getCoachConnectionConfig();
    const next: CoachConnectionConfig = {
      ...cur,
      ...patch,
      permissions: patch.permissions ? { ...cur.permissions, ...patch.permissions } : cur.permissions,
    };
    const now = new Date().toISOString();
    this.db.run(
      `INSERT OR REPLACE INTO coach_connection_config (
        id, mode, endpoint_url, bearer_token, claude_pairing_code, claude_model, ai_models_json, permissions_json, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        next.mode,
        next.endpointUrl,
        next.bearerToken,
        next.claudePairingCode,
        next.claudeModel,
        JSON.stringify(next.aiModels),
        JSON.stringify(next.permissions),
        now,
      ],
    );
    if (patch.aiKeys) saveAiKeys(patch.aiKeys);
    if (patch.geminiApiKey !== undefined || patch.geminiModel !== undefined) {
      this.updateUserProfile({
        geminiApiKey: next.geminiApiKey,
        geminiModel: next.geminiModel,
      });
    } else {
      this.schedulePersist();
    }
    return next;
  }

  createCoachProposal(
    input: Omit<CoachProposal, 'id' | 'createdAt' | 'decidedAt' | 'status' | 'beforeSnapshot'>,
  ): CoachProposal {
    const id = uid('prop');
    const createdAt = new Date().toISOString();
    this.db.run(
      `INSERT INTO ai_proposals (
        id, kind, title, summary, source, status, payload_json, media_opfs_path,
        before_snapshot_json, created_at, decided_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?, NULL)`,
      [
        id,
        input.kind,
        input.title,
        input.summary,
        input.source,
        JSON.stringify(input.payload),
        input.mediaPath,
        createdAt,
      ],
    );
    this.schedulePersist();
    return {
      ...input,
      id,
      status: 'pending',
      beforeSnapshot: null,
      createdAt,
      decidedAt: null,
    };
  }

  listCoachProposals(status?: ProposalStatus): CoachProposal[] {
    const rows = status
      ? queryAll(this.db, `SELECT * FROM ai_proposals WHERE status = ? ORDER BY created_at DESC LIMIT 60`, [status])
      : queryAll(this.db, `SELECT * FROM ai_proposals ORDER BY created_at DESC LIMIT 60`);
    return rows.map((r) => this.mapProposal(r));
  }

  getCoachProposalById(id: string): CoachProposal | null {
    const r = queryOne(this.db, `SELECT * FROM ai_proposals WHERE id = ?`, [id]);
    return r ? this.mapProposal(r) : null;
  }

  updateCoachProposal(
    id: string,
    patch: {
      status?: ProposalStatus;
      payload?: CoachProposalPayload;
      beforeSnapshot?: Record<string, unknown> | null;
      decidedAt?: string | null;
    },
  ): void {
    const cur = this.getCoachProposalById(id);
    if (!cur) return;
    this.db.run(
      `UPDATE ai_proposals SET status = ?, payload_json = ?, before_snapshot_json = ?, decided_at = ? WHERE id = ?`,
      [
        patch.status ?? cur.status,
        JSON.stringify(patch.payload ?? cur.payload),
        patch.beforeSnapshot !== undefined
          ? patch.beforeSnapshot
            ? JSON.stringify(patch.beforeSnapshot)
            : null
          : cur.beforeSnapshot
            ? JSON.stringify(cur.beforeSnapshot)
            : null,
        patch.decidedAt !== undefined ? patch.decidedAt : cur.decidedAt,
        id,
      ],
    );
    this.schedulePersist();
  }

  private mapProposal(r: SqlRow): CoachProposal {
    return {
      id: String(r.id),
      kind: r.kind as CoachProposal['kind'],
      title: String(r.title),
      summary: String(r.summary),
      source: r.source as CoachProposal['source'],
      status: r.status as ProposalStatus,
      payload: safeJson<CoachProposalPayload>(r.payload_json, {
        kind: 'insight',
        category: 'harmony',
        severity: 'info',
        headline: String(r.title),
        details: String(r.summary),
        metricsReferenced: [],
      }),
      mediaPath: r.media_opfs_path ? String(r.media_opfs_path) : null,
      beforeSnapshot: safeJson<Record<string, unknown> | null>(r.before_snapshot_json, null),
      createdAt: String(r.created_at),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
    };
  }

  appendCoachAudit(entry: Omit<CoachAuditEntry, 'id' | 'createdAt'>): CoachAuditEntry {
    const id = uid('aud');
    const createdAt = new Date().toISOString();
    this.db.run(
      `INSERT INTO ai_audit_log (id, proposal_id, action, actor, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, entry.proposalId, entry.action, entry.actor, entry.summary, createdAt],
    );
    this.schedulePersist();
    return { ...entry, id, createdAt };
  }

  listCoachAuditLog(limit = 30): CoachAuditEntry[] {
    return queryAll(this.db, `SELECT * FROM ai_audit_log ORDER BY created_at DESC LIMIT ?`, [limit]).map(
      (r) => ({
        id: String(r.id),
        proposalId: r.proposal_id ? String(r.proposal_id) : null,
        action: String(r.action),
        actor: r.actor as CoachAuditEntry['actor'],
        summary: String(r.summary),
        createdAt: String(r.created_at),
      }),
    );
  }

  // ==================== BACKUPS ====================
  /** Every row of every table, without keys and passwords. */
  exportTables(): Tables {
    const data: Tables = {};
    for (const t of BACKUP_TABLES) {
      const secret = SECRET_COLUMNS[t] ?? [];
      data[t] = (queryAll(this.db, `SELECT * FROM ${t}`) as Tables[string]).map((row) =>
        secret.length === 0 ? row : { ...row, ...Object.fromEntries(secret.map((c) => [c, ''])) },
      );
    }
    return data;
  }

  /**
   * What every new installation contains. The starting point belongs to the user: another build of
   * the app does not have it, so a backup has to. Only format 2 left it out.
   */
  private builtInTables(withStartingPoint = false): Tables {
    const Sql = this.db.constructor as SqlJsStatic['Database'];
    const fresh = new GymDatabase(new Sql(), false, withStartingPoint);
    fresh.ensureInitialized();
    const tables = fresh.exportTables();
    fresh.db.close();
    return tables;
  }

  exportJsonBackup(): string {
    // The plan in use is stored in full, so that a later version of the app cannot change it
    const { template, slots } = this.getActiveCycleTemplate();
    const inUse = new Set([template.id, ...slots.map((s) => s.id)]);
    const keep = (table: string, row: Tables[string][number]) =>
      table.startsWith('cycle_') && inUse.has(String(table === 'cycle_slot_exercises' ? row.slot_id : row.id));
    return JSON.stringify({
      app: 'IronPulse',
      format: BACKUP_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      ...packTables(this.exportTables(), this.builtInTables(), keep),
    });
  }

  /** The whole database as a file, without keys and passwords. */
  exportSqliteBytes(): Uint8Array {
    const Sql = this.db.constructor as SqlJsStatic['Database'];
    const copy = new Sql(this.db.export());
    for (const [table, cols] of Object.entries(SECRET_COLUMNS)) {
      copy.run(`UPDATE ${table} SET ${cols.map((c) => `${c} = ''`).join(', ')}`);
    }
    // Without this the old values can still be read in the unused parts of the file
    copy.run('VACUUM');
    const bytes = copy.export();
    copy.close();
    return bytes;
  }

  async importSqliteBytes(bytes: Uint8Array): Promise<void> {
    const SQL = await getSqlJs();
    const newDb = new SQL.Database(bytes);
    const secrets = this.readSecrets();
    this.db.close();
    this.db = newDb;
    this.ensureInitialized();
    this.keepSecrets(secrets);
    await this.flush();
  }

  private readSecrets(): Record<string, SqlRow | null> {
    return Object.fromEntries(
      Object.entries(SECRET_COLUMNS).map(([t, cols]) => [t, queryOne(this.db, `SELECT ${cols.join(', ')} FROM ${t} LIMIT 1`)]),
    );
  }

  /** Restoring a backup without keys leaves the ones on this phone in place. */
  private keepSecrets(secrets: Record<string, SqlRow | null>): void {
    for (const [table, row] of Object.entries(secrets)) {
      for (const [col, value] of Object.entries(row ?? {})) {
        if (value) this.db.run(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ''`, [String(value)]);
      }
    }
  }

  importJsonBackup(jsonText: string): void {
    const parsed = JSON.parse(jsonText) as { format?: number; schemaVersion?: number; tables?: unknown };
    if (!parsed.tables) throw new Error('Invalid backup JSON format');
    if ((parsed.schemaVersion ?? 1) > SCHEMA_VERSION || (parsed.format ?? 1) > BACKUP_FORMAT) {
      throw new Error('This backup was made with a newer version of IronPulse. Update the app first.');
    }
    const tables =
      (parsed.format ?? 1) >= 2
        ? expandTables(parsed as unknown as PackedTables, BACKUP_TABLES, this.builtInTables(parsed.format === 2 && this.withBaseline))
        : (parsed.tables as Tables);
    const secrets = this.readSecrets();

    this.db.run('PRAGMA foreign_keys = OFF');
    this.db.run('BEGIN TRANSACTION');
    try {
      for (const t of [...BACKUP_TABLES].reverse()) {
        // A backup without AI settings leaves the ones on this phone alone
        if (tables[t] && (tables[t].length > 0 || t !== 'coach_connection_config')) this.db.run(`DELETE FROM ${t}`);
      }
      for (const t of BACKUP_TABLES) {
        const rows = tables[t];
        if (!rows || rows.length === 0) continue;
        const known = new Set(queryAll(this.db, `PRAGMA table_info(${t})`).map((c) => String(c.name)));
        const cols = Object.keys(rows[0]).filter((c) => known.has(c));
        const placeholders = cols.map(() => '?').join(', ');
        const stmt = this.db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${placeholders})`);
        try {
          for (const row of rows) stmt.run(cols.map((c) => row[c] ?? null));
        } finally {
          stmt.free();
        }
      }
      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    } finally {
      this.db.run('PRAGMA foreign_keys = ON');
    }
    const now = new Date().toISOString();
    this.keepSecrets(secrets);
    this.upgradeFrom(parsed.schemaVersion ?? 1, now);
    this.ensurePlans(now);
    this.ensureDayOrder();
    this.schedulePersist();
  }
}
