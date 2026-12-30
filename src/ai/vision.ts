import { VALID_CATEGORIES, VALID_EQUIPMENT, VALID_MUSCLES, VALID_PATTERNS, VALID_PROFILES } from '../api/validator';
import {
  ALL_MUSCLE_GROUPS,
  type EquipmentType,
  type Exercise,
  type ExerciseCategory,
  type FormCorrection,
  type KinematicMetrics,
  type MovementPattern,
  type MuscleGroup,
  type ResistanceProfile,
  type SafetyFlag,
} from '../types/domain';
import { askAi, askPatiently, type AiQuestion, type Json, type Patience } from './askAi';
import { blobToBase64, extractVideoFrames } from './media';
import type { AiConnection } from './providers';

/** Machine photos and form videos, answered by whichever AI the user chose. */

export interface IdentifiedMachineResult {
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
  primaryMuscles: MuscleGroup[];
  secondaryMuscles: MuscleGroup[];
  instructions: string;
  /** The exercise in the catalog that is done on this machine. */
  matchedExistingExerciseId?: string;
  /** With a match: a name for this machine in case it is not the one the user has. */
  nameIfDifferent?: string;
  difference?: string;
  confidence: number;
}

export interface FormReviewResult {
  overallScore: number;
  safetyFlag: SafetyFlag;
  summary: string;
  strengths: string[];
  corrections: FormCorrection[];
  repBreakdown: string[];
}

const text = { type: 'string' };
const number = { type: 'number' };
const oneOf = (values: Iterable<string>) => ({ type: 'string', enum: [...values] });
const listOf = (items: Json) => ({ type: 'array', items });
const object = (properties: Json, optional: string[] = []): Json => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});

const muscles = listOf(oneOf(VALID_MUSCLES));

const MACHINE_SCHEMA = object(
  {
    name: text,
    aliases: listOf(text),
    category: oneOf(VALID_CATEGORIES),
    movementPattern: oneOf(VALID_PATTERNS),
    equipmentType: oneOf(VALID_EQUIPMENT),
    stabilityTier: { type: 'integer', enum: [1, 2, 3, 4], description: '1 = fully guided machine, 4 = least stable' },
    resistanceProfile: oneOf(VALID_PROFILES),
    isUnilateral: { type: 'boolean' },
    defaultIncrementKg: number,
    conversionFactor: { type: 'number', description: 'Load relative to the free-weight version, usually 0.5 to 1.5' },
    primaryMuscles: muscles,
    secondaryMuscles: muscles,
    instructions: text,
    matchedExistingExerciseId: { type: 'string', description: 'ID from the catalog; leave out when nothing there matches' },
    nameIfDifferent: { type: 'string', description: 'Only with a match: a name that tells this machine apart from the matched one' },
    difference: { type: 'string', description: 'Only with a match: one short sentence on what this machine has or does differently' },
    confidence: { type: 'number', description: '0 to 1' },
  },
  ['matchedExistingExerciseId', 'nameIfDifferent', 'difference'],
);

const REVIEW_SCHEMA = object({
  overallScore: { type: 'number', description: '1 to 10' },
  safetyFlag: oneOf(['green', 'caution', 'stop_adjust']),
  summary: text,
  strengths: listOf(text),
  corrections: listOf(
    object({ timestampSec: number, issue: text, cue: text, severity: oneOf(['minor', 'moderate', 'high']) }),
  ),
  repBreakdown: listOf(text),
});

/** Identifies a gym machine from a photo and describes it as an exercise, ready to confirm and save. */
export async function identifyMachineFromPhoto(
  photo: { mimeType: string; base64: string },
  existingExercises: Exercise[],
  ai: AiConnection,
  patience?: Patience,
): Promise<IdentifiedMachineResult> {
  const catalog = existingExercises.map((e) => `${e.id}: ${e.name} [${e.movementPattern}, ${e.equipmentType}]`).join('\n');
  const question: AiQuestion = {
    system: 'You are a strength and conditioning equipment expert who describes gym equipment for a workout tracker.',
    text: `Identify the gym machine or exercise equipment in this photo and describe how to log it.
If the exercise done on it is already in the catalog below, give that ID as matchedExistingExerciseId, also when this
machine is another make or model. The user then decides whether it is the machine they have or a different one. For that, give:
- nameIfDifferent: a short name that sets this machine apart by what the photo shows, such as the maker, the direction of
  the movement, the seat or how the weight is loaded. Never the name of an exercise in the catalog.
- difference: what is different about this machine compared with the usual one for that exercise. Leave it out if nothing is.
Muscle names may only be: ${ALL_MUSCLE_GROUPS.join(', ')} (cardio machines: cardio_system).

Catalog:
${catalog}`,
    images: [photo],
    schema: MACHINE_SCHEMA,
    // An answer takes seconds. After a minute another try is quicker than more waiting.
    timeoutMs: 60_000,
  };
  return (await askPatiently(ai, question, patience)) as IdentifiedMachineResult;
}

