import { SpecError, illustrate, paintSketch, type Illustration, type Options, type Picture, type Request, type Sketcher, type Turn } from 'gym-illustration-maker';
import { askClaudeToDraw } from '../api/claudeBridge';
import type { CoachConnectionConfig } from '../api/protocol';
import { libraryMatch, musclesOf } from '../components/sketch/illustrations';
import { readBinaryFile } from '../db/storage';
import { equipmentLabel } from '../engine/searchExercises';
import type { Exercise } from '../types/domain';
import { askPatiently, type Json } from './askAi';
import { compressImageFile } from './media';
import { activeAi } from './providers';

/** Has the user's AI draw an exercise with Gym-illustration-maker: it writes, looks at the result and corrects itself. */

type Ask = Parameters<typeof illustrate>[1];

/** Whoever answers the coach also draws. Null when no AI is connected yet. */
export function drawingAi(config: CoachConnectionConfig, geminiProxyUrl: string): Ask | null {
  if (config.mode === 'claude_subscription' && config.claudePairingCode.trim()) {
    return async (_question, turn: Turn) => JSON.stringify(await askClaudeToDraw(turn, config));
  }
  const ai = activeAi(config, geminiProxyUrl);
  if (!ai) return null;
  return async ({ system, text, images, schema }) =>
    JSON.stringify(
      await askPatiently(ai, {
        system,
        text,
        images: images.map((i) => ({ mimeType: i.mediaType, base64: i.base64 })),
        schema: schema as unknown as Json,
        hard: true,
      }),
    );
}

/** What the AI is told about the exercise. */
export function drawingRequest(exercise: Exercise, note = '', photo?: Picture): Request {
  const muscles = musclesOf(exercise);
  return {
    name: exercise.name.slice(0, 200),
    details: [
      exercise.aliases.length > 0 && `Also called: ${exercise.aliases.join(', ')}.`,
      `Equipment: ${equipmentLabel(exercise.equipmentType, 'en')}.`,
      `Movement: ${exercise.movementPattern.replace(/_/g, ' ')}${exercise.isUnilateral ? ', one side at a time' : ''}.`,
      photo && 'The photo shows the machine to draw. Library drawings of the same exercise may show another make: follow the photo wherever they differ.',
      exercise.instructions,
    ].filter(Boolean).join(' ').slice(0, 2000),
    ...(muscles.primary.length ? { muscles } : {}),
    near: [libraryMatch(exercise).id],
    ...(note.trim() ? { note: note.trim().slice(0, 1000) } : {}),
    ...(note.trim() && exercise.illustration ? { previous: exercise.illustration } : {}),
    ...(photo ? { photo } : {}),
  };
}

function pictureOf(drawing: Sketcher, t: number): Picture | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintSketch(ctx, drawing.frame(t), drawing.box);
  return { mediaType: 'image/png', base64: canvas.toDataURL('image/png').split(',')[1] };
}

/** The photo of the machine, small enough to send along with every question. */
async function machinePhoto(path: string | null): Promise<Picture | undefined> {
  const bytes = path ? await readBinaryFile(path).catch(() => null) : null;
  if (!bytes) return undefined;
  const { base64, mimeType } = await compressImageFile(new Blob([bytes.slice().buffer]), 768, 0.8);
  return { mediaType: mimeType, base64 };
}

/** Returns the drawing, or null when the AI did not manage one without mistakes. */
export async function drawExercise(
  exercise: Exercise,
  ask: Ask,
  { note, onRound, render = pictureOf }: { note?: string; onRound?: (round: number) => void; render?: Options['render'] } = {},
): Promise<Illustration | null> {
  const request = drawingRequest(exercise, note, await machinePhoto(exercise.photoPath));
  const attempt = await illustrate(request, ask, { render, onRound }).catch((err: unknown) => {
    if (err instanceof SpecError) return null;
    throw err;
  });
  if (!attempt || attempt.problems.length) return null;
  // The name and the muscles belong to the exercise, which can still change
  const { title: _title, muscles: _muscles, ...drawing } = attempt.illustration;
  return drawing;
}
