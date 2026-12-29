import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ok } from "../../result/result";
import type { D1Queryable } from "../../storage/db/types";
import { openBunD1 } from "./bun";
import type * as D1Module from "./mod";
import { explainPlan, hasTableScan, hasIndexLookup } from "./mod";
import type { TestD1 } from "./types";

let root: string;
let db: TestD1;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-d1-node-bundle-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(
    join(root, "migrations", "1_posts.sql"),
    "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT);\nCREATE INDEX posts_user ON posts (user_id);",
  );
  db = await openBunD1({ root, migrations: "migrations" });
});

afterAll(async () => {
  await db.dispose();
  rmSync(root, { recursive: true, force: true });
});

async function bundled(): Promise<typeof D1Module> {
  return (await import(new URL("./mod.node.mjs", import.meta.url).href)) as typeof D1Module;
}

describe("the node bundle of testing/d1", () => {
  it("plans a query as the source's explainPlan does: through the index for a keyed read, by a scan for an unkeyed one", async () => {
    const node = await bundled();
    const verdicts = async (explain: typeof explainPlan) => {
      const keyed = await explain(db, "SELECT id FROM posts WHERE user_id = ?", [7]);
      const unkeyed = await explain(db, "SELECT id FROM posts WHERE title = ?", ["a"]);
      return { keyed: hasIndexLookup(keyed, "posts_user"), unkeyed: hasTableScan(unkeyed, "posts"), plans: [keyed, unkeyed] };
    };
    const fromSource = await verdicts(explainPlan);
    const fromBundle = await verdicts(node.explainPlan);
    expect([fromBundle.keyed, fromBundle.unkeyed, fromBundle.plans]).toEqual([true, true, fromSource.plans]);
  });

  it("measures an operation's budget as the source does: a keyed read passes, an unkeyed one is named a scan", async () => {
    const reads = (name: string, text: string) => ({ name, run: async (at: { db: D1Queryable }) => ok(await at.db.prepare(text).bind(7).all()) });
    const verdict = await (
      await bundled()
    ).measureQueryBudgets({
      maxBytes: 1_000,
      operations: [reads("keyed", "SELECT id FROM posts WHERE user_id = ?"), reads("unkeyed", "SELECT id FROM posts WHERE title = ?")],
      seed: async () => {},
      open: () => openBunD1({ root, migrations: "migrations" }),
    });
    expect(verdict).toEqual(["unkeyed — scan:posts: SCAN posts — in: SELECT id FROM posts WHERE title = ?"]);
  });
});