/**
 * Reviews lifting technique in a video clip. Gemini watches the whole clip; the other
 * services take no video, so they get still frames spread over it.
 */
export async function analyzeFormVideo(
  video: Blob,
  context: { exerciseName: string; weightKg?: number; reps?: number; kinematics?: KinematicMetrics | null },
  ai: AiConnection,
): Promise<FormReviewResult> {
  const k = context.kinematics;
  const pose = k
    ? `Pose metrics measured on the phone: ~${k.repCountEst} reps, tempo ${k.avgEccentricSec}s down / ${k.avgConcentricSec}s up, min knee angle ${k.minKneeAngleDeg ?? 'n/a'} deg, min hip angle ${k.minHipAngleDeg ?? 'n/a'} deg, min elbow angle ${k.minElbowAngleDeg ?? 'n/a'} deg, max torso lean ${k.torsoLeanDeg ?? 'n/a'} deg, left/right symmetry ${k.symmetryScore}/100.`
    : 'No pose metrics were measured.';

  let clip: Pick<AiQuestion, 'images' | 'geminiParts'>;
  let howShown: string;
  if (ai.provider === 'gemini') {
    clip = { geminiParts: [await geminiVideoPart(video, ai)] };
    howShown = 'Watch the full clip.';
  } else {
    const frames = await extractVideoFrames(video);
    clip = { images: frames };
    howShown = `You get ${frames.length} still frames from the clip, in order, taken at these seconds: ${frames
      .map((f) => f.timeSec)
      .join(', ')}. Judge only what the frames show, and say so in the summary when they are not enough to judge.`;
  }

  const result = await askAi(ai, {
    system: 'You are an elite biomechanics and strength coach who reviews lifting technique, safety first.',
    text: `Review this lifter's set.
Exercise: ${context.exerciseName}
Load and reps: ${context.weightKg ? `${context.weightKg} kg` : 'unspecified'} x ${context.reps ?? 'unspecified'} reps
${pose}

${howShown} Give:
- overallScore: 1 to 10
- safetyFlag: "green" (safe), "caution" (minor to moderate form breakdown, hold the load) or "stop_adjust" (high injury risk)
- summary: 1 or 2 short sentences
- strengths: 2 or 3 specific things done well
- corrections: at most 3, most important first, with the second in the clip, the issue, a short physical cue and the severity
- repBreakdown: brief notes per rep, noting where fatigue made the form drift`,
    ...clip,
    schema: REVIEW_SCHEMA,
    hard: true,
  });
  return result as FormReviewResult;
}

async function geminiVideoPart(video: Blob, ai: AiConnection): Promise<Json> {
  const mimeType = video.type || 'video/mp4';
  if (video.size <= 14 * 1024 * 1024) return { inlineData: { mimeType, data: await blobToBase64(video) } };
  return { fileData: { mimeType, fileUri: await uploadVideoToGemini(video, mimeType, ai.apiKey) } };
}

async function uploadVideoToGemini(blob: Blob, mimeType: string, apiKey: string): Promise<string> {
  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(blob.size),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: `form_clip_${Date.now()}` } }),
    },
  );

  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!startRes.ok || !uploadUrl) {
    throw new Error('Failed to start Gemini video upload (try trimming clip under 20s / 14MB).');
  }

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(blob.size),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: blob,
  });

  if (!uploadRes.ok) {
    throw new Error(`Gemini video upload failed (${uploadRes.status}).`);
  }

  const uploaded = (await uploadRes.json()) as {
    file?: { name?: string; uri?: string; state?: string };
  };
  const fileName = uploaded.file?.name;
  const fileUri = uploaded.file?.uri;
  if (!fileUri || !fileName) throw new Error('Gemini upload returned no file URI.');

  // Poll briefly until ACTIVE
  for (let i = 0; i < 15; i++) {
    const check = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
    );
    const meta = (await check.json()) as { state?: string };
    if (meta.state === 'ACTIVE') return fileUri;
    if (meta.state === 'FAILED') throw new Error('Gemini video processing failed.');
    await new Promise((r) => setTimeout(r, 1500));
  }
  return fileUri;
}
