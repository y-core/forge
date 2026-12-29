import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { checkQueryBudget } from "./query-budget";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const DEFAULT_MODULE = "tests/query-budget.ts";
const bunD1 = resolve(import.meta.dir, "../../../testing/d1/bun.ts");

const KEYED = `{ name: "byId", run: async ({ db }) => ({ ok: true, data: await db.prepare("SELECT name FROM shelf WHERE id = ?").bind(1).all() }) }`;
const COUNT = `{ name: "count", run: async ({ db }) => ({ ok: true, data: await db.prepare("SELECT count(*) AS n FROM shelf").all() }) }`;
const GONE = `{ name: "gone", run: async () => ({ ok: false, error: new Error("no such shelf") }) }`;

const OPEN = 'open: () => openBunD1({ root: process.cwd(), migrations: new URL("../migrations", import.meta.url).pathname }),';
const SEED = "seed: async () => {},";

const declaring = (operations: readonly string[], members: readonly string[] = [SEED, OPEN]): string => `import process from "node:process";
import { openBunD1 } from ${JSON.stringify(bunD1)};
export const queryBudgets = { maxBytes: 1_000, operations: [${operations.join(", ")}], ${members.join(" ")} };
`;

function root(files: Record<string, string>): string {
  const dir = gateFixtureRoot(
    { "migrations/1_shelf.sql": "CREATE TABLE shelf (id INTEGER PRIMARY KEY, name TEXT);\n", ...files },
    "forge-query-budget-",
  );
  roots.push(dir);
  return dir;
}

const failure = (message: string, file = DEFAULT_MODULE) => ({ level: "fail", file, message });

describe("checkQueryBudget()", () => {
  it("passes a declaration whose every operation holds, counting them", async () => {
    const result = await checkQueryBudget({ root: root({ [DEFAULT_MODULE]: declaring([KEYED, KEYED.replace("byId", "again")]) }) });
    expect(result).toEqual({ ok: true, findings: [], summary: "all 2 operations `tests/query-budget.ts` declares hold their query budget" });
  });

  it("fails with one finding per violation, each on the module", async () => {
    const result = await checkQueryBudget({ root: root({ [DEFAULT_MODULE]: declaring([COUNT, KEYED, GONE]) }) });
    expect([result.ok, result.findings]).toEqual([
      false,
      [failure("count — scan:shelf: SCAN shelf — in: SELECT count(*) AS n FROM shelf"), failure("gone — refused: no such shelf")],
    ]);
  });

  it("reads the module it is pointed at, and names it", async () => {
    const files = { [DEFAULT_MODULE]: declaring([KEYED]), "scripts/budgets.ts": declaring([GONE]) };
    const result = await checkQueryBudget({ root: root(files), module: "scripts/budgets.ts" });
    expect([result.ok, result.findings]).toEqual([false, [failure("gone — refused: no such shelf", "scripts/budgets.ts")]]);
  });

  it("fails a declaration of no operation", async () => {
    const result = await checkQueryBudget({ root: root({ [DEFAULT_MODULE]: declaring([]) }) });
    expect([result.ok, result.findings]).toEqual([false, [failure("the declaration declares no operation")]]);
  });
});

describe("checkQueryBudget() — a module it cannot measure", () => {
  it.each([DEFAULT_MODULE, "scripts/budgets.ts"])("fails on `%s` where no such module exists, naming the preset's option", async (module) => {
    const result = await checkQueryBudget({ root: root({}), ...(module === DEFAULT_MODULE ? {} : { module }) });
    expect([result.ok, result.findings]).toEqual([
      false,
      [failure(`No query budget declaration at \`${module}\` — \`queryBudget.module\` names a module that does not exist.`, module)],
    ]);
  });

  it.each([
    [
      "that exports no `queryBudgets`",
      "export const budgets = {};\n",
      "`tests/query-budget.ts` has no `queryBudgets` export — a query budget declaration module must export the value it holds as `queryBudgets`.",
    ],
    ["that throws as it loads", 'throw new Error("no binding here");\n', "no binding here"],
    ["whose `open` throws", declaring([KEYED], [SEED, 'open: async () => { throw new Error("no engine"); },']), "no engine"],
    ["whose `seed` throws", declaring([KEYED], ['seed: async () => { throw new Error("no such table: box"); },', OPEN]), "no such table: box"],
  ])("fails on a module %s", async (_label, source, message) => {
    const result = await checkQueryBudget({ root: root({ [DEFAULT_MODULE]: source }) });
    expect([result.ok, result.findings]).toEqual([false, [failure(message)]]);
  });

  it("opens openTestD1 over the gate's root where the declaration names no database", async () => {
    const dir = root({ [DEFAULT_MODULE]: declaring([KEYED], [SEED]) });
    const result = await checkQueryBudget({ root: dir });
    expect([result.ok, result.findings]).toEqual([false, [failure(`openTestD1: no migrations directory at ${join(dir, "config/db/migrations")}`)]]);
  });
});
