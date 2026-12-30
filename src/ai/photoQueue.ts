import { ingestCoachResponse } from '../api/coachGateway';
import { COACH_API_VERSION } from '../api/protocol';
import type { GymDatabase } from '../db/database';
import { cleanMuscleNames, mainMuscleFor } from '../engine/muscleNames';
import { findExisting } from '../engine/sameExercise';
import type { AiQueueItem, Exercise } from '../types/domain';
import { PassingError, type Patience } from './askAi';
import type { AiConnection } from './providers';
import type { IdentifiedMachineResult } from './vision';

/**
 * Photos of machines on their way to the AI. A photo is stored before anything else happens, so
 * whatever goes wrong afterwards, it never has to be taken again.
 */

interface PhotoQueueNeeds {
  db: GymDatabase;
  read: (path: string) => Promise<Uint8Array | null>;
  identify: (photo: Uint8Array, ai: AiConnection, patience: Patience) => Promise<IdentifiedMachineResult>;
  /** Null while no AI is connected. */
  ai: () => AiConnection | null;
  online: () => boolean;
  /** Waited for before another try, so that tries are not wasted while the phone is in a pocket. */
  ready?: () => Promise<unknown>;
  onChange: () => void;
}

export interface PhotoJob {
  id: string;
  photoPath: string;
  state: 'waiting' | 'working' | 'failed' | 'found';
  /** Which try is running, from 1. */
  attempt: number;
  error: string | null;
  /** What the AI recognized. */
  name: string | null;
  /** Name of the exercise the user already has for this machine. */
  existing: string | null;
}

export class PhotoQueue {
  private busy = false;
  private attempts = new Map<string, number>();

  constructor(private needs: PhotoQueueNeeds) {
    // Closed in the middle of a question last time
    for (const item of this.items()) if (item.status === 'processing') needs.db.updateAiTask(item.id, 'pending');
  }

  private items(): AiQueueItem[] {
    return this.needs.db.listAiQueue().filter((q) => q.taskType === 'machine_photo' && q.mediaPath !== null);
  }

  jobs(): PhotoJob[] {
    const undecided = new Set(this.needs.db.listCoachProposals('pending').map((p) => p.id));
    return this.items()
      .filter((q) => q.status !== 'done' || undecided.has(String(q.result?.proposalId)))
      .map((q) => ({
        id: q.id,
        photoPath: q.mediaPath!,
        state: ({ pending: 'waiting', processing: 'working', failed: 'failed', done: 'found' } as const)[q.status],
        attempt: this.attempts.get(q.id) ?? 1,
        error: q.errorMessage,
        name: q.result ? String(q.result.name) : null,
        existing: typeof q.result?.existing === 'string' ? q.result.existing : null,
      }));
  }

  add(photoPath: string, gymId: string): void {
    this.needs.db.enqueueAiTask({ taskType: 'machine_photo', payload: { gymId }, mediaPath: photoPath });
    this.needs.onChange();
    void this.work();
  }

  retry(id: string): void {
    this.needs.db.updateAiTask(id, 'pending');
    this.needs.onChange();
    void this.work();
  }

  /** Takes a photo off the list. The file stays, because an exercise may be using it. */
  remove(id: string): void {
    this.needs.db.deleteAiTask(id);
    this.needs.onChange();
  }

  /** Works through the waiting photos, oldest first and one at a time. */
  async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const ai = this.needs.ai();
        const item = this.items().filter((q) => q.status === 'pending').at(-1);
        if (!item || !ai || !this.needs.online()) return;
        if (!(await this.recognize(item, ai))) return;
      }
    } finally {
      this.busy = false;
    }
  }

  /** Returns false when there is no point in going on with the next photo now. */
  private async recognize({ id, mediaPath }: AiQueueItem, ai: AiConnection): Promise<boolean> {
    const { db, onChange } = this.needs;
    const set = (...state: [AiQueueItem['status'], Record<string, unknown> | null, string | null]) => {
      db.updateAiTask(id, ...state);
      onChange();
    };
    this.attempts.delete(id);
    set('processing', null, null);
    try {
      const photo = await this.needs.read(mediaPath!);
      if (!photo) throw new Error('This photo is no longer on the phone.');
      const machine = await this.needs.identify(photo, ai, {
        ready: this.needs.ready,
        onTry: (n) => {
          this.attempts.set(id, n);
          onChange();
        },
      });
      // Deleted by the user in the meantime
      if (!this.items().some((q) => q.id === id)) return true;
      const existing = findExisting(machine.name, db.listExercises(), machine.matchedExistingExerciseId);
      const proposalId = stageMachine(db, machine, mediaPath!, existing);
      set('done', { name: machine.name, proposalId, existing: existing?.name ?? null }, null);
      return true;
    } catch (err) {
      const offline = err instanceof PassingError && err.reason === 'offline';
      set(offline ? 'pending' : 'failed', null, err instanceof Error ? err.message : String(err));
      return !offline;
    }
  }
}

/** The AI never writes to the database itself: the user checks the machine and approves it. Returns the proposal. */
function stageMachine(db: GymDatabase, machine: IdentifiedMachineResult, photoPath: string, existing: Exercise | null): string {
  const primary = cleanMuscleNames(machine.primaryMuscles);
  const secondary = cleanMuscleNames(machine.secondaryMuscles).filter((m) => !primary.includes(m));
  const slot = db.getActiveCycleTemplate().slots.find((s) => s.targetMuscles.some((m) => primary.includes(m)));
  const sure = Math.round(machine.confidence * 100);
  const factor = machine.conversionFactor || 0.9;
  const { staged, rejectedReasons } = ingestCoachResponse(
    db,
    {
      protocol: COACH_API_VERSION,
      coachMessage: `Identified ${machine.name} (${sure}% confidence).`,
      proposals: [
        {
          title: existing ? machine.name : `New Machine: ${machine.name}`,
          summary: `Proposes adding ${machine.name} with starter set & attaching to ${slot?.label ?? 'Library'}.`,
          payload: {
            kind: 'create_training_set',
            name: machine.name,
            aliases: machine.aliases,
            category: machine.category,
            movementPattern: machine.movementPattern,
            equipmentType: machine.equipmentType,
            stabilityTier: machine.stabilityTier,
            resistanceProfile: machine.resistanceProfile,
            isUnilateral: machine.isUnilateral,
            defaultIncrementKg: machine.defaultIncrementKg || 2.5,
            conversionFactor: factor,
            primaryMuscles: primary.length ? primary : [mainMuscleFor(machine.movementPattern)],
            secondaryMuscles: secondary,
            instructions: machine.instructions,
            initialSets: 3,
            initialWeightKg: Math.max(10, Math.round((db.getUserProfile().bodyweightKg * 0.45 * factor) / 2.5) * 2.5),
            initialReps: 10,
            initialRestSec: 90,
            targetSlotId: slot?.id ?? null,
            imagePath: photoPath,
            confidence: machine.confidence,
            matchedExerciseId: existing?.id,
            distinctName: machine.nameIfDifferent,
            difference: machine.difference,
            rationale: `Recognized from your photo (${sure}% sure). Everything here can be changed before you accept.`,
          },
        },
      ],
    },
    'photo_vision',
    photoPath,
  );
  if (!staged[0]) throw new Error(rejectedReasons[0] ?? 'The answer about this photo was not usable. Try again.');
  return staged[0].id;
}
