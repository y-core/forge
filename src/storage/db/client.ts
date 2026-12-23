import { createLogger } from "../../logging/logger";
import type { Logger } from "../../logging/types";
import { countQuery, D1_QUERY_BUDGET } from "./budget";
import { classifyD1Error, D1Failure } from "./failure";
import { D1_LIMITS } from "./limits";
import { D1_RETRY_POLICY, retryWithBackoff } from "./retry";
import { ROWS_WRITTEN_GUARD, stripTrailingTerminators } from "./sql";
import type {
  D1Client,
  D1ClientOptions,
  D1Cost,
  D1Queryable,
  D1Outcome,
  D1QueryBudget,
  D1QueryTally,
  D1Result,
  D1RetryPolicy,
  D1ServedBy,
  D1WriteOptions,
  SqlFragment,
} from "./types";

function readWrittenRows(meta: D1Result["meta"]): { rowsWritten: number; lastRowId?: number | null } {
  return { rowsWritten: meta.changes ?? 0, ...(meta.last_row_id !== undefined ? { lastRowId: meta.last_row_id } : {}) };
}

interface Answer<T> {
  data: T;
  metas: readonly D1Result["meta"][];
}

function sumCost(metas: readonly D1Result["meta"][]): D1Cost | undefined {
  if (!metas.some((meta) => meta.rows_read !== undefined || meta.rows_written !== undefined || meta.duration !== undefined)) return undefined;
  const sum = (pick: (meta: D1Result["meta"]) => number | undefined) => metas.reduce((total, meta) => total + (pick(meta) ?? 0), 0);
  return { rowsRead: sum((meta) => meta.rows_read), rowsWritten: sum((meta) => meta.rows_written), durationMs: sum((meta) => meta.duration) };
}

function readServedBy(metas: readonly D1Result["meta"][]): D1ServedBy | undefined {
  const placed = metas.find((meta) => meta.served_by_region !== undefined || meta.served_by_primary !== undefined);
  return placed === undefined ? undefined : { region: placed.served_by_region ?? null, primary: placed.served_by_primary ?? null };
}

function countTotalAttempts(metas: readonly D1Result["meta"][]): number {
  return Math.max(1, ...metas.map((meta) => meta.total_attempts ?? 1));
}

const encoder = new TextEncoder();

function findOversizedFragment(fragments: readonly SqlFragment[]): D1Failure | null {
  for (const [i, fragment] of fragments.entries()) {
    const at = fragments.length === 1 ? "the statement" : `statement ${i + 1}`;
    if (fragment.params.length > D1_LIMITS.boundParams) {
      return new D1Failure(
        "limit",
        `${at} binds ${fragment.params.length} parameters, over D1's ${D1_LIMITS.boundParams} — bind a list as one JSON array: IN (SELECT value FROM json_each(?))`,
        { attempts: 0 },
      );
    }
    const bytes = encoder.encode(fragment.text).length;
    if (bytes > D1_LIMITS.statementBytes) {
      return new D1Failure("limit", `${at} is ${bytes} bytes, over D1's ${D1_LIMITS.statementBytes}`, { attempts: 0 });
    }
  }
  return null;
}

const SELECT = /^\s*SELECT\b/i;
const PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;

function maskProse(text: string): string {
  // The mask keeps the length, so an index into it is one into the text.
  return text.replace(PROSE, (prose) => (/^(?:--|\/\*)/.test(prose) ? " " : ".").repeat(prose.length));
}

function hasOwnLimit(masked: string): boolean {
  let depth = 0;
  for (const [token] of masked.matchAll(/[()]|\bLIMIT\b/gi)) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}

function limitToFirstRow(fragment: SqlFragment): SqlFragment {
  if (!SELECT.test(fragment.text)) return fragment;
  const masked = maskProse(fragment.text);
  if (hasOwnLimit(masked)) return fragment;
  const { length } = stripTrailingTerminators(masked);
  const terminated = masked.includes(";", length);
  return { ...fragment, text: `${terminated ? fragment.text.slice(0, length) : stripTrailingTerminators(fragment.text)}\nLIMIT 1` };
}

type CallOp = "batch" | "execute" | "query" | "queryOne";

