import type { ClaudeCoachBody } from './claudeBridgeContract';
import { CLAUDE_MODEL_CHOICES } from './claudeBridgeContract';
import { COACH_API_VERSION, type CoachApiRequest } from './protocol';
import {
  VALID_CATEGORIES,
  VALID_EQUIPMENT,
  VALID_MUSCLES,
  VALID_PATTERNS,
  VALID_PROFILES,
} from './validator';

/** Turns a coach request from the app into the prompt and the answer format for Claude. */

const INTENTS: CoachApiRequest['intent'][] = [
  'generate_insights',
  'propose_training_changes',
  'create_training_set',
  'general_coach',
];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_MESSAGE = 4_000;
const MAX_CONTEXT = 400_000;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks a request body from the network. Returns null when it is not a coach request. */
export function parseCoachBody(raw: unknown): ClaudeCoachBody | null {
  if (!isObject(raw) || !isObject(raw.request) || !isObject(raw.scopes)) return null;
  const { request, scopes } = raw;
  const language = raw.language;
  const model = CLAUDE_MODEL_CHOICES.find((m) => m === raw.model);
  const intent = INTENTS.find((i) => i === request.intent);
  const { userMessage, context, imageAttachment: image } = request;
  if (language !== 'en' && language !== 'he') return null;
  if (!model || !intent || request.protocol !== COACH_API_VERSION) return null;
  if (typeof userMessage !== 'string' || userMessage.length > MAX_MESSAGE) return null;
  if (!isObject(context) || JSON.stringify(context).length > MAX_CONTEXT) return null;
  if (!Array.isArray(context.cycleSlots) || !context.cycleSlots.every((s) => isObject(s) && typeof s.id === 'string')) {
    return null;
  }
  let imageAttachment: CoachApiRequest['imageAttachment'];
  if (image !== undefined) {
    if (!isObject(image) || typeof image.base64 !== 'string' || typeof image.mimeType !== 'string') return null;
    if (!IMAGE_TYPES.includes(image.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.base64)) return null;
    imageAttachment = { mimeType: image.mimeType, base64: image.base64 };
  }
  return {
    model,
    language,
    scopes: {
      allowInsights: scopes.allowInsights === true,
      allowTrainingChanges: scopes.allowTrainingChanges === true,
      allowCreateTrainingSet: scopes.allowCreateTrainingSet === true,
    },
    request: {
      protocol: COACH_API_VERSION,
      intent,
      userMessage,
      context: context as unknown as CoachApiRequest['context'],
      imageAttachment,
    },
  };
}

const TASKS: Record<CoachApiRequest['intent'], string> = {
  connect_handshake: '',
  generate_insights: 'Give the two or three insights that would help this athlete most. Prefer "insights".',
  propose_training_changes: 'Propose concrete changes to the training cycle. Prefer "trainingChanges".',
  create_training_set:
    'Identify the exercise or machine from the photo or description and propose it as one of "newExercises".',
  general_coach: 'Answer the athlete, with proposals only where they help.',
};

export const SYSTEM_PROMPT = `You are the strength and conditioning coach inside IronPulse, a workout tracking app.
You get a read-only snapshot of one athlete's training and a request from that athlete. You answer with a short message and up to six proposals, sorted into the lists of the answer format. Leave out a list you have nothing for. The app checks every proposal and the athlete approves or rejects each one, so nothing you propose happens by itself.

- Base every claim on the snapshot, and quote its numbers. If it holds too little data, such as no logged workouts, say so and keep the advice general.
- trainingLog is the best source on what was really done. It shows for every exercise what the app planned and what was lifted, with notes, pulse checks and the next 10 days. A result above the plan means the plan was too light. Take the athlete's notes seriously.
- Read a pulse by its moment: high right after a set is normal, high after a minute or more is not.
- Weights are always in kilograms in proposals, even when the profile uses pounds. For dumbbell pairs give the weight of one dumbbell, for barbells and plate machines the total with the bar or empty machine.
- When an exercise has unit "seconds", its repMin and repMax are hold times in seconds.
- muscleRecovery compares effectiveSets10d with targetSets10d; a helper muscle counts as half a set.
- In "trainingChanges", copy targetSlotId from cycleSlots, slotExerciseId and exerciseId from that slot's exercises, and newExerciseId from availableExerciseCatalog. Never make up an ID. Include only the fields that change.
  - update_slot_exercise: slotExerciseId, plus any of newSets, newRepMin, newRepMax, weightAdjustmentPct (-25 to 15).
  - replace_slot_exercise: slotExerciseId and newExerciseId, both required.
  - add_exercise_to_slot: exerciseId from the catalog, newSets, newRepMin, newRepMax.
  - update_slot_cardio: newAerobicTargetMin, newRestSec.
  - Exercises cannot be removed. To save time, lower newSets or the slot's rest, or say in the message which ones to skip.
- In "newExercises", pick a cautious starting weight, and set targetSlotId only when the exercise fits that slot.
- Keep changes small enough to recover from. If the athlete describes pain or an injury, tell them to see a professional and do not add load to that area.
- Use plain words. Say "easy cardio" instead of "zone 2", and give treadmill settings as incline and speed. Title: up to 10 words. Summary: one sentence.`;

