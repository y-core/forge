import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { err, ok } from "../../result/result";
import type { D1Database } from "../../storage/db/types";
import { openBunD1 } from "./bun";
import { explainPlan } from "./plan";
import { defineQueryBudgets, measureQueryBudgets } from "./query-measure";
import type { QueryBudgetDeclaration, QueryOperation, QueryOperationRun, TestD1 } from "./types";

const SIZES = { small: 2, large: 20 } as const;

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-query-measure-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(
    join(root, "migrations", "1_shelf.sql"),
    "CREATE TABLE shelf (id INTEGER PRIMARY KEY, owner INTEGER NOT NULL, name TEXT NOT NULL, prose TEXT NOT NULL);\nCREATE INDEX shelf_owner ON shelf (owner);",
  );
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const open = (): Promise<TestD1> => openBunD1({ root, migrations: "migrations" });

const seed = async (db: D1Database, size: "small" | "large"): Promise<void> => {
  const insert = db.prepare("INSERT INTO shelf (id, owner, name, prose) VALUES (?, 1, ?, 'p')");
  await db.batch(Array.from({ length: SIZES[size] }, (_, at) => insert.bind(at + 1, `n${at + 1}`)));
};

const reads = (name: string, text: string, params: readonly unknown[] = [], over: Partial<QueryOperation> = {}): QueryOperation => ({
  name,
  run: async ({ db }) =>
    ok(
      await db
        .prepare(text)
        .bind(...params)
        .all(),
    ),
  ...over,
});

const measured = (operations: readonly QueryOperation[], over: Partial<QueryBudgetDeclaration> = {}): Promise<string[]> =>
  measureQueryBudgets({ maxBytes: 10_000, operations, seed, open, ...over });

const KEYED = "SELECT name FROM shelf WHERE id = ?";
const COUNTED = "SELECT count(*) AS n FROM shelf";
const COUNT_SCAN = `scan:shelf: SCAN shelf USING COVERING INDEX shelf_owner — in: ${COUNTED}`;

describe("defineQueryBudgets()", () => {
  it("answers the declaration it was given", () => {
    const declaration: QueryBudgetDeclaration = { maxBytes: 1, operations: [], seed };
    expect(defineQueryBudgets(declaration)).toBe(declaration);
  });
});

describe("measureQueryBudgets() — the runs", () => {
  const logged = () => {
    const log: string[] = [];
    const over: Partial<QueryBudgetDeclaration> = {
      seed: async (db, size) => {
        log.push(`seed ${size}`);
        await seed(db, size);
      },
      open: async () => {
        const d1 = await open();
        log.push("open");
        return {
          ...d1,
          reset: async () => {
            log.push("reset");
            await d1.reset();
          },
          dispose: async () => {
            log.push("dispose");
            await d1.dispose();
          },
        };
      },
    };
    const run = async ({ db, size, items }: QueryOperationRun) => {
      const { results } = await db.prepare("SELECT count(*) AS n FROM shelf WHERE owner = 1").all<{ n: number }>();
      log.push(`run ${size} ${items} over ${results[0]?.n}`);
      return ok(null);
    };
    return { log, over, run };
  };

  it("resets and seeds before each run, small then large, with no item for an operation that declares none", async () => {
    const { log, over, run } = logged();

    expect(await measured([{ name: "count", run }], over)).toEqual([]);
    expect(log).toEqual(["open", "reset", "seed small", "run small 0 over 2", "reset", "seed large", "run large 0 over 20", "dispose"]);
  });

  it("adds a large run of many items where the operation declares them, on the one database it opened", async () => {
    const { log, over, run } = logged();

    expect(
      await measured(
        [
          { name: "first", items: { few: 2, many: 5 }, run },
          { name: "second", run },
        ],
        over,
      ),
    ).toEqual([]);
    expect(log.filter((line) => /^(?:open|run|dispose)/.test(line))).toEqual([
      "open",
      "run small 2 over 2",
      "run large 2 over 20",
      "run large 5 over 20",
      "run small 0 over 2",
      "run large 0 over 20",
      "dispose",
    ]);
  });

  it("undoes what one run wrote before the next, so a fixed key inserts in every run", async () => {
    const insert = reads("insert", "INSERT INTO shelf (id, owner, name, prose) VALUES (?, 2, 'n', 'p')", [1_000]);
    expect(await measured([insert])).toEqual([]);
  });
});