async function call<T>(
  op: CallOp,
  fragments: readonly SqlFragment[],
  retry: boolean,
  context: { policy: D1RetryPolicy; logger: Logger; slowQueryMs: number | undefined; budget: D1QueryBudget; tally: D1QueryTally | undefined },
  run: () => Promise<Answer<T>>,
): Promise<D1Outcome<T>> {
  const { tally } = context;
  const counted =
    tally === undefined
      ? run
      : () => {
          countQuery(tally, op === "batch" ? null : (fragments[0]?.text ?? null), context.budget, context.logger);
          return run();
        };
  const outcome = await dispatch(fragments, retry, context.policy, counted);
  const { cost, servedBy } = outcome.meta;
  const record = {
    op,
    sql: fragments.length === 1 ? fragments[0]?.text : fragments.map((fragment) => fragment.text),
    attempts: outcome.meta.attempts,
    ...(outcome.ok ? {} : { failure: outcome.error.kind }),
    ...cost,
    ...(servedBy === undefined ? {} : { region: servedBy.region, primary: servedBy.primary }),
  };
  const slow = context.slowQueryMs !== undefined && cost !== undefined && cost.durationMs > context.slowQueryMs;
  context.logger[slow ? "warn" : "debug"]("d1.query", record);
  return outcome;
}

async function dispatch<T>(
  fragments: readonly SqlFragment[],
  retry: boolean,
  policy: D1RetryPolicy,
  run: () => Promise<Answer<T>>,
): Promise<D1Outcome<T>> {
  const refused = findOversizedFragment(fragments);
  if (refused !== null) return { ok: false, error: refused, meta: { attempts: 0 } };
  const guarded = fragments.some((f) => f.text.includes(ROWS_WRITTEN_GUARD));
  let dispatches = 0;
  try {
    const answer = await retryWithBackoff(
      () => {
        dispatches += 1;
        return run();
      },
      (thrown) => retry && classifyD1Error(thrown, { guarded }).kind === "transient",
      policy,
    );
    const cost = sumCost(answer.metas);
    const servedBy = readServedBy(answer.metas);
    const meta = {
      attempts: dispatches - 1 + countTotalAttempts(answer.metas),
      ...(cost === undefined ? {} : { cost }),
      ...(servedBy === undefined ? {} : { servedBy }),
    };
    return { ok: true, data: answer.data, meta };
  } catch (thrown) {
    return { ok: false, error: classifyD1Error(thrown, { guarded, attempts: dispatches }), meta: { attempts: dispatches } };
  }
}

/** Creates a D1Client that accepts only a `SqlFragment`. @public */
export function createD1Client(db: D1Queryable, options?: D1ClientOptions): D1Client {
  return createCountingClient(db, options, undefined);
}

/** A D1Client whose calls count against `tally`, the request's, where one is given. @internal */
export function createCountingClient(db: D1Queryable, options: D1ClientOptions | undefined, tally: D1QueryTally | undefined): D1Client {
  const context = {
    logger: options?.logger ?? createLogger("storage/db", { minLevel: "warn" }),
    policy: { ...D1_RETRY_POLICY, ...options?.retry },
    slowQueryMs: options?.slowQueryMs,
    budget: { ...D1_QUERY_BUDGET, ...options?.queryBudget },
    tally,
  };

  return {
    batch<T = unknown>(fragments: SqlFragment[], writeOptions?: D1WriteOptions) {
      return call("batch", fragments, writeOptions?.idempotent === true, context, async () => {
        const outcomes = await db.batch<T>(fragments.map((f) => db.prepare(f.text).bind(...f.params)));
        return { data: outcomes.map((res) => ({ results: res.results, ...readWrittenRows(res.meta) })), metas: outcomes.map((res) => res.meta) };
      });
    },

    execute(fragment: SqlFragment, writeOptions?: D1WriteOptions) {
      return call("execute", [fragment], writeOptions?.idempotent === true, context, async () => {
        const res = await db
          .prepare(fragment.text)
          .bind(...fragment.params)
          .run();
        return { data: readWrittenRows(res.meta), metas: [res.meta] };
      });
    },

    query<T = unknown>(fragment: SqlFragment) {
      return call("query", [fragment], false, context, async () => {
        const res = await db
          .prepare(fragment.text)
          .bind(...fragment.params)
          .all<T>();
        return { data: res.results, metas: [res.meta] };
      });
    },

    queryOne<T = unknown>(fragment: SqlFragment) {
      const sent = limitToFirstRow(fragment);
      // `first()` returns the row alone, without the `meta` that carries D1's own read retries.
      return call("queryOne", [sent], false, context, async () => {
        const res = await db
          .prepare(sent.text)
          .bind(...sent.params)
          .all<T>();
        return { data: res.results[0] ?? null, metas: [res.meta] };
      });
    },
  };
}
