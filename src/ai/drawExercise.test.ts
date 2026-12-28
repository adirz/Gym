import type { Question } from 'gym-illustration-maker';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COACH_PERMISSIONS } from '../api/protocol';
import { approveAndApplyProposal, ingestCoachResponse } from '../api/coachGateway';
import { GymDatabase } from '../db/database';
import { drawExercise, drawingAi, drawingRequest } from './drawExercise';

const answer = (illustration: unknown, good = false) => JSON.stringify({ plan: '', good, illustration: good ? '' : JSON.stringify(illustration) });
const render = () => ({ mediaType: 'image/png', base64: 'AAAA' });

async function withNewExercise(extra: object = {}) {
  const db = await GymDatabase.createInMemory();
  db.saveCoachConnectionConfig({ permissions: { ...DEFAULT_COACH_PERMISSIONS, allowCreateTrainingSet: true } });
  const { staged } = ingestCoachResponse(db, {
    protocol: 'ironpulse-coach-v1', coachMessage: 'ok',
    proposals: [{ title: 'New', summary: 's', payload: {
      kind: 'create_training_set', name: 'Arnold Press', movementPattern: 'vertical_push', equipmentType: 'dumbbell', primaryMuscles: ['front_delts'],
      secondaryMuscles: ['triceps'], instructions: 'Turn the palms while pressing.', initialSets: 3, initialWeightKg: 10, initialReps: 10, ...extra,
    } }],
  }, 'manual_json');
  const { createdExerciseId } = approveAndApplyProposal(db, staged[0].id, 'gym_main');
  return { db, exercise: db.getExerciseById(createdExerciseId!)! };
}

describe('drawing an exercise the AI added', () => {
  it('asks with everything known about it and keeps the corrected drawing', async () => {
    const { db, exercise } = await withNewExercise();
    const asked: Question[] = [];
    const rounds: number[] = [];
    const drawing = await drawExercise(exercise, (question) => {
      asked.push(question);
      return Promise.resolve(asked.length === 1 ? answer({ like: 'db_ohp', view: 'front' }) : answer('', true));
    }, { render, onRound: (n) => rounds.push(n) });
    expect(asked[0].text).toMatch(/Arnold Press[^]*Dumbbell[^]*Turn the palms[^]*front_delts[^]*db_ohp/i);
    expect(asked[1].images).toHaveLength(3);
    expect(rounds).toEqual([1, 2]);
    expect(drawing).toMatchObject({ body: 'seated', view: 'front' });
    expect(drawing).not.toHaveProperty('title');
    db.setExerciseIllustration(exercise.id, drawing);
    expect(db.getExerciseById(exercise.id)!.illustration).toEqual(drawing);
  });

  it('gives nothing back when mistakes remain', async () => {
    const { exercise } = await withNewExercise();
    for (const hand of [[200, 0, 0], [90, 0, 0]]) {
      const wrong = answer({ like: 'db_ohp', end: { arm: { hand, elbow: 'down' } } });
      expect(await drawExercise(exercise, () => Promise.resolve(wrong), { render })).toBeNull();
    }
  });

  it('sends the earlier drawing along with a wish', async () => {
    const { exercise } = await withNewExercise({ illustration: { like: 'db_ohp', view: 'back' } });
    expect(exercise.illustration).toMatchObject({ view: 'back' });
    expect(drawingRequest(exercise, ' lower the elbows ')).toMatchObject({ note: 'lower the elbows', previous: exercise.illustration });
    expect(drawingRequest(exercise)).not.toHaveProperty('previous');
  });

  it('ignores a drawing with mistakes in a proposal', async () => {
    const { exercise } = await withNewExercise({ illustration: { body: 'flying' } });
    expect(exercise.illustration).toBeUndefined();
  });

  it('uses whichever AI answers the coach', async () => {
    const { db } = await withNewExercise();
    const config = db.getCoachConnectionConfig();
    const keys = { ...config, geminiApiKey: '', aiKeys: {} };
    expect(drawingAi({ ...keys, mode: 'openai' }, '')).toBeNull();
    expect(drawingAi({ ...keys, mode: 'openai', aiKeys: { openai: 'k' } }, '')).not.toBeNull();
    expect(drawingAi({ ...keys, mode: 'claude_subscription', claudePairingCode: 'ABCDE' }, '')).not.toBeNull();
    expect(drawingAi({ ...keys, mode: 'custom_http', geminiApiKey: 'k' }, '')).not.toBeNull();
  });
});