describe("measureQueryBudgets() — the verdict", () => {
  it("passes a flat keyed read with no budget at all, counting none of the seed's own calls", async () => {
    expect(await measured([reads("byId", KEYED, [1])])).toEqual([]);
  });

  it("fails a scan by the plan the database gives the statement, and passes it once declared", async () => {
    expect(await measured([reads("count", COUNTED)])).toEqual([`count — ${COUNT_SCAN}`]);
    expect(await measured([reads("count", COUNTED, [], { budget: { allow: { "scan:shelf": "declared" } } })])).toEqual([]);
  });

  it("passes a first page under a LIMIT, whose plan is a scan", async () => {
    const page = "SELECT id, name FROM shelf ORDER BY id LIMIT 2";
    const d1 = await open();
    const plan = await explainPlan(d1, page);
    await d1.dispose();

    expect([plan.map(({ detail }) => detail), await measured([reads("page", page)])]).toEqual([["SCAN shelf"], []]);
  });

  it("fails writes that grow with the rows, until they are capped", async () => {
    const text = "UPDATE shelf SET name = 'x' WHERE owner = 1";
    expect(await measured([reads("rename", text)])).toEqual([
      "rename — rows-written: 2 rows written became 20 with more rows stored — declare `maxRowsWritten`",
    ]);
    expect(await measured([reads("rename", text, [], { budget: { maxRowsWritten: 20 } })])).toEqual([]);
  });

  it("fails an N+1 whose parent holds a small LIMIT, though its calls never grow", async () => {
    const parents: QueryOperation = {
      name: "page",
      run: async ({ db }) => {
        const { results } = await db.prepare("SELECT id FROM shelf WHERE owner = 1 ORDER BY id LIMIT 2").all<{ id: number }>();
        for (const { id } of results) await db.prepare(KEYED).bind(id).all();
        return ok(results);
      },
    };
    expect(await measured([parents])).toEqual([`page — repeat: sent in 2 calls of one run — in: ${KEYED}`]);
  });

  it("fails a fixed run of one statement, though nothing about it grows", async () => {
    const fixed: QueryOperation = {
      name: "fixed",
      run: async ({ db }) => {
        for (let at = 0; at < 30; at += 1) await db.prepare("SELECT 1 AS n").all();
        return ok(null);
      },
    };
    expect(await measured([fixed])).toEqual(["fixed — repeat: sent in 30 calls of one run — in: SELECT 1 AS n"]);
  });

  it("fails a batch whose rows read grow with its items, and none of its calls", async () => {
    const many: QueryOperation = {
      name: "many",
      items: { few: 2, many: 5 },
      run: async ({ db, items }) => ok(await db.batch(Array.from({ length: items }, (_, at) => db.prepare(KEYED).bind(at + 1)))),
    };
    expect(await measured([many])).toEqual(["many — rows-read: 2 rows read became 5 with more items sent — declare `maxRowsRead`"]);
  });

  it.each([
    ["equal to", 2],
    ["below", 1],
  ])("fails an operation whose `many` items is %s its `few`, without running it", async (_label, many) => {
    const sizes: string[] = [];
    const flat: QueryOperation = {
      name: "flat",
      items: { few: 2, many },
      run: async ({ db, size }) => {
        sizes.push(size);
        return ok(await db.prepare(KEYED).bind(1).all());
      },
    };
    expect([await measured([flat]), sizes]).toEqual([
      [`flat — items: \`many\` is ${many} and \`few\` is 2, so no growth with the items can show — raise \`many\``],
      [],
    ]);
  });

  it("holds every operation to the declaration's byte cap and wide columns", async () => {
    const list = reads("list", "SELECT prose FROM shelf WHERE owner = 1 ORDER BY id LIMIT 2");
    expect(await measured([list], { wideColumns: ["prose"] })).toEqual([
      "list — fields:prose: carries `prose` on every row of a list — in: SELECT prose FROM shelf WHERE owner = 1 ORDER BY id LIMIT 2",
    ]);
    // `[{"prose":"p"},{"prose":"p"}]` is 29 bytes.
    expect(await measured([list], { maxBytes: 28 })).toEqual(["list — bytes: returned 29 bytes, over its 28"]);
    expect(await measured([{ ...list, budget: { maxBytes: 29 } }], { maxBytes: 28 })).toEqual([]);
  });

  it("fails an operation that answers without a statement", async () => {
    expect(await measured([{ name: "cached", run: async () => ok(null) }])).toEqual(["cached — silent: a run sent no statement"]);
  });
});

describe("measureQueryBudgets() — an operation it cannot measure", () => {
  const count = reads("count", COUNTED);

  it.each([
    ["an Error", async () => err(new Error("no such shelf")), "no such shelf"],
    ["a value with no message, as JSON", async () => err({ kind: "not-found" }), '{"kind":"not-found"}'],
    [
      "a throw",
      async () => {
        throw new Error("no such shelf");
      },
      "no such shelf",
    ],
  ] as const)("reports %s once, and still judges the next operation", async (_label, run, message) => {
    expect(await measured([{ name: "gone", run }, count])).toEqual([`gone — refused: ${message}`, `count — ${COUNT_SCAN}`]);
  });

  it("reports a refusal the large run alone met, judging none of its statements", async () => {
    const sometimes: QueryOperation = {
      name: "sometimes",
      run: async ({ db, size }) => {
        await db.prepare(COUNTED).all();
        return size === "small" ? ok(null) : err(new Error("too many"));
      },
    };
    expect(await measured([sometimes])).toEqual(["sometimes — refused: too many"]);
  });

  it("fails a declaration of no operation, opening no database", async () => {
    let opened = 0;
    const verdict = await measured([], {
      open: () => {
        opened += 1;
        return open();
      },
    });
    expect([verdict, opened]).toEqual([["the declaration declares no operation"], 0]);
  });

  it("throws what opening the database threw", async () => {
    await expect(measured([count], { open: () => Promise.reject(new Error("no engine")) })).rejects.toThrow("no engine");
  });

  it("throws what the seed threw, the database disposed", async () => {
    let disposed = 0;
    const broken = measured([count], {
      seed: () => Promise.reject(new Error("no such table: box")),
      open: async () => {
        const d1 = await open();
        return {
          ...d1,
          dispose: async () => {
            disposed += 1;
            await d1.dispose();
          },
        };
      },
    });
    await expect(broken).rejects.toThrow("no such table: box");
    expect(disposed).toBe(1);
  });

  it("opens openTestD1 over `root` where the declaration names no database", async () => {
    await expect(measureQueryBudgets({ maxBytes: 1, operations: [count], seed }, { root })).rejects.toThrow(
      `openTestD1: no migrations directory at ${join(root, "config/db/migrations")}`,
    );
  });
});
