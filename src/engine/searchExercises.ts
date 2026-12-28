import {
  MUSCLE_LABELS,
  MUSCLE_LABELS_HE,
  normalizeMuscleGroup,
  type AppLanguage,
  type EquipmentType,
  type Exercise,
  type MuscleGroup,
} from '../types/domain';

/** Body areas as people name them: the filter buttons of the picker, and extra words for the search. */
export const MUSCLE_AREAS = [
  { id: 'chest', en: 'Chest', he: 'חזה', words: 'pecs', muscles: ['upper_chest', 'mid_chest', 'lower_chest'] },
  { id: 'back', en: 'Back', he: 'גב', words: '', muscles: ['lats', 'upper_back', 'lower_back'] },
  { id: 'shoulders', en: 'Shoulders', he: 'כתפיים', words: 'delts deltoids כתף', muscles: ['front_delts', 'side_delts', 'rear_delts'] },
  { id: 'arms', en: 'Arms', he: 'ידיים', words: 'זרועות', muscles: ['biceps', 'triceps', 'forearms'] },
  { id: 'legs', en: 'Legs', he: 'רגליים', words: 'thighs butt ירכיים', muscles: ['quads', 'hamstrings', 'glutes', 'calves'] },
  { id: 'core', en: 'Abs', he: 'בטן', words: 'core stomach ליבה', muscles: ['abs', 'obliques'] },
  { id: 'cardio', en: 'Cardio', he: 'אירובי', words: 'aerobic', muscles: ['cardio_system'] },
] as const satisfies readonly { id: string; en: string; he: string; words: string; muscles: readonly MuscleGroup[] }[];

export type MuscleArea = (typeof MUSCLE_AREAS)[number]['id'];

const EQUIPMENT_LABELS: Record<EquipmentType, { en: string; he: string; words: string }> = {
  barbell: { en: 'Barbell', he: 'מוט', words: 'bb bar' },
  dumbbell: { en: 'Dumbbell', he: 'משקולות', words: 'db dumbbells משקולת' },
  cable: { en: 'Cable', he: 'כבל', words: 'pulley פולי' },
  plate_loaded_machine: { en: 'Plate machine', he: 'מכשיר פלטות', words: 'plate loaded מכונה' },
  pin_loaded_machine: { en: 'Machine', he: 'מכשיר', words: 'pin loaded מכונה' },
  smith_machine: { en: 'Smith machine', he: 'סמית׳', words: 'סמית מכשיר' },
  kettlebell: { en: 'Kettlebell', he: 'קטלבל', words: 'kb' },
  bodyweight: { en: 'Bodyweight', he: 'משקל גוף', words: 'calisthenics' },
  cardio_machine: { en: 'Cardio machine', he: 'מכשיר אירובי', words: '' },
  outdoor_cardio: { en: 'Outdoor', he: 'בחוץ', words: 'outside' },
};

export const equipmentLabel = (type: EquipmentType, lang: AppLanguage) => EQUIPMENT_LABELS[type][lang];

