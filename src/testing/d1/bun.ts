import { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";

import { D1_LIMITS } from "../../storage/db/limits";
import type { D1Database, D1DatabaseStatement, D1PreparedStatement, D1Result } from "../../storage/db/types";
import { cutSqlStatements } from "../../tooling/db/backup/split";
import { assertD1BindValues, convertD1BindValue, D1_NO_STATEMENT } from "../bind-values";
import { applyTestMigrations, dropAppObjects, readTestMigrations } from "./migrations";
import { prepareD1Text, readD1Statements } from "./statements";
import type { OpenTestD1Options, TestD1 } from "./types";

export type { OpenTestD1Options, TestD1 } from "./types";

interface Bound {
  query: string;
  params: readonly unknown[];
}

const COUNTERS = "SELECT total_changes() AS total, last_insert_rowid() AS last_row_id";

const FORBIDDEN_OBJECTS = `SELECT name FROM sqlite_master WHERE name LIKE '\\_cf\\_%' ESCAPE '\\' UNION ALL SELECT name FROM sqlite_temp_master`;
const TABLE_WIDTHS =
  "SELECT m.name, (SELECT count(*) FROM pragma_table_xinfo(m.name)) AS width FROM sqlite_master AS m WHERE m.type = 'table' ORDER BY width DESC LIMIT 1";

function asD1Value(value: unknown): unknown {
  // D1 hands a BLOB back as an array of byte values, not a typed array, and an infinity as null.
  if (value instanceof Uint8Array) return Array.from(value);
  return typeof value === "number" && !Number.isFinite(value) ? null : value;
}

function bunD1Binding(sqlite: Database): D1Database {
  const bound = new WeakMap<D1PreparedStatement, Bound>();

  const counters = () => sqlite.query<{ total: number; last_row_id: number }, []>(COUNTERS).get() ?? { total: 0, last_row_id: 0 };

  const assertSchema = (): void => {
    if (sqlite.query(FORBIDDEN_OBJECTS).get() !== null) throw new Error("D1_ERROR: not authorized: SQLITE_AUTH");
    const widest = sqlite.query<{ name: string; width: number }, []>(TABLE_WIDTHS).get();
    if (widest !== null && widest.width > D1_LIMITS.columns) throw new Error(`D1_ERROR: too many columns on ${widest.name}: SQLITE_ERROR`);
  };

  const shapeOf = (text: string): { columns: string[]; placeholders: number } => {
    const prepared = sqlite.prepare(text);
    try {
      return { columns: prepared.columnNames, placeholders: prepared.paramsCount };
    } finally {
      prepared.finalize();
    }
  };

  const runOne = (text: string, params: readonly unknown[], last: boolean): Record<string, unknown>[] => {
    const sent = prepareD1Text(text, params);
    const { columns, placeholders } = shapeOf(text);
    if (placeholders > D1_LIMITS.boundParams) throw new Error("D1_ERROR: too many SQL variables: SQLITE_ERROR");
    if (columns.length > D1_LIMITS.columns) throw new Error("D1_ERROR: too many columns in result set: SQLITE_ERROR");
    if (!last && placeholders > 0) {
      throw new Error("D1_ERROR: When executing multiple SQL statements in a single call, only the last statement can have parameters.");
    }
    if (last && placeholders !== params.length) throw new Error("D1_ERROR: Wrong number of parameter bindings for SQL query.");
    const prepared = sqlite.prepare<unknown, SQLQueryBindings[]>(sent.text);
    try {
      const rows = prepared.values(...((last ? params : []) as SQLQueryBindings[]));
      if (sent.definesSchema) assertSchema();
      return rows.map((row) => Object.fromEntries(columns.map((column, at) => [column, asD1Value(row[at])])));
    } finally {
      prepared.finalize();
    }
  };

  const execute = <T>({ query, params }: Bound): D1Result<T> => {
    const statements = readD1Statements(query);
    const before = counters().total;
    const results = statements.map((text, at) => runOne(text, params, at === statements.length - 1)).at(-1) as T[];
    const after = counters();
    const changes = after.total - before;
    return {
      results,
      success: true,
      meta: { duration: 0, changes, rows_written: changes, rows_read: results.length, last_row_id: after.last_row_id },
    };
  };

  // D1 runs every call inside a transaction, which is also what makes `PRAGMA foreign_keys` do nothing there.
  const atomically = <T>(run: () => T): T => sqlite.transaction(run)();

  const statement = (query: string, params: readonly unknown[]): D1DatabaseStatement => {
    const prepared: D1DatabaseStatement = {
      bind: (...values: unknown[]) => {
        assertD1BindValues(values);
        return statement(query, values.map(convertD1BindValue));
      },
      all: async <T>() => atomically(() => execute<T>({ query, params })),
      run: async () => atomically(() => execute<unknown>({ query, params })),
      first: async <T>(column?: string): Promise<T | null> => {
        const row = atomically(() => execute<Record<string, unknown>>({ query, params })).results[0];
        if (row === undefined) return null;
        if (column === undefined) return row as T;
        if (!Object.hasOwn(row, column)) throw new Error(`D1_ERROR: no such column: ${column}`);
        return row[column] as T;
      },
    };
    bound.set(prepared, { query, params });
    return prepared;
  };

  const boundOf = (prepared: D1PreparedStatement): Bound => {
    const found = bound.get(prepared);
    if (found === undefined) throw new TypeError("openBunD1: a batch takes only statements this binding prepared");
    return found;
  };

  return {
    prepare: (query: string) => statement(query, []),
    batch: async <T>(statements: D1PreparedStatement[]) => {
      if (statements.length === 0) throw new Error(D1_NO_STATEMENT);
      const steps = statements.map(boundOf);
      return atomically(() => steps.map((step) => execute<T>(step)));
    },
    exec: async (query: string) => {
      const statements = cutSqlStatements(query);
      if (statements.length === 0) throw new Error("D1_EXEC_ERROR: Error in line 1: : No SQL statements detected.");
      for (const step of statements) atomically(() => execute({ query: step, params: [] }));
      return { count: statements.length, duration: 0 };
    },
  };
}

/** Opens a private in-memory D1 on `bun:sqlite` that refuses what D1 refuses, foreign keys enforced, and applies every migration in wrangler's order. @public */
export async function openBunD1(options: OpenTestD1Options = {}): Promise<TestD1> {
  const migrations = await readTestMigrations(options, "openBunD1");
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  const db = bunD1Binding(sqlite);

  try {
    await applyTestMigrations(db, migrations, "openBunD1");
  } catch (error) {
    sqlite.close();
    throw error;
  }

  return {
    binding: db,
    rows: async <T>(query: string): Promise<T[]> => (await db.prepare(query).all<T>()).results,
    async reset() {
      await dropAppObjects(db);
      await applyTestMigrations(db, migrations, "openBunD1");
    },
    dispose: async () => sqlite.close(),
  };
}
