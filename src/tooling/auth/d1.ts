import { createAuthClientStore } from "../../auth/issuer/stores/clients";
import type { AuthClientStore } from "../../auth/issuer/types";
import { createD1Client } from "../../storage/db/client";
import type { D1PreparedStatement, D1Queryable, D1Result } from "../../storage/db/types";
import { CliError } from "../cli/errors";
import { queryBatches } from "../db/d1";
import { sqlValueExpression } from "../db/literal";
import { isRemotePlace } from "../db/target";
import type { DbRunContext } from "../db/types";
import type { StatementRunner } from "./types";

const COUNTERS = "SELECT changes() AS changes, total_changes() AS total";

// `changes()` keeps the last write's count through a read, so a statement counts it only when the
// connection's running total moved across it.
function writtenBy(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): number {
  return Number(after?.total ?? 0) > Number(before?.total ?? 0) ? Number(after?.changes ?? 0) : 0;
}

/** `query` with each `?` outside a quoted literal or identifier replaced by its parameter as SQL text. @internal */
export function inlineParameters(query: string, params: readonly unknown[]): string {
  let text = "";
  let quote: string | null = null;
  let next = 0;
  for (const char of query) {
    if (quote !== null) {
      if (char === quote) quote = null;
      text += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      text += char;
    } else if (char === "?") {
      if (next >= params.length) throw new TypeError(`statement holds more placeholders than its ${params.length} parameter(s)`);
      text += sqlValueExpression(`parameter ${next + 1}`, params[next]);
      next += 1;
    } else {
      text += char;
    }
  }
  if (next !== params.length) throw new TypeError(`statement holds ${next} placeholder(s) for ${params.length} parameter(s)`);
  return text;
}

/** A D1 surface over a runner that takes SQL text only, each statement followed by a read of the connection's change counters so a write reports whether it matched a row. @internal */
export function createStatementD1(runStatements: StatementRunner): D1Queryable {
  const bound = new WeakMap<D1PreparedStatement, () => string>();

  const answer = async <T>(statements: readonly string[]): Promise<D1Result<T>[]> => {
    const rows = await runStatements([COUNTERS, ...statements.flatMap((statement) => [statement, COUNTERS])]);
    return statements.map((_statement, index) => {
      const changes = writtenBy(rows[index * 2]?.[0], rows[index * 2 + 2]?.[0]);
      return { results: (rows[index * 2 + 1] ?? []) as T[], success: true, meta: { changes } };
    });
  };

  const textOf = (statement: D1PreparedStatement): string => {
    const text = bound.get(statement);
    if (text === undefined) throw new TypeError("a batch takes only statements this database prepared");
    return text();
  };

  const prepare = (query: string, params: readonly unknown[]): D1PreparedStatement => {
    const text = () => inlineParameters(query, params);
    const all = async <T>(): Promise<D1Result<T>> => {
      const [result] = await answer<T>([text()]);
      if (result === undefined) throw new TypeError("the runner answered no result for the statement");
      return result;
    };
    const statement: D1PreparedStatement = {
      bind: (...values: unknown[]) => prepare(query, values),
      all,
      run: all,
      first: async <T>(column?: string): Promise<T | null> => {
        const row = (await all<Record<string, unknown>>()).results[0];
        if (row === undefined) return null;
        return (column === undefined ? row : row[column]) as T;
      },
    };
    bound.set(statement, text);
    return statement;
  };

  return { prepare: (query) => prepare(query, []), batch: <T>(statements: D1PreparedStatement[]) => answer<T>(statements.map(textOf)) };
}

function isD1Queryable(value: unknown): value is D1Queryable {
  const candidate = value as Partial<D1Queryable> | null;
  return typeof candidate?.prepare === "function" && typeof candidate.batch === "function";
}

/** The client store over the run's database: the in-process binding for a local place, SQL text over the D1 REST API for a deployed one. @internal */
export async function openAuthClientStore(run: DbRunContext): Promise<AuthClientStore> {
  if (isRemotePlace(run.home.place)) {
    return createAuthClientStore(createD1Client(createStatementD1((statements) => queryBatches(run.io, run.home, statements))));
  }
  const database: unknown = await run.io.database(run.home, run.home.binding);
  if (!isD1Queryable(database)) throw new CliError("invalid-args", `${run.home.configPath} binds no D1 database as ${run.home.binding}`);
  return createAuthClientStore(createD1Client(database));
}
