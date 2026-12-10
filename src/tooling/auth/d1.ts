import { createAuthClientStore } from "../../auth/issuer/stores/clients";
import type { AuthClientStore } from "../../auth/issuer/types";
import { createD1Client } from "../../storage/db/client";
import type { D1Client, D1PreparedStatement, D1Queryable, D1Result } from "../../storage/db/types";
import { CliError } from "../cli/errors";
import { queryBatches } from "../db/d1";
import { sqlValueExpression } from "../db/literal";
import { isRemotePlace } from "../db/target";
import type { DbRunContext } from "../db/types";
import type { StatementRunner } from "./types";

const COUNTERS = "SELECT changes() AS changes, total_changes() AS total";

function writtenBy(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): number {
  // SQLite's `changes()` keeps the last write's count through a read, so only a moved `total_changes()` marks a write.
  return Number(after?.total ?? 0) > Number(before?.total ?? 0) ? Number(after?.changes ?? 0) : 0;
}

const UNTRACKED_OPENERS = ["--", "/*", "[", "`"] as const;

function writeValueText(column: string, value: unknown): string {
  const expression = sqlValueExpression(column, value);
  // A negative number written bare after a `-` would open a `--` comment over the rest of the statement.
  return expression.startsWith("-") ? `(${expression})` : expression;
}

/** `query` with each `?` outside a quoted literal or identifier replaced by its parameter as SQL text; refuses a comment or a bracket or backtick identifier outside quotes, whose `?` it cannot place, and a numbered `?NNN`. @internal */
export function inlineParameters(query: string, params: readonly unknown[]): string {
  let text = "";
  let quote: string | null = null;
  let next = 0;
  for (let index = 0; index < query.length; index += 1) {
    const char = query.charAt(index);
    if (quote !== null) {
      if (char === quote) quote = null;
      text += char;
      continue;
    }
    const opener = UNTRACKED_OPENERS.find((open) => query.startsWith(open, index));
    if (opener !== undefined) throw new TypeError(`statement holds \`${opener}\` outside a quoted literal, so its placeholders cannot be placed`);
    if (char === "'" || char === '"') {
      quote = char;
      text += char;
    } else if (char === "?") {
      if (/\d/.test(query.charAt(index + 1)))
        throw new TypeError("statement holds a numbered placeholder `?NNN`, which binds by position rather than in order");
      if (next >= params.length) throw new TypeError(`statement holds more placeholders than its ${params.length} parameter(s)`);
      text += writeValueText(`parameter ${next + 1}`, params[next]);
      next += 1;
    } else {
      text += char;
    }
  }
  if (next !== params.length) throw new TypeError(`statement holds ${next} placeholder(s) for ${params.length} parameter(s)`);
  return text;
}

/** A D1 surface over a runner that takes SQL text only, reporting each write's changed-row count. @internal */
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
    const statement: D1PreparedStatement = { bind: (...values: unknown[]) => prepare(query, values), all, run: all };
    bound.set(statement, text);
    return statement;
  };

  return { prepare: (query) => prepare(query, []), batch: <T>(statements: D1PreparedStatement[]) => answer<T>(statements.map(textOf)) };
}

function isD1Queryable(value: unknown): value is D1Queryable {
  const candidate = value as Partial<D1Queryable> | null;
  return typeof candidate?.prepare === "function" && typeof candidate.batch === "function";
}

/** The run's database as a D1 client: the in-process binding for a local place, SQL text over the D1 REST API for a deployed one. @internal */
export async function openAuthHostDb(run: DbRunContext): Promise<D1Client> {
  if (isRemotePlace(run.home.place)) {
    return createD1Client(createStatementD1((statements) => queryBatches(run.io, run.home, statements)));
  }
  const database: unknown = await run.io.database(run.home, run.home.binding);
  if (!isD1Queryable(database)) throw new CliError("invalid-args", `${run.home.configPath} binds no D1 database as ${run.home.binding}`);
  return createD1Client(database);
}

/** The client store over the run's database, as `openAuthHostDb` opens it. @internal */
export async function openAuthClientStore(run: DbRunContext): Promise<AuthClientStore> {
  return createAuthClientStore(await openAuthHostDb(run));
}