/** The library has English names. These let a Hebrew search find them. */
const HEBREW_TERMS: Record<string, string> = {
  סקוואט: 'squat',
  סקווט: 'squat',
  דדליפט: 'deadlift',
  מתח: 'pull-up',
  פולי: 'pulldown',
  לחיצה: 'press',
  לחיצת: 'press',
  חתירה: 'row',
  כפיפת: 'curl',
  כפיפות: 'curl crunch',
  פשיטת: 'extension',
  פשיטה: 'extension',
  פרפר: 'fly',
  הרחקה: 'raise',
  הרחקת: 'raise',
  הרמת: 'raise',
  הרמות: 'raise',
  מקבילים: 'dip',
  פלאנק: 'plank',
  שיפוע: 'incline',
  הליכון: 'treadmill',
  אופניים: 'bike',
  מדרגות: 'stair',
  אליפטיקל: 'elliptical',
};

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/['’׳"״]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Same text without spaces or dashes, so "pullup", "pull up" and "pull-up" are one thing. */
const squash = (text: string) => words(text).join('');

interface IndexEntry {
  name: string[];
  nameSquashed: string;
  aliases: string[];
  aliasesSquashed: string[];
  main: string[];
  other: string[];
}

const indexCache = new WeakMap<Exercise, IndexEntry>();

const muscleWords = (mg: MuscleGroup): string[] => {
  const area = MUSCLE_AREAS.find((a) => (a.muscles as readonly MuscleGroup[]).includes(mg));
  return words(`${MUSCLE_LABELS[mg]} ${MUSCLE_LABELS_HE[mg]} ${area ? `${area.en} ${area.he} ${area.words}` : ''}`);
};

function indexOf(ex: Exercise): IndexEntry {
  const cached = indexCache.get(ex);
  if (cached) return cached;
  const primary = ex.muscles.filter((m) => m.role === 'primary').map((m) => normalizeMuscleGroup(m.muscleGroup));
  const helpers = ex.muscles.filter((m) => m.role === 'secondary').map((m) => normalizeMuscleGroup(m.muscleGroup));
  const eq = EQUIPMENT_LABELS[ex.equipmentType];
  const entry: IndexEntry = {
    name: words(ex.name),
    nameSquashed: squash(ex.name),
    aliases: ex.aliases.flatMap(words),
    aliasesSquashed: ex.aliases.map(squash),
    main: [...primary.flatMap(muscleWords), ...words(eq ? `${eq.en} ${eq.he} ${eq.words}` : ex.equipmentType)],
    other: helpers.flatMap(muscleWords),
  };
  indexCache.set(ex, entry);
  return entry;
}

/** Edit distance, given up once it passes `max`. Swapped neighbours ("bnech") count as one slip. */
function withinDistance(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
    }
    if (Math.min(...cur) > max) return false;
    before = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

const startsAny = (list: string[], q: string) => list.some((w) => w.startsWith(q));
/** A typo only counts against the start of a longer word: "benhc" is still "bench". */
const closeAny = (list: string[], q: string) => {
  if (q.length < 4) return false;
  const max = q.length >= 8 ? 2 : 1;
  return list.some((w) => w.length >= 4 && w[0] === q[0] && withinDistance(q, w.slice(0, Math.max(q.length, Math.min(w.length, q.length + 1))), max));
};

/** How well one typed word fits, 0 = not at all. */
function scoreWord(e: IndexEntry, q: string): number {
  if (e.name.includes(q)) return 12;
  if (startsAny(e.name, q)) return 10;
  if (e.aliases.includes(q)) return 9;
  if (startsAny(e.aliases, q)) return 8;
  if (e.main.includes(q)) return 7;
  if (startsAny(e.main, q)) return 6;
  if (q.length >= 3 && (e.nameSquashed.includes(q) || e.aliasesSquashed.some((a) => a.includes(q)))) return 5;
  if (startsAny(e.other, q)) return 2;
  if (closeAny(e.name, q)) return 4;
  if (closeAny(e.aliases, q)) return 3;
  if (closeAny(e.main, q)) return 2;
  return 0;
}

const MUSCLE_WORDS = new Set(MUSCLE_AREAS.flatMap((a) => (a.muscles as readonly MuscleGroup[]).flatMap(muscleWords)));

export interface SearchOptions {
  area?: MuscleArea | null;
  /** Shown first among equally good hits, e.g. exercises the user trains. */
  preferIds?: ReadonlySet<string>;
}

export function inArea(ex: Exercise, area: MuscleArea): boolean {
  const muscles = MUSCLE_AREAS.find((a) => a.id === area)!.muscles as readonly MuscleGroup[];
  return ex.muscles.some((m) => m.role === 'primary' && muscles.includes(normalizeMuscleGroup(m.muscleGroup)));
}

/**
 * Finds exercises by name, nickname, equipment or muscle, in English or Hebrew. Every typed word has
 * to fit somewhere, in any order, and small typing mistakes are forgiven. Best matches come first.
 */
export function searchExercises(exercises: Exercise[], query: string, options: SearchOptions = {}): Exercise[] {
  const { area, preferIds } = options;
  const pool = area ? exercises.filter((ex) => inArea(ex, area)) : exercises;
  const typed = words(query);
  if (typed.length === 0) return pool;
  const whole = squash(query);
  // Who types just "chest" wants chest exercises, not a chest-supported row
  const muscleOnly = typed.length === 1 && MUSCLE_WORDS.has(typed[0]);

  const hits: { ex: Exercise; score: number }[] = [];
  for (const ex of pool) {
    const entry = indexOf(ex);
    if (muscleOnly && entry.main.includes(typed[0])) {
      hits.push({ ex, score: 20 + (preferIds?.has(ex.id) ? 1.5 : 0) });
      continue;
    }
    let score = 0;
    for (const word of typed) {
      const translated = (HEBREW_TERMS[word] ?? '').split(' ').filter(Boolean).map((w) => w.replace('-', ''));
      const best = Math.max(scoreWord(entry, word), ...translated.map((w) => scoreWord(entry, w)));
      if (best === 0) {
        score = 0;
        break;
      }
      score += best;
    }
    // "pull up" typed as two words, or a full nickname such as "rdl"
    if (entry.aliasesSquashed.includes(whole) || entry.nameSquashed === whole) score += 15;
    else if (entry.nameSquashed.startsWith(whole)) score += 6;
    if (score === 0) continue;
    hits.push({ ex, score: score / typed.length + (preferIds?.has(ex.id) ? 1.5 : 0) });
  }
  // Next to good hits, exercises where the muscle only helps or the word is only similar are noise
  const best = Math.max(0, ...hits.map((h) => h.score));
  return hits
    .filter((h) => h.score >= best * 0.3)
    .sort((a, b) => b.score - a.score || a.ex.name.localeCompare(b.ex.name))
    .map((h) => h.ex);
}
