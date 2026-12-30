import { askPatiently, checkAi } from '../ai/askAi';
import { compressImageFile } from '../ai/media';
import { AI_PROVIDERS, aiConnection, isAiProvider, type AiProvider } from '../ai/providers';
import type { GymDatabase } from '../db/database';
import { toSystemLoad, usesStrengthModel } from '../engine/load';
import { computeSetE1rm } from '../engine/math';
import { MUSCLE_SET_TARGETS_10D } from '../engine/volumeTargets';
import type { Exercise } from '../types/domain';
import { describeLearnedInsights } from '../engine/readiness';
import { buildTrainingLog } from '../engine/trainingLog';
import {
  COACH_API_VERSION,
  type ChangeTrainingProposalPayload,
  type CoachApiRequest,
  type CoachApiResponse,
  type CoachConnectionConfig,
  type CoachContextSnapshot,
  type CoachPermissions,
  type CoachProposal,
  type CoachProposalPayload,
  type CoachRequestIntent,
  type CreateTrainingSetProposalPayload,
} from './protocol';
import { askClaudeCoach, getClaudeStatus } from './claudeBridge';
import { SYSTEM_PROMPT, buildAnswerSchema, buildUserText, toCoachResponse } from './coachPrompt';
import { validateCoachApiResponse, type ValidationResult } from './validator';

/** Workouts the AI sees set by set; older ones come as one line each. */
const DETAILED_WORKOUTS = 15;

/**
 * Builds a strictly READ-ONLY snapshot of the user's training state,
 * filtered by the user's CoachPermissions.
 */
export function buildReadOnlyContextSnapshot(
  db: GymDatabase,
  permissions: CoachPermissions,
  activeGymId: string,
): CoachContextSnapshot {
  const profile = db.getUserProfile();
  const gyms = db.listGyms();
  const activeGym = gyms.find((g) => g.id === activeGymId);
  const exercises = db.listExercises();
  const exById = new Map(exercises.map((e) => [e.id, e]));
  const { template, slots } = db.getActiveCycleTemplate();
  const gymEquip = db.getGymEquipmentMap(activeGymId);

  const snapshot: CoachContextSnapshot = {
    protocol: COACH_API_VERSION,
    generatedAt: new Date().toISOString(),
    profile: {
      unitSystem: profile.unitSystem,
      bodyweightKg: profile.bodyweightKg,
      planName: template.name,
      cycleLengthDays: template.cycleLengthDays,
      aerobicWeeklyTargetMin: profile.aerobicWeeklyTargetMin,
      activeGymName: activeGym?.name ?? 'Main Gym',
    },
    cycleSlots: slots.map((s) => ({
      id: s.id,
      slotOrder: s.slotOrder,
      label: s.label,
      modality: s.modality,
      targetMuscles: s.targetMuscles,
      defaultRestSec: s.defaultRestSec,
      aerobicTargetMin: s.aerobicTargetMin,
      exercises: s.exercises.map((se) => ({
        slotExerciseId: se.id,
        exerciseId: se.exerciseId,
        exerciseName: exById.get(se.exerciseId)?.name ?? se.exerciseId,
        defaultSets: se.defaultSets,
        unit: exById.get(se.exerciseId)?.trackingMode ?? 'reps',
        repMin: se.repMin,
        repMax: se.repMax,
        isPrimaryLift: se.isPrimaryLift,
      })),
    })),
    availableExerciseCatalog: exercises
      .filter((e) => gymEquip.get(e.id)?.isAvailable ?? true)
      .map((e) => ({
        id: e.id,
        name: e.name,
        category: e.category,
        movementPattern: e.movementPattern,
        equipmentType: e.equipmentType,
      })),
  };

  if (permissions.shareMuscleFatigue) {
    const fatigueStates = db.getMuscleFatigueStates();
    snapshot.muscleRecovery = [...fatigueStates.values()].map((m) => ({
      muscleGroup: m.muscleGroup,
      recoveryPct: Math.round((1 - m.acuteFatigue) * 100),
      effectiveSets10d: m.effectiveSets10d,
      targetSets10d: MUSCLE_SET_TARGETS_10D[m.muscleGroup],
    }));
  }

  if (permissions.shareWorkoutHistory) {
    const workouts = db.listWorkouts(15).filter((w) => w.status === 'completed');
    snapshot.recentWorkouts = workouts.map((w) => ({
      date: w.startedAt.slice(0, 10),
      title: w.title,
      modality: w.modality,
      durationMin: Math.round(w.durationSec / 60),
      sessionRpe: w.sessionRpe,
      performanceResidualPct:
        w.performanceResidual !== null ? Math.round(w.performanceResidual * 100) : null,
    }));

    snapshot.trainingLog = buildTrainingLog(db, activeGymId, { detailed: DETAILED_WORKOUTS });

    const models = db.getExerciseModelStates();
    snapshot.trackedLifts = [...models.values()]
      .filter((m) => m.currentE1rm > 0)
      .sort((a, b) => b.currentE1rm - a.currentE1rm)
      .slice(0, 12)
      .map((m) => ({
        exerciseId: m.exerciseId,
        exerciseName: exById.get(m.exerciseId)?.name ?? m.exerciseId,
        currentE1rmKg: m.currentE1rm,
        includesBodyweight: (exById.get(m.exerciseId)?.bodyweightFactor ?? 0) > 0,
        enduranceSlopeAlpha: m.enduranceSlopeAlpha,
        consecutiveSuccesses: m.consecutiveSuccesses,
        consecutiveFailures: m.consecutiveFailures,
      }));
  }

  if (permissions.shareReadinessModel) {
    snapshot.readinessInsights = describeLearnedInsights(db.getReadinessWeights());
  }

  return snapshot;
}

