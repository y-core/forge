import { createD1Client } from "../../../storage/db/client";
import type { D1Client } from "../../../storage/db/types";
import { nullLogger } from "../../../testing/context";
import { createFakeD1 } from "../../../testing/fakes";
import type { FakeD1Options } from "../../../testing/types";
import { AuthStoreError } from "../../errors";

/** The fake binding a store under test runs on, recording every statement it is handed. @internal */
export type FakeStoreDb = ReturnType<typeof createFakeD1>;

/** A client over `createFakeD1` answering `rows` to every read, beside the fake that records its calls. @internal */
export function createFakeStoreClient(
  rows: (sql: string, params: unknown[]) => unknown[] = () => [],
  options?: FakeD1Options,
): [D1Client, FakeStoreDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

/** A client whose every statement fails as a lost D1 connection. @internal */
export function createFakeFailingStoreClient(): D1Client {
  return createFakeStoreClient(undefined, { failOn: () => new Error("D1_ERROR: network connection lost") })[0];
}

/** The code and operation of a failed store result, or `null` where it succeeded or failed otherwise. @internal */
export function storeFailureOf(result: { ok: boolean; error?: unknown }): [string, string] | null {
  if (result.ok || !(result.error instanceof AuthStoreError)) return null;
  return [result.error.code, result.error.operation];
}

/** Each recorded statement's text with its whitespace collapsed. @internal */
export function statementsOf(db: FakeStoreDb): string[] {
  return db.calls.map((call) => call.sql.replace(/\s+/g, " ").trim());
}
