import { describe, expect, it } from "bun:test";

import { createTypecheckStep } from "../builders";
import type { CommandStep } from "../types";
import { checkNoBuild } from "./no-build";

const row = (label: string, cmd: readonly [string, ...string[]]): CommandStep => ({ label, cmd, tail: 20 });

describe("checkNoBuild()", () => {
  it("passes a table whose rows check the source and build nothing", () => {
    expect(checkNoBuild([createTypecheckStep(), row("lint", ["oxlint", "src"])])).toEqual({
      ok: true,
      findings: [],
      summary: "2 rows, none of them a build",
    });
  });

  it("fails a row a builder returns as well as one written out, whatever argument names the build", () => {
    const built: CommandStep = { ...createTypecheckStep(), cmd: ["tsc", "-p", "tsconfig.build.json"] };
    const result = checkNoBuild([built, row("bundle", ["bun", "x", "esbuild", "src/mod.ts"]), row("assets", ["bun", "run", "build:assets"])]);

    expect(result.findings.map((finding) => [finding.message, finding.rule])).toEqual([
      ["row `typecheck` runs `tsc` — the library is consumed as raw TypeScript, so no gate step builds it", "forge-gate-no-build-step"],
      ["row `bundle` runs `esbuild` — the library is consumed as raw TypeScript, so no gate step builds it", "forge-gate-no-build-step"],
      ["row `assets` runs `build:assets` — the library is consumed as raw TypeScript, so no gate step builds it", "forge-gate-no-build-step"],
    ]);
  });

  const hidden: readonly [string, CommandStep, string][] = [
    ["by its path", row("a", ["./node_modules/.bin/tsc"]), "./node_modules/.bin/tsc"],
    ["by the path of its script", row("a", ["bun", "node_modules/vite/bin/vite.js"]), "node_modules/vite/bin/vite.js"],
    ["at a version", row("a", ["bunx", "esbuild@0.25", "src/mod.ts"]), "esbuild@0.25"],
    ["inside a shell string", row("a", ["sh", "-c", "echo x && tsc -p ."]), "tsc"],
    ["in its fixer", { ...row("a", ["oxlint"]), fix: ["bun", "run", "build"] }, "build"],
  ];
  for (const [how, step, tool] of hidden) {
    it(`fails a row that runs a build ${how}`, () => {
      expect(checkNoBuild([step]).findings.map((finding) => finding.message)).toEqual([
        `row \`a\` runs \`${tool}\` — the library is consumed as raw TypeScript, so no gate step builds it`,
      ]);
    });
  }

  it("passes a row that only names a directory or a word a build tool shares", () => {
    expect(checkNoBuild([row("a", ["oxlint", "src/vite", "src/build"]), row("b", ["sh", "-c", "echo rebuild"])]).findings).toEqual([]);
  });

  it("refuses a table with no row, which it would judge by judging nothing", () => {
    expect(checkNoBuild([]).findings.map((finding) => finding.message)).toEqual([
      "the step table holds no row — refusing to report a green no-build gate that judged nothing",
    ]);
  });

  it("reads a check row as building nothing, since it runs no command", () => {
    expect(checkNoBuild([{ label: "validate-x", run: () => ({ ok: true, findings: [], summary: "" }) }]).ok).toBe(true);
  });
});