/** Claude Code hands over its answer through a tool, which the API's answer format does not need. */
export const CLI_SYSTEM_PROMPT = `${SYSTEM_PROMPT}

Answer by calling the structured output tool once, with coachMessage and the lists directly as its fields, not wrapped in another object.`;

export function buildUserText({ request, language }: Pick<ClaudeCoachBody, 'request' | 'language'>): string {
  return [
    `${TASKS[request.intent]} Write all text in ${language === 'he' ? 'Hebrew' : 'English'}.`,
    `<athlete_request>\n${request.userMessage}\n</athlete_request>`,
    `<training_snapshot>\n${JSON.stringify(request.context)}\n</training_snapshot>`,
  ].join('\n\n');
}

const text = { type: 'string' };
const integer = { type: 'integer' };
const number = { type: 'number' };
const oneOf = (values: Iterable<string>) => ({ type: 'string', enum: [...values] });
const listOf = (items: Json) => ({ type: 'array', items });
const object = (properties: Json, optional: string[] = []): Json => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});

/**
 * Answer format: one list per proposal kind, and only the kinds the user allows.
 * Claude fills this in far more reliably than the app's own nested format, so
 * `toCoachResponse` does the nesting.
 */
export function buildAnswerSchema({ request, scopes }: Pick<ClaudeCoachBody, 'request' | 'scopes'>): Json {
  const slotIds = request.context.cycleSlots.map((s) => s.id);
  const slotId = slotIds.length > 0 ? oneOf(slotIds) : text;
  const muscles = listOf(oneOf(VALID_MUSCLES));
  const lists: Json = {};

  if (scopes.allowInsights) {
    lists.insights = listOf(
      object({
        title: text,
        summary: text,
        category: oneOf(['harmony', 'progression', 'recovery', 'aerobics', 'form']),
        severity: oneOf(['info', 'tip', 'warning']),
        headline: text,
        details: text,
        metricsReferenced: listOf(text),
      }),
    );
  }
  if (scopes.allowTrainingChanges) {
    const always = {
      title: text,
      summary: text,
      action: oneOf(['update_slot_exercise', 'replace_slot_exercise', 'add_exercise_to_slot', 'update_slot_cardio']),
      targetSlotId: slotId,
      rationale: text,
    };
    const whenChanged = {
      slotExerciseId: text,
      exerciseId: text,
      newExerciseId: text,
      newSets: integer,
      newRepMin: integer,
      newRepMax: integer,
      newRestSec: integer,
      newAerobicTargetMin: integer,
      weightAdjustmentPct: number,
    };
    lists.trainingChanges = listOf(object({ ...always, ...whenChanged }, Object.keys(whenChanged)));
  }
  if (scopes.allowCreateTrainingSet) {
    lists.newExercises = listOf(
      object(
        {
          title: text,
          summary: text,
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
          instructions: { type: 'string', description: 'One or two sentences on setup and form' },
          initialSets: integer,
          initialWeightKg: number,
          initialReps: integer,
          initialRestSec: integer,
          targetSlotId: slotId,
          confidence: { type: 'number', description: '0 to 1' },
          rationale: text,
        },
        ['targetSlotId', 'confidence'],
      ),
    );
  }

  return object(
    { coachMessage: { type: 'string', description: 'Two to four sentences to the athlete' }, ...lists },
    Object.keys(lists),
  );
}

const KINDS = { insights: 'insight', trainingChanges: 'change_training', newExercises: 'create_training_set' };

/** Puts Claude's answer in the app's format. The app's validator still checks every value. */
export function toCoachResponse(answer: unknown): Json {
  const given = isObject(answer) ? answer : {};
  const proposals = Object.entries(KINDS).flatMap(([list, kind]) => {
    const items = given[list];
    return (Array.isArray(items) ? items.filter(isObject) : []).map(({ title, summary, ...fields }) => ({
      title,
      summary,
      payload: { ...fields, kind },
    }));
  });
  return { protocol: COACH_API_VERSION, coachMessage: given.coachMessage, proposals };
}
