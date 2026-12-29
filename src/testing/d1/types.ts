import type { Result } from "../../result/types";
import type { D1Database, D1Queryable, D1Result } from "../../storage/db/types";

/** Where `openTestD1` reads the app from; every path is relative to `root`, the current directory where unset. @public */
export interface OpenTestD1Options {
  root?: string;
  /** The `DbHostConfig` module naming the migrations directory; `config/db.config.ts` where unset. */
  hostConfig?: string;
  /** Overrides the migrations directory the host config names. */
  migrations?: string;
}

/** A local D1 database with every migration applied, private to the handle that opened it. @public */
export interface TestD1 {
  binding: D1Database;
  rows<T = Record<string, unknown>>(sql: string): Promise<T[]>;
  /** Drops every object the app made and applies the migrations again, on the same database. */
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

/** A `DB` binding over getPlatformProxy, and the workerd process behind it. @internal */
export interface PlatformD1 {
  binding: D1Database;
  dispose(): Promise<void>;
}

/** One row of SQLite's `EXPLAIN QUERY PLAN`: the step, the step it sits under, and what it does. @public */
export interface PlanStep {
  id: number;
  parent: number;
  detail: string;
}

/** One statement a recorder saw answered, with D1's own meta. @public */
export interface RecordedStatement {
  readonly text: string;
  readonly params: readonly unknown[];
  /** The call to the binding that carried it, counted from 1; the statements of one `batch` share theirs. */
  readonly call: number;
  readonly rows: readonly unknown[];
  readonly meta: D1Result["meta"];
}

/** What one run sent to D1. @public */
export interface QueryRecording {
  /** Every call made, one that threw included. */
  readonly calls: number;
  readonly statements: readonly RecordedStatement[];
}

/** A binding that records what is sent through it, and the recording so far. @public */
export interface QueryRecorder {
  readonly binding: D1Queryable;
  recording(): QueryRecording;
}

/** A violation a budget may declare; `scan:` takes the name the query gives the table, its alias where it gives one, and `fields:` a wide column. @public */
export type QueryAllowance = "sort" | "round-trips" | "repeat" | "unbounded" | "fields" | `scan:${string}` | `fields:${string}`;

/** What one operation may cost: caps on the costs that grow, and the violations it is allowed. Measure `maxRowsRead` and `maxRowsWritten` on `openTestD1`. @public */
export interface QueryBudget {
  /** Replaces the declaration's cap. */
  readonly maxBytes?: number;
  readonly maxRowsRead?: number;
  readonly maxRowsWritten?: number;
  /** Each value is the reason the violation stands. */
  readonly allow?: Readonly<Partial<Record<QueryAllowance, string>>>;
}

/** What one operation sent over a small data set, over a large one, and over the large one with more items. @public */
export interface OperationRuns {
  readonly small: QueryRecording;
  readonly large: QueryRecording;
  /** Absent where the operation takes no list. */
  readonly manyItems?: QueryRecording | undefined;
}

/** One operation's recordings and plans, and the budget they are judged against. @public */
export interface QueryBudgetCase {
  readonly operation: string;
  readonly budget: QueryBudget;
  /** The cap where the budget states none. */
  readonly maxBytes: number;
  readonly runs: OperationRuns;
  /** Keyed by statement text. */
  readonly plans: ReadonlyMap<string, readonly PlanStep[]>;
  /** Columns too large to carry on every row of a list. */
  readonly wideColumns?: readonly string[];
}

/** What one run of an operation is handed. @public */
export interface QueryOperationRun {
  /** Records each statement sent through it. */
  readonly db: D1Queryable;
  readonly size: "small" | "large";
  /** How many items to send; 0 where the operation declares no `items`. */
  readonly items: number;
}

/** One application operation to measure; an `err` it answers fails the measurement, since a refusal shows none of its cost. @public */
export interface QueryOperation {
  readonly name: string;
  readonly budget?: QueryBudget;
  /** The list lengths a list-taking operation is run with. */
  readonly items?: { readonly few: number; readonly many: number };
  run(at: QueryOperationRun): Promise<Result<unknown, unknown>>;
}

/** The operations to measure, and the data to measure them over. @public */
export interface QueryBudgetDeclaration {
  /** The cap on the bytes one run returns, where an operation's budget states none. */
  readonly maxBytes: number;
  /** Columns too large to carry on every row of a list. */
  readonly wideColumns?: readonly string[];
  readonly operations: readonly QueryOperation[];
  /** Fills a freshly migrated database before each run. */
  seed(db: D1Database, size: "small" | "large"): Promise<void>;
  /** Opens the database to measure on; `openTestD1` over the root where unset. */
  open?(): Promise<TestD1>;
}
