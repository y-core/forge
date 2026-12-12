import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openTestD1, testD1Config } from "./open";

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
