import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

import { createFailure } from "../finding";
import { checkCommentBudget, isBudgetedSource, measureHelperSummaries, tightenCommentBudgetBaseline } from "./comment-budget";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixtureRoot = (files: Record<string, string> = {}): string => {
  const root = gateFixtureRoot(files, "forge-comment-budget-");
  roots.push(root);
  return root;
};

const messages = (files: Record<string, string>, licenses: ReadonlyMap<string, string> = new Map()): string[] =>
  checkCommentBudget({ root: fixtureRoot(files), sources: ["src"], licenses }).findings.map((finding) => finding.message);

const LICENSE = "// Adapted from upstream (MIT, Copyright (c) upstream)\n// itself after another (ISC)\n// https://example.test/upstream\n";

describe("isBudgetedSource()", () => {
  it("reads TypeScript, TSX and CSS, a root config file included, and nothing else", () => {
    const names = ["playwright.config.ts", "src/ui/core/button.tsx", "src/ui/assets/css/forge-ui.css", "README.md", "src/x.mjs", "a.json"];

    expect(names.filter(isBudgetedSource)).toEqual(["playwright.config.ts", "src/ui/core/button.tsx", "src/ui/assets/css/forge-ui.css"]);
  });
});

describe("checkCommentBudget()", () => {
  it("passes a tree whose every comment is inside the budget", () => {
    expect(messages({ "src/a.ts": "/** Adds one to a number. @public */\nexport const add = (n: number): number => n + 1;\n" })).toEqual([]);
  });

  it("reports a file's findings against that file, at the line the comment opens on", () => {
    const result = checkCommentBudget({
      root: fixtureRoot({ "src/ui/a.tsx": "const a = 1;\n/** One.\n *  Two. */\nexport default a;\n" }),
      sources: ["src"],
    });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["src/ui/a.tsx", 2, "TSDoc spans 2 lines — the comment budget permits one"],
    ]);
  });

  it("fails a tree holding TSDoc on a non-exported declaration, in source and in a test", () => {
    const root = fixtureRoot({
      "src/a.ts": "/** Adds one. */\nconst add = 1;\nexport default 2;\n",
      "src/a.test.ts": "/** A seed. */\nfunction seed(): void {}\n",
    });

    expect(checkCommentBudget({ root, sources: ["src"] }).findings.map((finding) => [finding.file, finding.line, finding.rule])).toEqual([
      ["src/a.test.ts", 1, "code-rules-comment-budget"],
      ["src/a.ts", 1, "code-rules-comment-budget"],
    ]);
  });

  it("walks `.ts` and `.tsx` alike, and honors a `!`-prefixed exclusion", () => {
    const root = fixtureRoot({ "src/a.ts": "/** One.\n */\nexport const a = 1;\n", "src/vendor/b.tsx": "/** Two.\n */\nexport const b = 2;\n" });

    expect(checkCommentBudget({ root, sources: ["src", "!src/vendor"] }).findings.map((finding) => finding.file)).toEqual(["src/a.ts"]);
  });

  it("walks `.css` beside `.ts`, holding a stylesheet comment to the inline-why cap", () => {
    const root = fixtureRoot({ "src/a.ts": "export const a = 1;\n", "src/b.css": "/* one\n   two\n   three */\n.b { color: red; }\n" });

    expect(checkCommentBudget({ root, sources: ["src"] }).findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["src/b.css", 1, "inline why spans 3 lines — the comment budget caps one at two"],
    ]);
  });

  it("waives the leading run of a listed license header", () => {
    expect(messages({ "src/a.ts": `${LICENSE}export const a = 1;\n` }, new Map([["src/a.ts", "upstream (MIT)"]]))).toEqual([]);
  });

  it("fails a listing that names no walked file — the list only shrinks", () => {
    expect(messages({ "src/a.ts": "export const a = 1;\n" }, new Map([["src/gone.ts", "upstream (MIT)"]]))).toEqual([
      "`src/gone.ts` is listed as carrying a license notice but is not a file the check walks — delete the entry",
    ]);
  });

  it("fails a listing with no attribution, because the attribution is what the allowance buys", () => {
    expect(messages({ "src/a.ts": `${LICENSE}export const a = 1;\n` }, new Map([["src/a.ts", "  "]]))).toEqual([
      "`src/a.ts` is listed as carrying a license notice with no attribution — name the upstream, or cut the header",
      "3 comment lines in one run — the comment budget caps an inline why at two",
    ]);
  });
});

