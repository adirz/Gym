import type { Exercise } from '../types/domain';

/** Finds out whether an exercise that is about to be added is already there under the same name. */

type Named = Pick<Exercise, 'id' | 'name' | 'aliases'>;

/** Words that do not tell one machine from another. */
const FILLERS = new Set(['the', 'a', 'machine', 'degree', 'degrees']);

/** "Leg Press (45°)" and "45-degree leg press machine" are the same name. */
function keyOf(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/['’׳"״]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const telling = words.filter((w) => !FILLERS.has(w));
  return (telling.length > 0 ? telling : words).sort().join(' ');
}

/** Whether another exercise already has this very name. */
export const nameTaken = (name: string, exercises: Named[]): boolean => {
  const key = keyOf(name);
  return key !== '' && exercises.some((e) => keyOf(e.name) === key);
};

/** The exercise the user already has: the one the AI recognized, or one with the same name. */
export function findExisting<T extends Named>(name: string, exercises: T[], matchedId?: string): T | null {
  const key = keyOf(name);
  return (
    exercises.find((e) => e.id === matchedId) ??
    (key === ''
      ? null
      : exercises.find((e) => keyOf(e.name) === key) ?? exercises.find((e) => e.aliases.some((a) => keyOf(a) === key)) ?? null)
  );
}

/** A name nobody has yet: the first of the wishes that is free, or the last one with a number. */
export function freeName(wishes: (string | undefined)[], exercises: Named[]): string {
  const names = wishes.map((w) => w?.trim()).filter((w): w is string => Boolean(w));
  const free = names.find((n) => !nameTaken(n, exercises));
  if (free) return free;
  const base = names.at(-1) ?? '';
  let n = 2;
  while (nameTaken(`${base} ${n}`, exercises)) n++;
  return `${base} ${n}`;
}
