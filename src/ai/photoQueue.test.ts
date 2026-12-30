import { beforeEach, describe, expect, it } from 'vitest';
import { approveAndApplyProposal, revertApprovedProposal } from '../api/coachGateway';
import type { CreateTrainingSetProposalPayload } from '../api/protocol';
import { libraryMatch } from '../components/sketch/illustrations';
import { GymDatabase } from '../db/database';
import { PassingError } from './askAi';
import { drawingRequest } from './drawExercise';
import { PhotoQueue } from './photoQueue';
import type { AiConnection } from './providers';
import type { IdentifiedMachineResult } from './vision';

const MACHINE: IdentifiedMachineResult = {
  name: 'Pec Deck', aliases: [], category: 'strength', movementPattern: 'horizontal_push', equipmentType: 'pin_loaded_machine',
  stabilityTier: 1, resistanceProfile: 'bell', isUnilateral: false, defaultIncrementKg: 5, conversionFactor: 0.6,
  primaryMuscles: ['mid_chest'], secondaryMuscles: ['front_delts'], instructions: 'Sit upright.', confidence: 0.9,
};
const AI: AiConnection = { provider: 'gemini', apiKey: 'k', model: 'm' };

let db: GymDatabase;
let online: boolean;
let ai: AiConnection | null;
/** What the AI does with the next photos, in turn. */
let answers: (IdentifiedMachineResult | Error)[];
let asked: string[];

