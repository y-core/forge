import { DEFAULT_PAGE_LIMIT } from "../src/auth/stores/rows";
import type { AuthStoreResult } from "../src/auth/types";
import { err } from "../src/result/result";
import type { Result } from "../src/result/types";
import { createD1Client } from "../src/storage/db/client";
import type { D1Client, D1Database } from "../src/storage/db/types";
import type { QueryBudget, QueryOperation, QueryOperationRun } from "../src/testing/d1/types";
import type { SeedCounts } from "./query-budget-seed.fixture";

/** What one run of a store operation is handed: the recorded binding, and what the seed wrote. */
export interface SeededRun extends QueryOperationRun {
  readonly counts: SeedCounts;
  /** The seeded database itself, whose statements no budget counts, for a precondition or a look at what was written. */
  readonly unmeasured: D1Database;
}

/** A `QueryOperation` that also reads the seed behind its run. */
export interface SeededOperation extends Omit<QueryOperation, "run"> {
  run(at: SeededRun): Promise<Result<unknown, unknown>>;
}

/** One way a store method is run and measured; `variant` tells it from the method's others. */
export interface MethodMeasure<Store> extends Omit<QueryOperation, "name" | "run"> {
  readonly variant?: string;
  run(store: Store, at: SeededRun): Promise<Result<unknown, unknown>>;
}

type MethodMeasures<Store> = readonly [MethodMeasure<Store>, ...MethodMeasure<Store>[]];

/** The operations measuring every method of one store, which `open` builds over the recorded client. */
export function declareStoreOperations<Store>(
  store: string,
  open: (client: D1Client) => Store,
  methods: Readonly<Record<keyof Store & string, MethodMeasures<Store>>>,
): readonly SeededOperation[] {
  return Object.entries<MethodMeasures<Store>>(methods).flatMap(([method, measures]) =>
    measures.map(({ variant, run, ...measure }) => ({
      ...measure,
      name: variant === undefined ? `${store}.${method}` : `${store}.${method}, ${variant}`,
      run: (at: SeededRun) => run(open(createD1Client(at.db)), at),
    })),
  );
}

const HEADROOM = 1.25;

const withHeadroom = (peak: number): number => Math.ceil(peak * HEADROOM);

/** The caps for an operation measured at these peaks, one headroom over each. */
export function capPeaks(peaks: { readonly read?: number; readonly written?: number; readonly bytes?: number }): Omit<QueryBudget, "allow"> {
  const { read, written, bytes } = peaks;
  return {
    ...(read === undefined ? {} : { maxRowsRead: withHeadroom(read) }),
    ...(written === undefined ? {} : { maxRowsWritten: withHeadroom(written) }),
    ...(bytes === undefined ? {} : { maxBytes: withHeadroom(bytes) }),
  };
}

type Answer<T> = Promise<AuthStoreResult<T>>;

/** `answer`, or an `err` where the store answered something `succeeded` turns down. */
export async function expectAnswer<T>(answer: Answer<T>, succeeded: (data: T) => boolean): Promise<Result<T, unknown>> {
  const settled = await answer;
  return !settled.ok || succeeded(settled.data) ? settled : err(`the store answered ${JSON.stringify(settled.data)}`);
}

export const expectOutcome = <T>(answer: Answer<T>, outcome: T) => expectAnswer(answer, (data) => data === outcome);

export const expectFound = <T>(answer: Answer<T | null>) => expectAnswer(answer, (data) => data !== null);

export const expectRows = <T>(answer: Answer<readonly T[]>, count: number) => expectAnswer(answer, (rows) => rows.length === count);

/** `answer`, or an `err` where the page is shorter than the `available` rows fill it. */
export const expectPage = <T>(answer: Answer<readonly T[]>, available: number) =>
  expectAnswer(answer, (rows) => rows.length >= Math.min(DEFAULT_PAGE_LIMIT, available));

/** `answer`, or an `err` where the map holds nothing for one of `ids`. */
export const expectEveryId = <T>(answer: Answer<ReadonlyMap<string, T>>, ids: readonly string[]) =>
  expectAnswer(answer, (held) => ids.every((id) => (held.get(id) ?? null) !== null));

/** `answer`, or an `err` where `probe` then finds no row, for a store that answers alike whether or not it wrote. */
export async function expectWritten<T>(
  answer: Promise<Result<T, unknown>>,
  { unmeasured }: SeededRun,
  probe: { readonly text: string; readonly params: readonly unknown[] },
): Promise<Result<T, unknown>> {
  const settled = await answer;
  if (!settled.ok) return settled;
  const row = await unmeasured
    .prepare(probe.text)
    .bind(...probe.params)
    .first();
  return row === null ? err(`the store wrote nothing that \`${probe.text}\` finds`) : settled;
}
