/**
 * The JSON backup holds what is the user's own. Rows that are the same as the data built into the
 * app are left out, column names are written once per table, and a long text that appears more than
 * once is written once. Nothing is lost: `expandTables` gives back every row.
 */

export type Cell = string | number | null;
export type Row = Record<string, Cell>;
export type Tables = Record<string, Row[]>;

/** A cell is a value, or the position of a repeated text. */
type PackedCell = Cell | { t: number };

export interface PackedTable {
  cols: string[];
  rows: PackedCell[][];
  /** Built-in rows that the user no longer has. */
  gone?: Cell[][];
}

export interface PackedTables {
  texts: string[];
  tables: Record<string, PackedTable>;
}

/** Tables that start out filled by the app, with the columns that identify a row. */
export const BUILT_IN_KEYS: Record<string, string[]> = {
  exercises: ['id'],
  exercise_muscles: ['exercise_id', 'muscle_group'],
  gym_equipment: ['gym_id', 'exercise_id'],
  cycle_templates: ['id'],
  cycle_slots: ['id'],
  cycle_slot_exercises: ['id'],
  strength_baseline: ['exercise_id'],
};

/** Differs between two installations without meaning anything. */
const IGNORED = new Set(['created_at', 'recorded_at']);

const MIN_SHARED_TEXT = 24;

const keyOf = (row: Row, key: string[]) => JSON.stringify(key.map((k) => row[k] ?? null));
const sameRow = (a: Row, b: Row) =>
  Object.keys({ ...a, ...b }).every((c) => IGNORED.has(c) || (a[c] ?? null) === (b[c] ?? null));

/** `keep` names rows to store even when they are built in. */
export function packTables(
  full: Tables,
  builtIn: Tables,
  keep: (table: string, row: Row) => boolean = () => false,
): PackedTables {
  const own: Tables = {};
  const gone: Record<string, Cell[][]> = {};
  for (const [name, rows] of Object.entries(full)) {
    const key = BUILT_IN_KEYS[name];
    if (!key) {
      own[name] = rows;
      continue;
    }
    const reference = new Map((builtIn[name] ?? []).map((r) => [keyOf(r, key), r]));
    const present = new Set(rows.map((r) => keyOf(r, key)));
    own[name] = rows.filter((r) => {
      const ref = reference.get(keyOf(r, key));
      return !ref || !sameRow(r, ref) || keep(name, r);
    });
    gone[name] = [...reference].filter(([k]) => !present.has(k)).map(([, r]) => key.map((c) => r[c] ?? null));
  }

  const count = new Map<string, number>();
  for (const rows of Object.values(own)) {
    for (const row of rows) {
      for (const v of Object.values(row)) {
        if (typeof v === 'string' && v.length >= MIN_SHARED_TEXT) count.set(v, (count.get(v) ?? 0) + 1);
      }
    }
  }
  const texts = [...count].filter(([, n]) => n > 1).map(([v]) => v);
  const position = new Map(texts.map((v, i) => [v, i]));
  const pack = (v: Cell): PackedCell => {
    const t = typeof v === 'string' ? position.get(v) : undefined;
    return t === undefined ? v : { t };
  };

  const tables: Record<string, PackedTable> = {};
  for (const [name, rows] of Object.entries(own)) {
    if (rows.length === 0 && !gone[name]?.length) continue;
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    tables[name] = {
      cols,
      rows: rows.map((r) => cols.map((c) => pack(r[c] ?? null))),
      ...(gone[name]?.length ? { gone: gone[name] } : {}),
    };
  }
  return { texts, tables };
}

export function expandTables(packed: PackedTables, names: readonly string[], builtIn: Tables): Tables {
  const full: Tables = {};
  for (const name of names) {
    const table = packed.tables[name];
    const own = (table?.rows ?? []).map((cells) =>
      Object.fromEntries(
        table.cols.map((c, i): [string, Cell] => {
          const v = cells[i];
          return [c, typeof v === 'object' && v !== null ? packed.texts[v.t] : v];
        }),
      ),
    );
    const key = BUILT_IN_KEYS[name];
    if (!key) {
      full[name] = own;
      continue;
    }
    const replaced = new Set([...own.map((r) => keyOf(r, key)), ...(table?.gone ?? []).map((k) => JSON.stringify(k))]);
    full[name] = [...(builtIn[name] ?? []).filter((r) => !replaced.has(keyOf(r, key))), ...own];
  }
  return full;
}
