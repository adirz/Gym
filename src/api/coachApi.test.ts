import { describe, expect, it } from 'vitest';
import { GymDatabase } from '../db/database';
import {
  approveAndApplyProposal,
  buildReadOnlyContextSnapshot,
  ingestCoachResponse,
  rejectProposal,
  revertApprovedProposal,
} from './coachGateway';
import { COACH_API_VERSION, DEFAULT_COACH_PERMISSIONS } from './protocol';

describe('IronPulse Sandboxed Coach API (v1)', () => {
  it('builds a read-only context snapshot respecting granular privacy permissions', async () => {
    const db = await GymDatabase.createInMemory();
    const restricted = buildReadOnlyContextSnapshot(
      db,
      {
        ...DEFAULT_COACH_PERMISSIONS,
        shareWorkoutHistory: false,
        shareMuscleFatigue: false,
        shareReadinessModel: false,
      },
      'gym_main',
    );

    expect(restricted.protocol).toBe(COACH_API_VERSION);
    expect(restricted.cycleSlots).toHaveLength(10);
    expect(restricted.recentWorkouts).toBeUndefined();
    expect(restricted.muscleRecovery).toBeUndefined();
    expect(restricted.readinessInsights).toBeUndefined();
  });

  it('blocks disallowed permissions and invalid slot/exercise IDs without mutating DB', async () => {
    const db = await GymDatabase.createInMemory();
    db.saveCoachConnectionConfig({
      permissions: { ...DEFAULT_COACH_PERMISSIONS, allowTrainingChanges: false },
    });

    const initialExerciseCount = db.listExercises().length;
    const res = ingestCoachResponse(
      db,
      {
        protocol: COACH_API_VERSION,
        coachMessage: 'Testing guardrails',
        proposals: [
          {
            title: 'Unauthorized training change',
            summary: 'Should be blocked by permission scope',
            payload: {
              kind: 'change_training',
              action: 'update_slot_cardio',
              targetSlotId: 'slot_3_a1_z2',
              newAerobicTargetMin: 45,
              rationale: 'Test block',
            },
          },
          {
            title: 'Valid insight',
            summary: 'Allowed scope',
            payload: {
              kind: 'insight',
              category: 'aerobics',
              severity: 'tip',
              headline: 'Add 15m Zone 2 after Push',
              details: 'Helps work capacity without hurting Heavy Legs.',
              metricsReferenced: ['aerobic_10d'],
            },
          },
        ],
      },
      'custom_http_api',
    );

    expect(res.staged).toHaveLength(1);
    expect(res.staged[0].kind).toBe('insight');
    expect(res.rejectedReasons.some((r) => r.includes('permission disabled'))).toBe(true);
    expect(db.listExercises().length).toBe(initialExerciseCount);
  });

  it('refuses a replacement that names no new exercise', async () => {
    const db = await GymDatabase.createInMemory();
    const slot = db.getActiveCycleTemplate().slots[0];
    const payload = { kind: 'change_training', action: 'replace_slot_exercise', targetSlotId: slot.id, slotExerciseId: slot.exercises[0].id };
    const res = ingestCoachResponse(
      db,
      { protocol: COACH_API_VERSION, coachMessage: '', proposals: [{ title: 'Drop it', summary: '', payload }] },
      'claude_subscription',
    );
    expect(res.staged).toEqual([]);
    expect(res.rejectedReasons[0]).toContain('which exercise to use instead');
  });

  it('stages create_training_set [image, name, weight, reps] as pending, applies only on explicit approval, and supports 1-tap undo', async () => {
    const db = await GymDatabase.createInMemory();
    const beforeCount = db.listExercises().length;
    const beforePushCount = db.getActiveCycleTemplate().slots[0].exercises.length;

    const ingested = ingestCoachResponse(
      db,
      {
        protocol: COACH_API_VERSION,
        coachMessage: 'Identified converging chest press from photo.',
        proposals: [
          {
            title: 'Add Converging Chest Press (4×6 @ 70kg)',
            summary: 'Plate-loaded press added to S1 Heavy Push',
            payload: {
              kind: 'create_training_set',
              name: 'Nautilus Nitro Converging Chest Press',
              aliases: ['nitro press'],
              category: 'strength',
              movementPattern: 'horizontal_push',
              equipmentType: 'plate_loaded_machine',
              stabilityTier: 1,
              resistanceProfile: 'bell',
              isUnilateral: false,
              defaultIncrementKg: 2.5,
              conversionFactor: 0.95,
              primaryMuscles: ['chest'],
              secondaryMuscles: ['triceps', 'front_delts'],
              instructions: 'Pin shoulders back and press along arc.',
              initialSets: 4,
              initialWeightKg: 70,
              initialReps: 6,
              initialRestSec: 180,
              targetSlotId: 'slot_1_s1_push',
              imagePath: 'photo_test_machine.jpg',
              rationale: 'Matches your Heavy Push slot cleanly.',
            },
          },
        ],
      },
      'photo_vision',
      'photo_test_machine.jpg',
    );

    // Crucial invariant: DB must NOT have changed before explicit approval!
    expect(ingested.staged).toHaveLength(1);
    expect(ingested.staged[0].status).toBe('pending');
    expect(db.listExercises().length).toBe(beforeCount);
    expect(db.getActiveCycleTemplate().slots[0].exercises.length).toBe(beforePushCount);

    // User approves (and edits weight from 70kg -> 75kg before applying!)
    const editedPayload = {
      ...ingested.staged[0].payload,
      initialWeightKg: 75,
    } as typeof ingested.staged[0]['payload'];

    const applied = approveAndApplyProposal(db, ingested.staged[0].id, 'gym_main', editedPayload);
    expect(applied.ok).toBe(true);
    expect(db.listExercises().length).toBe(beforeCount + 1);
    expect(db.getActiveCycleTemplate().slots[0].exercises.length).toBe(beforePushCount + 1);

    const createdEx = db.listExercises().find((e) => e.name === 'Nautilus Nitro Converging Chest Press')!;
    expect(createdEx.photoPath).toBe('photo_test_machine.jpg');
    expect(db.getExerciseModelStates().get(createdEx.id)!.currentE1rm).toBeGreaterThan(85);
    expect(db.listCoachAuditLog(5).some((a) => a.actor === 'user_approved')).toBe(true);

    // 1-tap Revert removes the created exercise cleanly
    const reverted = revertApprovedProposal(db, ingested.staged[0].id);
    expect(reverted.ok).toBe(true);
    expect(db.listExercises().length).toBe(beforeCount);
    expect(db.getCoachProposalById(ingested.staged[0].id)!.status).toBe('reverted');
  });

  it('stages training changes with diff, supports rejection, and reverts approved cycle updates', async () => {
    const db = await GymDatabase.createInMemory();
    const z2Slot = db.getActiveCycleTemplate().slots.find((s) => s.id === 'slot_3_a1_z2')!;
    const origMin = z2Slot.aerobicTargetMin;

    const ingested = ingestCoachResponse(
      db,
      {
        protocol: COACH_API_VERSION,
        coachMessage: 'Proposing Zone 2 boost',
        proposals: [
          {
            title: 'Increase Zone 2 Base to 50 min',
            summary: 'Builds aerobic recovery capacity',
            payload: {
              kind: 'change_training',
              action: 'update_slot_cardio',
              targetSlotId: 'slot_3_a1_z2',
              newAerobicTargetMin: 50,
              rationale: 'Aerobic minutes lagged last 10 days.',
            },
          },
          {
            title: 'Discardable change',
            summary: 'Test reject flow',
            payload: {
              kind: 'change_training',
              action: 'update_slot_cardio',
              targetSlotId: 'slot_3_a1_z2',
              newAerobicTargetMin: 25,
              rationale: 'Test reject',
            },
          },
        ],
      },
      'gemini_api',
    );

    expect(ingested.staged).toHaveLength(2);
    rejectProposal(db, ingested.staged[1].id);
    expect(db.getCoachProposalById(ingested.staged[1].id)!.status).toBe('rejected');

    approveAndApplyProposal(db, ingested.staged[0].id, 'gym_main');
    expect(
      db.getActiveCycleTemplate().slots.find((s) => s.id === 'slot_3_a1_z2')!.aerobicTargetMin,
    ).toBe(50);

    revertApprovedProposal(db, ingested.staged[0].id);
    expect(
      db.getActiveCycleTemplate().slots.find((s) => s.id === 'slot_3_a1_z2')!.aerobicTargetMin,
    ).toBe(origMin);
  });
});
