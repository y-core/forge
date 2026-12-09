import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { checkClassGroups, checkClassGroupsAgainst, FORGE_STATE_RECIPES, writeClassGroups } from "./class-groups";
import { renderClassGroups } from "./class-groups-parse";
import { canonicalizeModuleSource, hasTailwind } from "./design-system";
import type { ClassGroupsCheckOptions, ClassGroupTable } from "./types";

const repoRoot = resolve(import.meta.dir, "../../../..");
const CONFIG: ClassGroupsCheckOptions = {
  root: repoRoot,
  stylesheet: "src/ui/assets/css/tailwind.css",
  table: "src/ui/core/utils/class-groups.ts",
  fixer: "bun run gen:class-groups",
  stateRecipes: FORGE_STATE_RECIPES,
};
const TABLE: ClassGroupTable = { statics: new Map([["block", "display"]]), roots: new Map(), overrides: new Map() };

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(resolve(tmpdir(), "forge-class-groups-"));
  roots.push(dir);
  return dir;
}

function committedModule(edit: (rendered: string) => string, fixer = CONFIG.fixer): string {
  const path = resolve(scratchDir(), "class-groups.ts");
  writeFileSync(path, edit(renderClassGroups(TABLE, { ...CONFIG, fixer })), "utf-8");
  return path;
}

describe("hasTailwind", () => {
  it("finds the optional peer this repository installs", () => {
    expect(hasTailwind()).toBe(true);
  });
});

describe("checkClassGroups and checkClassGroupsAgainst", () => {
  it("passes against the committed table", async () => {
    const result = await checkClassGroups(CONFIG);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toMatch(
      /^src\/ui\/core\/utils\/class-groups\.ts matches the [1-9]\d* static and [1-9]\d* root groups `src\/ui\/assets\/css\/tailwind\.css` compiles to$/,
    );
  });

  it("names the configured fixer when the table is missing", () => {
    const result = checkClassGroupsAgainst({ ...CONFIG, table: resolve(scratchDir(), "absent.ts"), fixer: "forge-app gen groups" }, TABLE);

    expect(result.findings.map((finding) => finding.detail)).toEqual([["run `forge-app gen groups`"]]);
  });

  it("fails when the committed table has been hand-edited", () => {
    const fixer = "forge-app gen groups";
    const table = committedModule((rendered) => rendered.replace('["block", "display"]', '["block", "position"]'), fixer);

    const result = checkClassGroupsAgainst({ ...CONFIG, table, fixer }, TABLE);
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["the committed conflict table no longer matches the design system"]);
    expect(result.findings[0]?.detail).toContain("run `forge-app gen groups` and review the diff before committing it");
  });

  it("counts the static and root groups it compared in its summary", () => {
    const table = committedModule((rendered) => rendered);

    expect(checkClassGroupsAgainst({ ...CONFIG, table }, TABLE).summary).toBe(
      `${table} matches the 1 static and 0 root groups \`src/ui/assets/css/tailwind.css\` compiles to`,
    );
  });

  it("passes a whitespace-only edit, which the `format` step owns rather than this one", () => {
    const table = committedModule((rendered) => rendered.replace("const STATIC_GROUPS", "\n\nconst STATIC_GROUPS"));

    const result = checkClassGroupsAgainst({ ...CONFIG, table }, TABLE);
    expect(result.ok).toBe(true);
  });

  it("fails, rather than throwing, when the table is missing", () => {
    const result = checkClassGroupsAgainst({ ...CONFIG, table: resolve(scratchDir(), "no-such-table.ts") }, TABLE);
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["the generated conflict table is missing"]);
  });
});

describe("writeClassGroups", () => {
  it("writes a module matching the committed table modulo formatting", async () => {
    const table = resolve(scratchDir(), "class-groups.ts");

    await writeClassGroups({ ...CONFIG, table });
    expect(canonicalizeModuleSource(readFileSync(table, "utf-8"))).toBe(
      canonicalizeModuleSource(readFileSync(resolve(repoRoot, CONFIG.table), "utf-8")),
    );
  });
});