describe("checkCommentBudget() — coverTracked", () => {
  const repo = (files: Record<string, string>): string => {
    const root = fixtureRoot(files);
    spawnSync("git", ["init", "-q"], { cwd: root });
    return root;
  };

  it("fails a work-tree source outside `sources`, and passes once every one is scanned", () => {
    const root = repo({ "src/a.ts": "export const a = 1;\n", "scripts/b.ts": "export const b = 1;\n", "README.md": "# r\n" });

    expect(checkCommentBudget({ root, sources: ["src"], coverTracked: true }).findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["scripts/b.ts", "is outside the comment budget's sources, so nothing reads its comments — add its tree to `sources`"],
    ]);
    expect(checkCommentBudget({ root, sources: ["src", "scripts"], coverTracked: true }).findings).toEqual([]);
  });

  it("fails rather than passing when the root is no git checkout", () => {
    const root = fixtureRoot({ "src/a.ts": "export const a = 1;\n" });

    expect(checkCommentBudget({ root, sources: ["src"], coverTracked: true }).findings.map((finding) => finding.message)).toEqual([
      "could not list the git work tree — `coverTracked` needs a checkout to hold the sources against",
    ]);
  });
});

describe("checkCommentBudget() — the vacuity refusal", () => {
  it("refuses a walk that matched no source, rather than reporting a green gate over nothing", () => {
    const result = checkCommentBudget({ root: fixtureRoot(), sources: ["src"] });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("`src` matched no source — refusing to report a green comment-budget gate that scanned nothing"),
    ]);
    expect(result.summary).toBe("");
  });

  it("fails on a `sources` entry naming nothing, even beside one that finds files", () => {
    const result = checkCommentBudget({ root: fixtureRoot({ "src/a.ts": "export const a = 1;\n" }), sources: ["src", "srcc"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `srcc` names no file or directory under the root"]);
  });
});

const HELPERS = "// Parses it.\nfunction parse(): void {}\n// Checks it.\nfunction check(): void {}\n";

describe("checkCommentBudget() — the helper-summary baseline", () => {
  const baselined = (counts: Record<string, number>): string =>
    fixtureRoot({ "src/a.ts": HELPERS, "config/baseline.json": JSON.stringify({ helperSummaries: counts }) });
  const judged = (root: string): string[] =>
    checkCommentBudget({ root, sources: ["src"], baseline: "config/baseline.json" }).findings.map((finding) => finding.message);

  it("passes a file holding no more helper summaries than its entry", () => {
    expect(judged(baselined({ "src/a.ts": 2 }))).toEqual([]);
    expect(judged(baselined({ "src/a.ts": 3 }))).toEqual([]);
  });

  it("fails every helper summary in a file that carries more than its entry", () => {
    expect(judged(baselined({ "src/a.ts": 1 }))).toHaveLength(2);
    expect(judged(baselined({}))).toHaveLength(2);
  });

  it("holds only helper summaries to the baseline, never another finding", () => {
    const root = fixtureRoot({
      "src/a.ts": "// one\n// two\n// three\nconst a = 1;\n",
      "config/baseline.json": '{"helperSummaries":{"src/a.ts":3}}',
    });

    expect(judged(root)).toEqual(["3 comment lines in one run — the comment budget caps an inline why at two"]);
  });

  it("fails when the named baseline is absent or malformed", () => {
    expect(judged(fixtureRoot({ "src/a.ts": HELPERS }))).toEqual([
      "no comment-budget baseline — run the `validate-comment-budget` fixer to write one",
    ]);
    expect(judged(fixtureRoot({ "src/a.ts": HELPERS, "config/baseline.json": '{"helperSummaries":{"src/a.ts":0}}' }))).toEqual([
      "config/baseline.json gives `src/a.ts` a count that is not a positive integer — repair it by hand, since the fixer never overwrites one",
    ]);
  });
});

describe("tightenCommentBudgetBaseline()", () => {
  it("writes the measured counts, dropping a file that reached zero", () => {
    expect(
      tightenCommentBudgetBaseline(
        new Map([
          ["src/a.ts", 3],
          ["src/b.ts", 1],
        ]),
        new Map([["src/a.ts", 2]]),
      ),
    ).toEqual({ text: '{\n  "helperSummaries": {\n    "src/a.ts": 2\n  }\n}\n', risen: [] });
  });

  it("keeps a risen file at its current entry and names it, while lowering the rest", () => {
    const current = new Map([
      ["src/a.ts", 1],
      ["src/b.ts", 4],
    ]);
    const measured = new Map([
      ["src/a.ts", 2],
      ["src/b.ts", 3],
      ["src/c.ts", 1],
    ]);

    expect(tightenCommentBudgetBaseline(current, measured)).toEqual({
      text: '{\n  "helperSummaries": {\n    "src/a.ts": 1,\n    "src/b.ts": 3\n  }\n}\n',
      risen: ["src/a.ts", "src/c.ts"],
    });
  });

  it("takes every measured count as the first baseline", () => {
    expect(tightenCommentBudgetBaseline(undefined, new Map([["src/a.ts", 2]])).risen).toEqual([]);
  });
});

describe("measureHelperSummaries()", () => {
  it("counts each file's helper summaries, leaving out a file with none", () => {
    const root = fixtureRoot({ "src/a.ts": HELPERS, "src/b.ts": "export const b = 1;\n" });

    expect([...measureHelperSummaries({ root, sources: ["src"] })]).toEqual([["src/a.ts", 2]]);
  });
});
