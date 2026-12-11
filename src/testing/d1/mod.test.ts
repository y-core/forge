import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openTestD1, hasTableScan, testD1Config, hasIndexLookup } from "./mod";
import type { PlanStep } from "./types";

describe("testD1Config()", () => {
  it("declares one DB binding and no Worker entry", () => {
    const config = JSON.parse(testD1Config()) as { main?: string; d1_databases: { binding: string }[] };
    expect([config.main, config.d1_databases.map((entry) => entry.binding)]).toEqual([undefined, ["DB"]]);
  });
});

describe("openTestD1() refusals", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "forge-d1-test-"));
    mkdirSync(join(root, "migrations"));
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config/numeric.ts"), "export const dbConfig = { migrations: 42 };");
    writeFileSync(join(root, "config/default-only.ts"), 'export default { migrations: "migrations" };');
    writeFileSync(join(root, "config/scoped.ts"), 'export const dbConfig = { migrations: "@nope/pkg/migrations" };');
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("refuses a missing migrations directory by its path", async () => {
    await expect(openTestD1({ root, migrations: "nowhere" })).rejects.toThrow(`no migrations directory at ${join(root, "nowhere")}`);
  });

  it("refuses a host config path that does not exist", async () => {
    await expect(openTestD1({ root, hostConfig: "config/missing.ts" })).rejects.toThrow(
      "No db host config at `config/missing.ts` — `hostConfig` names a module that does not exist.",
    );
  });

  it("refuses a host config whose migrations is not a string, by field", async () => {
    await expect(openTestD1({ root, hostConfig: "config/numeric.ts" })).rejects.toThrow("config/numeric.ts: migrations: Invalid type");
  });

  it("refuses a host config that still exports a default rather than reading the default directory", async () => {
    await expect(openTestD1({ root, hostConfig: "config/default-only.ts" })).rejects.toThrow(
      "`config/default-only.ts` has no `dbConfig` export — a db host config module must export the value it holds as `dbConfig`.",
    );
  });

  it("resolves a scoped migrations specifier through installed packages, refusing one none exports", async () => {
    await expect(openTestD1({ root, hostConfig: "config/scoped.ts" })).rejects.toThrow(
      `@nope/pkg/migrations names a module which no package installed under ${root} exports`,
    );
  });
});

const step = (detail: string): PlanStep => ({ id: 2, parent: 0, detail });

describe("hasIndexLookup()", () => {
  it("matches a search and a scan through the named index, covering or not", () => {
    expect(hasIndexLookup([step("SEARCH c USING COVERING INDEX c_p (p=?)")], "c_p")).toBe(true);
    expect(hasIndexLookup([step("SEARCH users USING INDEX users_email (email=?)")], "users_email")).toBe(true);
    expect(hasIndexLookup([step("SCAN posts USING INDEX posts_created")], "posts_created")).toBe(true);
  });

  it("does not match another index whose name the first one prefixes", () => {
    expect(hasIndexLookup([step("SEARCH c USING INDEX c_p_2 (p=?)")], "c_p")).toBe(false);
  });

  it("does not match a full scan or the primary key", () => {
    expect(hasIndexLookup([step("SCAN p"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)")], "c_p")).toBe(false);
  });
});

describe("hasTableScan()", () => {
  it("matches a step that reads every row of the table, by the name the query gives it", () => {
    expect(hasTableScan([step("SCAN p")], "p")).toBe(true);
    // `SELECT * FROM users u` plans as `SCAN u`: the alias is all D1 names.
    expect([hasTableScan([step("SCAN u")], "u"), hasTableScan([step("SCAN u")], "users")]).toEqual([true, false]);
  });

  it("does not match a scan through an index, a search, or another table", () => {
    expect(hasTableScan([step("SCAN p USING INDEX p_name"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)"), step("SCAN posts")], "p")).toBe(
      false,
    );
  });
});

describe("the testing/d1 barrel", () => {
  it("exports no sql tag, so no fragment it mints reaches app code", async () => {
    expect("sql" in (await import("./mod"))).toBe(false);
  });
});