/**
 * Tests connectivity with an AI provider, the Claude bridge, or a Custom Coach HTTP Endpoint.
 */
export async function testCoachConnection(
  db: GymDatabase,
  config: CoachConnectionConfig,
  activeGymId: string,
): Promise<{ ok: boolean; message: string }> {
  if (config.mode === 'manual_json') {
    return {
      ok: true,
      message: 'Manual JSON Bridge ready — copy read-only context to any AI and paste validated proposals back.',
    };
  }

  if (config.mode === 'custom_http') {
    if (!config.endpointUrl.trim()) {
      return { ok: false, message: 'Enter your Coach API endpoint URL first.' };
    }
    const req: CoachApiRequest = {
      protocol: COACH_API_VERSION,
      intent: 'connect_handshake',
      userMessage: 'Connection handshake test. Respond with protocol ironpulse-coach-v1.',
      context: buildReadOnlyContextSnapshot(db, config.permissions, activeGymId),
    };
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.bearerToken.trim()) {
      headers.Authorization = `Bearer ${config.bearerToken.trim()}`;
    }
    const res = await fetch(config.endpointUrl.trim(), {
      method: 'POST',
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      return { ok: false, message: `Endpoint returned HTTP ${res.status}.` };
    }
    const data = (await res.json()) as Partial<CoachApiResponse>;
    db.appendCoachAudit({
      proposalId: null,
      action: 'connect_handshake',
      actor: 'api_connected',
      summary: `Connected to custom Coach API (${config.endpointUrl.trim()})`,
    });
    return {
      ok: true,
      message: data.coachMessage || `Connected to ${config.endpointUrl.trim()} (${COACH_API_VERSION}).`,
    };
  }

  if (config.mode === 'claude_subscription') {
    const status = await getClaudeStatus(config);
    if (!status.signedIn) {
      return { ok: false, message: 'Claude Code is not signed in on your computer. Run "claude auth login" there, then test again.' };
    }
    const account = status.plan
      ? `your Claude ${status.plan[0].toUpperCase()}${status.plan.slice(1)} plan`
      : 'an account without a Claude plan, so requests are billed as API usage';
    db.appendCoachAudit({
      proposalId: null,
      action: 'connect_handshake',
      actor: 'api_connected',
      summary: 'Connected to Claude through Claude Code',
    });
    return { ok: true, message: `Connected: Claude Code ${status.version}, signed in with ${account}.` };
  }

  const ai = aiConnection(config, config.mode);
  const model = await checkAi(ai);
  db.appendCoachAudit({
    proposalId: null,
    action: 'connect_handshake',
    actor: 'api_connected',
    summary: `Connected to ${AI_PROVIDERS[ai.provider].name} (${model})`,
  });
  return { ok: true, message: `Connected: your key works with ${model}.` };
}