const open = () =>
  new PhotoQueue({
    db,
    read: async (path) => (path === 'lost.jpg' ? null : new TextEncoder().encode(path)),
    identify: async (photo, _ai, patience) => {
      asked.push(new TextDecoder().decode(photo));
      patience.onTry?.(1);
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ai: () => ai,
    online: () => online,
    onChange: () => {},
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  db = await GymDatabase.createInMemory();
  online = true;
  ai = AI;
  answers = [];
  asked = [];
});

describe('photos of machines', () => {
  it('become a proposal to approve, with the photo', async () => {
    answers = [MACHINE];
    const queue = open();
    queue.add('a.jpg', 'gym_main');
    expect(queue.jobs()).toMatchObject([{ photoPath: 'a.jpg', state: 'working' }]);
    await settle();
    expect(queue.jobs()).toMatchObject([{ state: 'found', name: 'Pec Deck' }]);
    const [proposal] = db.listCoachProposals('pending');
    expect(proposal.payload).toMatchObject({ kind: 'create_training_set', name: 'Pec Deck', imagePath: 'a.jpg' });
  });

  it('can be tried again after a failure, without a new photo', async () => {
    answers = [new Error('Gemini took too long to answer.'), MACHINE];
    const queue = open();
    queue.add('a.jpg', 'gym_main');
    await settle();
    expect(queue.jobs()).toMatchObject([{ state: 'failed', error: 'Gemini took too long to answer.' }]);
    queue.retry(queue.jobs()[0].id);
    await settle();
    expect(queue.jobs()[0].state).toBe('found');
    expect(asked).toEqual(['a.jpg', 'a.jpg']);
  });

  it('wait for a connection and for an AI, then go on in the order they were taken', async () => {
    online = false;
    const queue = open();
    queue.add('a.jpg', 'gym_main');
    await settle();
    queue.add('b.jpg', 'gym_main');
    online = true;
    ai = null;
    await queue.work();
    expect(asked).toEqual([]);
    expect(queue.jobs().map((j) => j.state)).toEqual(['waiting', 'waiting']);
    ai = AI;
    answers = [new Error('no'), MACHINE];
    await queue.work();
    expect(asked).toEqual(['a.jpg', 'b.jpg']);
  });

  it('stay in line when the connection drops', async () => {
    answers = [new PassingError('No connection to Gemini.', 'offline'), MACHINE];
    const queue = open();
    queue.add('a.jpg', 'gym_main');
    await settle();
    expect(queue.jobs()).toMatchObject([{ state: 'waiting', error: 'No connection to Gemini.' }]);
    await queue.work();
    expect(queue.jobs()[0].state).toBe('found');
  });

  it('go on after the app was closed in the middle', async () => {
    const { id } = db.enqueueAiTask({ taskType: 'machine_photo', payload: {}, mediaPath: 'a.jpg' });
    db.updateAiTask(id, 'processing');
    answers = [MACHINE];
    await open().work();
    expect(asked).toEqual(['a.jpg']);
  });

  it('say so when the file is gone or the user does not allow new exercises, and can be deleted', async () => {
    db.saveCoachConnectionConfig({ permissions: { ...db.getCoachConnectionConfig().permissions, allowCreateTrainingSet: false } });
    answers = [MACHINE];
    const queue = open();
    queue.add('lost.jpg', 'gym_main');
    await settle();
    queue.add('a.jpg', 'gym_main');
    await settle();
    const jobs = queue.jobs();
    expect(jobs.map((j) => j.state)).toEqual(['failed', 'failed']);
    expect(jobs.every((j) => j.error)).toBe(true);
    jobs.forEach((j) => queue.remove(j.id));
    expect(queue.jobs()).toEqual([]);
  });
});

describe('a photo of a machine that is already there', () => {
  const NAME = '45-Degree Plate-Loaded Leg Press';
  const LEG_PRESS: IdentifiedMachineResult = {
    ...MACHINE, name: NAME, movementPattern: 'knee_dominant', equipmentType: 'plate_loaded_machine', primaryMuscles: ['quads'], secondaryMuscles: ['glutes'],
  };
  async function recognized(answer: IdentifiedMachineResult) {
    answers = [answer];
    const queue = open();
    queue.add('new.jpg', 'gym_main');
    await settle();
    const [proposal] = db.listCoachProposals('pending');
    return { job: queue.jobs()[0], proposal, payload: proposal.payload as CreateTrainingSetProposalPayload };
  }

  it('says so, by the name or by what the AI recognized', async () => {
    expect((await recognized(MACHINE)).job.existing).toBeNull();
    db = await GymDatabase.createInMemory();
    const byName = await recognized(LEG_PRESS);
    expect(byName.job).toMatchObject({ state: 'found', existing: NAME });
    expect(byName.payload.matchedExerciseId).toBe('ex_leg_press');
    db = await GymDatabase.createInMemory();
    const byAi = await recognized({
      ...LEG_PRESS, name: 'Sled', matchedExistingExerciseId: 'ex_leg_press', nameIfDifferent: 'Hammer Strength Leg Press', difference: 'The seat moves.',
    });
    expect(byAi.job.existing).toBe(NAME);
    expect(byAi.payload).toMatchObject({ matchedExerciseId: 'ex_leg_press', distinctName: 'Hammer Strength Leg Press', difference: 'The seat moves.' });
  });

  it('puts the photo on the one that is there when it is the same machine, and can be undone', async () => {
    const { proposal, payload } = await recognized(LEG_PRESS);
    db.setGymEquipmentAvailability('gym_main', 'ex_leg_press', false);
    const count = db.listExercises().length;
    const slot = db.getActiveCycleTemplate().slots[0];
    const result = approveAndApplyProposal(db, proposal.id, 'gym_main', { ...payload, existingExerciseId: 'ex_leg_press', targetSlotId: slot.id });
    expect(result).not.toHaveProperty('createdExerciseId');
    expect(db.listExercises()).toHaveLength(count);
    expect(db.getExerciseById('ex_leg_press')!.photoPath).toBe('new.jpg');
    expect(db.getGymEquipmentMap('gym_main').get('ex_leg_press')!.isAvailable).toBe(true);
    expect(db.getActiveCycleTemplate().slots[0].exercises.at(-1)!.exerciseId).toBe('ex_leg_press');
    expect(revertApprovedProposal(db, proposal.id).ok).toBe(true);
    expect(db.getExerciseById('ex_leg_press')!.photoPath).toBeNull();
    expect(db.getGymEquipmentMap('gym_main').get('ex_leg_press')!.isAvailable).toBe(false);
    expect(db.getActiveCycleTemplate().slots[0].exercises).toEqual(slot.exercises);
  });

  it('adds a different machine with a drawing of its own, even under the same name', async () => {
    const { proposal, payload } = await recognized(LEG_PRESS);
    const { createdExerciseId } = approveAndApplyProposal(db, proposal.id, 'gym_main', payload);
    const added = db.getExerciseById(createdExerciseId!)!;
    // Shown until the AI has drawn it, and named as only similar
    expect(libraryMatch(added)).toEqual({ id: 'leg_press', same: false });
    expect(drawingRequest(added, '', { mediaType: 'image/jpeg', base64: 'AAAA' }).details).toMatch(/follow the photo/);
    expect(db.getExerciseById('ex_leg_press')!.photoPath).toBeNull();
  });

  it('never lets the AI decide that it is the same machine', async () => {
    const { payload } = await recognized({ ...LEG_PRESS, existingExerciseId: 'ex_leg_press' } as IdentifiedMachineResult);
    expect(payload.existingExerciseId).toBeUndefined();
  });
});