const AI_SOURCES: Record<AiProvider, CoachProposal['source']> = {
  claude_api: 'claude_api',
  openai: 'openai_api',
  xai: 'xai_api',
  gemini: 'gemini_api',
};

/**
 * Calls the configured Coach API (any AI provider or Custom HTTP) with a read-only context snapshot,
 * strictly validates the response, and stages proposals as PENDING (never mutating directly).
 */
export async function requestCoachProposals(params: {
  db: GymDatabase;
  activeGymId: string;
  intent: CoachRequestIntent;
  userMessage: string;
  imageFile?: Blob | null;
  savedImagePath?: string | null;
}): Promise<{
  coachMessage: string;
  staged: CoachProposal[];
  rejectedReasons: string[];
}> {
  const { db, activeGymId, intent, userMessage, imageFile, savedImagePath = null } = params;
  const config = db.getCoachConnectionConfig();
  const context = buildReadOnlyContextSnapshot(db, config.permissions, activeGymId);

  let imageAttachment: CoachApiRequest['imageAttachment'];
  if (imageFile) {
    const compressed = await compressImageFile(imageFile, 1024, 0.82);
    imageAttachment = { mimeType: compressed.mimeType, base64: compressed.base64 };
  }

  const request: CoachApiRequest = {
    protocol: COACH_API_VERSION,
    intent,
    userMessage,
    context,
    imageAttachment,
  };

  let rawResponse: unknown;
  let source: CoachProposal['source'] = 'gemini_api';

  if (config.mode === 'custom_http') {
    if (!config.endpointUrl.trim()) {
      throw new Error('Custom Coach API URL is not configured.');
    }
    source = 'custom_http_api';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.bearerToken.trim()) {
      headers.Authorization = `Bearer ${config.bearerToken.trim()}`;
    }
    const res = await fetch(config.endpointUrl.trim(), {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Custom Coach API error (${res.status}): ${txt.slice(0, 200)}`);
    }
    rawResponse = await res.json();
  } else if (isAiProvider(config.mode)) {
    source = imageAttachment ? 'photo_vision' : AI_SOURCES[config.mode];
    const answer = await askPatiently(aiConnection(config, config.mode), {
      system: SYSTEM_PROMPT,
      text: buildUserText({ request, language: db.getUserProfile().language }),
      images: imageAttachment && [imageAttachment],
      schema: buildAnswerSchema({ request, scopes: config.permissions }),
      timeoutMs: 90_000,
    });
    rawResponse = toCoachResponse(answer);
  } else if (config.mode === 'claude_subscription') {
    source = 'claude_subscription';
    rawResponse = await askClaudeCoach(request, config, db.getUserProfile().language);
  } else {
    throw new Error('Pick an AI under Connect, or paste a JSON proposal manually.');
  }

  return ingestCoachResponse(db, rawResponse, source, savedImagePath);
}

/**
 * Zero-trust ingestion of ANY CoachApiResponse (from Gemini, Custom HTTP, or Manual JSON paste).
 * Always stages validated proposals as PENDING — never writes directly to training tables.
 */
export function ingestCoachResponse(
  db: GymDatabase,
  rawResponse: unknown,
  source: CoachProposal['source'],
  mediaPath: string | null = null,
): {
  coachMessage: string;
  staged: CoachProposal[];
  rejectedReasons: string[];
} {
  const config = db.getCoachConnectionConfig();
  const { slots } = db.getActiveCycleTemplate();
  const knownSlotIds = new Set(slots.map((s) => s.id));
  const knownExerciseIds = new Set(db.listExercises().map((e) => e.id));

  const validation: ValidationResult = validateCoachApiResponse(
    rawResponse,
    config.permissions,
    knownSlotIds,
    knownExerciseIds,
  );

  const staged: CoachProposal[] = [];
  for (const item of validation.accepted) {
    let payload: CoachProposalPayload = item.payload;
    if (payload.kind === 'create_training_set' && mediaPath && !payload.imagePath) {
      payload = { ...payload, imagePath: mediaPath };
    }
    const created = db.createCoachProposal({
      kind: payload.kind,
      title: item.title,
      summary: item.summary,
      source,
      payload,
      mediaPath: payload.kind === 'create_training_set' ? payload.imagePath : mediaPath,
    });
    staged.push(created);
  }

  return {
    coachMessage: validation.coachMessage,
    staged,
    rejectedReasons: validation.rejectedReasons,
  };
}

/**
 * Explicit User Approval Gate: ONLY called when the user clicks "Approve & Apply".
 * Captures a beforeSnapshot for Undo/Revert, applies the validated mutation locally,
 * and writes an entry to ai_audit_log.
 */
export function approveAndApplyProposal(
  db: GymDatabase,
  proposalId: string,
  activeGymId: string,
  editedPayload?: CoachProposalPayload,
): { ok: boolean; message: string; createdExerciseId?: string } {
  const proposal = db.getCoachProposalById(proposalId);
  if (!proposal) return { ok: false, message: 'Proposal not found.' };
  if (proposal.status !== 'pending') {
    return { ok: false, message: `Proposal is already ${proposal.status}.` };
  }

  const payload = editedPayload ?? proposal.payload;
  const now = new Date().toISOString();
  let beforeSnapshot: Record<string, unknown> | null = null;
  let resultMsg = '';

  if (payload.kind === 'insight') {
    beforeSnapshot = { kind: 'insight' };
    resultMsg = `Insight saved: ${payload.headline}`;
  } else if (payload.kind === 'change_training') {
    const applied = applyChangeTrainingPayload(db, payload);
    beforeSnapshot = applied.beforeSnapshot;
    resultMsg = applied.message;
  } else if (payload.kind === 'create_training_set') {
    const applied = applyCreateTrainingSetPayload(db, payload, activeGymId);
    beforeSnapshot = applied.beforeSnapshot;
    resultMsg = applied.message;
  }

  db.updateCoachProposal(proposalId, {
    status: 'approved',
    payload,
    beforeSnapshot,
    decidedAt: now,
  });

  db.appendCoachAudit({
    proposalId,
    action: payload.kind,
    actor: 'user_approved',
    summary: resultMsg,
  });

  const created = beforeSnapshot?.createdExerciseId;
  return { ok: true, message: resultMsg, ...(typeof created === 'string' ? { createdExerciseId: created } : {}) };
}

export function rejectProposal(db: GymDatabase, proposalId: string): void {
  const proposal = db.getCoachProposalById(proposalId);
  if (!proposal || proposal.status !== 'pending') return;
  db.updateCoachProposal(proposalId, {
    status: 'rejected',
    decidedAt: new Date().toISOString(),
  });
  db.appendCoachAudit({
    proposalId,
    action: proposal.kind,
    actor: 'user_rejected',
    summary: `Rejected proposal: ${proposal.title}`,
  });
}

export function revertApprovedProposal(db: GymDatabase, proposalId: string): { ok: boolean; message: string } {
  const proposal = db.getCoachProposalById(proposalId);
  if (!proposal || proposal.status !== 'approved' || !proposal.beforeSnapshot) {
    return { ok: false, message: 'This proposal cannot be reverted.' };
  }

  const snap = proposal.beforeSnapshot;
  if (snap.revertType === 'update_slot_exercise' && typeof snap.slotExerciseId === 'string') {
    db.updateSlotExercisePrescription(snap.slotExerciseId, {
      defaultSets: Number(snap.defaultSets),
      repMin: Number(snap.repMin),
      repMax: Number(snap.repMax),
    });
  } else if (snap.revertType === 'replace_slot_exercise' && typeof snap.slotExerciseId === 'string') {
    db.replaceSlotExercise(snap.slotExerciseId, String(snap.previousExerciseId));
  } else if (snap.revertType === 'update_slot_cardio' && typeof snap.slotId === 'string') {
    db.updateSlotMeta(snap.slotId, {
      aerobicTargetMin: Number(snap.previousAerobicTargetMin),
      defaultRestSec: Number(snap.previousRestSec),
    });
  } else if (snap.revertType === 'create_training_set' && typeof snap.createdExerciseId === 'string') {
    db.deleteExerciseById(snap.createdExerciseId);
  } else if (snap.revertType === 'use_existing_exercise' && typeof snap.exerciseId === 'string') {
    db.setExercisePhoto(snap.exerciseId, typeof snap.previousPhotoPath === 'string' ? snap.previousPhotoPath : null);
    db.setGymEquipmentAvailability(String(snap.gymId), snap.exerciseId, Boolean(snap.wasAvailable));
    if (typeof snap.addedSlotExerciseId === 'string') db.removeExerciseFromSlot(snap.addedSlotExerciseId);
  } else if (snap.revertType === 'adjust_e1rm' && typeof snap.exerciseId === 'string') {
    const prevState = db.getExerciseModelStates().get(snap.exerciseId);
    if (prevState) {
      db.upsertExerciseModelState({
        ...prevState,
        currentE1rm: Number(snap.previousE1rm),
        updatedAt: new Date().toISOString(),
      });
    }
  } else {
    return { ok: false, message: 'No reversible state change recorded for this proposal.' };
  }

  db.updateCoachProposal(proposalId, {
    status: 'reverted',
    decidedAt: new Date().toISOString(),
  });
  db.appendCoachAudit({
    proposalId,
    action: `revert_${proposal.kind}`,
    actor: 'user_reverted',
    summary: `Reverted: ${proposal.title}`,
  });
  return { ok: true, message: `Reverted "${proposal.title}".` };
}

function applyChangeTrainingPayload(
  db: GymDatabase,
  p: ChangeTrainingProposalPayload,
): { beforeSnapshot: Record<string, unknown>; message: string } {
  const { slots } = db.getActiveCycleTemplate();
  const slot = slots.find((s) => s.id === p.targetSlotId);
  if (!slot) throw new Error(`Target cycle slot ${p.targetSlotId} not found.`);

  // Locate target slot exercise either by slotExerciseId or exerciseId
  const slotEx =
    (p.slotExerciseId ? slot.exercises.find((e) => e.id === p.slotExerciseId) : undefined) ??
    (p.exerciseId ? slot.exercises.find((e) => e.exerciseId === p.exerciseId) : undefined);

  if (p.action === 'replace_slot_exercise' && slotEx && p.newExerciseId) {
    const beforeSnapshot = {
      revertType: 'replace_slot_exercise',
      slotExerciseId: slotEx.id,
      previousExerciseId: slotEx.exerciseId,
    };
    db.replaceSlotExercise(slotEx.id, p.newExerciseId);
    const newEx = db.getExerciseById(p.newExerciseId);
    return {
      beforeSnapshot,
      message: `Replaced exercise in ${slot.label} with ${newEx?.name ?? p.newExerciseId}.`,
    };
  }

  if (p.action === 'add_exercise_to_slot' && p.exerciseId) {
    db.addExerciseToSlot(
      slot.id,
      p.exerciseId,
      p.newSets ?? 3,
      p.newRepMin ?? slot.targetRepMin,
      p.newRepMax ?? slot.targetRepMax,
      false,
    );
    const ex = db.getExerciseById(p.exerciseId);
    return {
      beforeSnapshot: { revertType: 'none', slotId: slot.id, exerciseId: p.exerciseId },
      message: `Added ${ex?.name ?? p.exerciseId} to ${slot.label}.`,
    };
  }

  if (p.action === 'update_slot_cardio') {
    const beforeSnapshot = {
      revertType: 'update_slot_cardio',
      slotId: slot.id,
      previousAerobicTargetMin: slot.aerobicTargetMin,
      previousRestSec: slot.defaultRestSec,
    };
    db.updateSlotMeta(slot.id, {
      aerobicTargetMin: p.newAerobicTargetMin ?? slot.aerobicTargetMin,
      defaultRestSec: p.newRestSec ?? slot.defaultRestSec,
    });
    return {
      beforeSnapshot,
      message: `Updated ${slot.label} cardio/rest targets (${p.newAerobicTargetMin ?? slot.aerobicTargetMin} min).`,
    };
  }

  // Default: update_slot_exercise (sets / reps / optional e1RM scaling)
  if (slotEx) {
    const beforeSnapshot = {
      revertType: 'update_slot_exercise',
      slotExerciseId: slotEx.id,
      defaultSets: slotEx.defaultSets,
      repMin: slotEx.repMin,
      repMax: slotEx.repMax,
    };
    db.updateSlotExercisePrescription(slotEx.id, {
      defaultSets: p.newSets,
      repMin: p.newRepMin,
      repMax: p.newRepMax,
    });
    if (p.weightAdjustmentPct && p.weightAdjustmentPct !== 0) {
      const model = db.getExerciseModelStates().get(slotEx.exerciseId);
      if (model && model.currentE1rm > 0) {
        db.upsertExerciseModelState({
          ...model,
          currentE1rm: Number((model.currentE1rm * (1 + p.weightAdjustmentPct / 100)).toFixed(2)),
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return {
      beforeSnapshot,
      message: `Updated prescription in ${slot.label} (${p.newSets ?? slotEx.defaultSets}×${p.newRepMin ?? slotEx.repMin}–${p.newRepMax ?? slotEx.repMax}).`,
    };
  }

  // Fallback if only weight adjustment on exerciseId was requested
  if (p.exerciseId && p.weightAdjustmentPct) {
    const model = db.getExerciseModelStates().get(p.exerciseId);
    if (model && model.currentE1rm > 0) {
      const beforeSnapshot = {
        revertType: 'adjust_e1rm',
        exerciseId: p.exerciseId,
        previousE1rm: model.currentE1rm,
      };
      db.upsertExerciseModelState({
        ...model,
        currentE1rm: Number((model.currentE1rm * (1 + p.weightAdjustmentPct / 100)).toFixed(2)),
        updatedAt: new Date().toISOString(),
      });
      return {
        beforeSnapshot,
        message: `Adjusted target strength baseline by ${p.weightAdjustmentPct}% for ${p.exerciseId}.`,
      };
    }
  }

  throw new Error('Could not locate matching slot exercise to update.');
}

/** The machine in the proposal is one the user already has: it gets the photo, and nothing new is created. */
function applyToExistingExercise(
  db: GymDatabase,
  p: CreateTrainingSetProposalPayload,
  existing: Exercise,
  activeGymId: string,
): { beforeSnapshot: Record<string, unknown>; message: string } {
  const beforeSnapshot = {
    revertType: 'use_existing_exercise',
    exerciseId: existing.id,
    gymId: activeGymId,
    previousPhotoPath: existing.photoPath,
    wasAvailable: db.getGymEquipmentMap(activeGymId).get(existing.id)?.isAvailable ?? true,
  };
  if (p.imagePath) db.setExercisePhoto(existing.id, p.imagePath);
  db.setGymEquipmentAvailability(activeGymId, existing.id, true);
  const slot = db.getActiveCycleTemplate().slots.find((s) => s.id === p.targetSlotId);
  const addedSlotExerciseId = slot
    ? db.addExerciseToSlot(slot.id, existing.id, p.initialSets, Math.max(1, p.initialReps - 1), p.initialReps + 2, false)
    : null;
  return {
    beforeSnapshot: { ...beforeSnapshot, addedSlotExerciseId },
    message: `${p.imagePath ? `Your photo is now on "${existing.name}"` : `"${existing.name}" is ready to use`}${slot ? ` and it was added to ${slot.label}` : ''}.`,
  };
}

function applyCreateTrainingSetPayload(
  db: GymDatabase,
  p: CreateTrainingSetProposalPayload,
  activeGymId: string,
): { beforeSnapshot: Record<string, unknown>; message: string } {
  const existing = p.existingExerciseId ? db.getExerciseById(p.existingExerciseId) : null;
  if (existing) return applyToExistingExercise(db, p, existing, activeGymId);
  const muscles = [
    ...p.primaryMuscles.map((mg) => ({
      muscleGroup: mg,
      role: 'primary' as const,
      activationWeight: 1.0,
    })),
    ...p.secondaryMuscles
      .filter((mg) => !p.primaryMuscles.includes(mg))
      .map((mg) => ({
        muscleGroup: mg,
        role: 'secondary' as const,
        activationWeight: 0.5,
      })),
  ];

  const created = db.addExercise(
    {
      name: p.name,
      aliases: p.aliases,
      category: p.category,
      movementPattern: p.movementPattern,
      equipmentType: p.equipmentType,
      stabilityTier: p.stabilityTier,
      resistanceProfile: p.resistanceProfile,
      isUnilateral: p.isUnilateral,
      defaultIncrementKg: p.defaultIncrementKg,
      conversionFactor: p.conversionFactor,
      instructions: p.instructions,
      source: p.imagePath ? 'photo_ai' : 'custom',
      photoPath: p.imagePath,
      illustration: p.illustration,
      muscles,
    },
    [activeGymId],
  );

  // Seed initial e1RM from the proposed starting weight & reps so adaptive engine honors it
  if (usesStrengthModel(created) && p.initialWeightKg > 0 && p.initialReps > 0) {
    const movedKg = toSystemLoad(created, p.initialWeightKg, db.getUserProfile().bodyweightKg);
    const seededE1rm = computeSetE1rm(movedKg, p.initialReps, 1.5);
    db.upsertExerciseModelState({
      exerciseId: created.id,
      currentE1rm: Number(seededE1rm.toFixed(2)),
      enduranceSlopeAlpha: 1.0,
      consecutiveSuccesses: 0,
      consecutiveFailures: 0,
      lastPerformedAt: null,
      updatedAt: new Date().toISOString(),
    });
  }

  // Optionally attach into the proposed 10-day cycle slot
  let slotNote = '';
  if (p.targetSlotId) {
    db.addExerciseToSlot(
      p.targetSlotId,
      created.id,
      p.initialSets,
      Math.max(1, p.initialReps - 1),
      p.initialReps + 2,
      false,
    );
    const slot = db.getActiveCycleTemplate().slots.find((s) => s.id === p.targetSlotId);
    slotNote = slot ? ` and added to ${slot.label}` : '';
  }

  return {
    beforeSnapshot: {
      revertType: 'create_training_set',
      createdExerciseId: created.id,
      targetSlotId: p.targetSlotId,
    },
    message: `Created "${created.name}" (${p.initialSets}×${p.initialReps} @ ${p.initialWeightKg}kg)${slotNote}.`,
  };
}
