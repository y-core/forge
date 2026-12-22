import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { MODERN_CSS_RULES } from "../../lint/modern-css-rules";
import { gateFixtureRoot } from "./gate.fixture";
import { checkModernCss } from "./modern-css";
import type { ModernCssCheckOptions } from "./types";
import type { DeferredFinding } from "./types";

const fixedRules = Object.keys(MODERN_CSS_RULES).length;

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixtureRoot = (files: Record<string, string>): string => {
  const root = gateFixtureRoot(files, "forge-modern-css-check-");
  roots.push(root);
  return root;
};

function run(root: string, extra: Partial<ModernCssCheckOptions> = {}) {
  return checkModernCss({ root, sources: ["src/ui"], deferred: [], ...extra });
}

const messages = (root: string, extra: Partial<ModernCssCheckOptions> = {}) =>
  run(root, extra).findings.map((finding) => (finding.rule === undefined ? finding.message : `[${finding.rule}] ${finding.message}`));

const addLayer = (css: string): string => `${css}@layer base;\n`;

describe("checkModernCss() — the tree it walks", () => {
  it("passes a tree that violates nothing", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  aspect-ratio: 16 / 9;\n}\n") });
    const result = run(root);

    expect(result.ok).toBe(true);
    expect(result.summary).toBe(`1 files scanned against ${fixedRules} rules, 0 deferred.`);
  });

  it("fails rather than passing vacuously when the sources match no file", () => {
    const root = fixtureRoot({ "README.md": "# nothing to scan\n" });
    const result = run(root);

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src/ui` matched no stylesheet or source — refusing to report a green modern-CSS gate that scanned nothing",
    ]);
  });

  it("fails on a `sources` entry naming nothing, even beside one that finds files", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  color: red;\n}\n") });

    expect(run(root, { sources: ["src/ui", "src/uii"] }).ok).toBe(false);
    expect(messages(root, { sources: ["src/ui", "src/uii"] })).toEqual(["`sources` entry `src/uii` names no file or directory under the root"]);
  });

  it("skips a subtree a `!` entry excludes", () => {
    const root = fixtureRoot({
      "src/ui/design/sample.css": addLayer(".a {\n  margin-left: 1rem;\n}\n"),
      "src/ui/a.css": addLayer(".b {\n  color: red;\n}\n"),
    });

    expect(messages(root, { sources: ["src/ui", "!src/ui/design"] })).toEqual([]);
  });

  it("scans the excluded subtree when nothing excludes it", () => {
    const root = fixtureRoot({ "src/ui/design/sample.css": addLayer(".a {\n  margin-left: 1rem;\n}\n") });

    expect(messages(root)).toEqual([`[forge-ui-platform-logical-spacing] physical property \`margin-left\` — use \`margin-inline-start\``]);
  });

  it("reads neither a test file nor a browser file", () => {
    const root = fixtureRoot({
      "src/ui/a.test.tsx": 'const cls = "flex items-center pr-4";\n',
      "src/ui/a.browser.ts": 'const cls = "flex items-center pr-4";\n',
      "src/ui/a.css": addLayer(".b {\n  color: red;\n}\n"),
    });

    expect(run(root).summary).toBe(`1 files scanned against ${fixedRules} rules, 0 deferred.`);
  });

  it("reads no fixture, which ships in no tarball", () => {
    const root = fixtureRoot({
      "src/ui/a.fixture.tsx": 'const cls = "flex items-center pr-4";\n',
      "src/ui/a.css": addLayer(".b {\n  color: red;\n}\n"),
    });

    expect(run(root).summary).toBe(`1 files scanned against ${fixedRules} rules, 0 deferred.`);
  });

  it("reports the file and 1-indexed line of each violation", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(run(root).findings).toEqual([
      {
        level: "fail",
        file: "src/ui/a.css",
        line: 2,
        message: "`z-index: -1` escapes the parent's paint order — create a stacking context with `isolation: isolate`",
        rule: "forge-ui-platform-isolation",
      },
    ]);
  });

  it("honors a suppression comment in the scanned file", () => {
    const root = fixtureRoot({
      "src/ui/a.css": addLayer(".a {\n  /* modern-css-allow: forge-ui-platform-isolation — behind an ancestor on purpose */\n  z-index: -1;\n}\n"),
    });

    expect(messages(root)).toEqual([]);
  });
});

describe("checkModernCss() — a cross-document navigation", () => {
  const NAVIGATE = 'export function go(win: Window): void {\n  win.location.replace("/next");\n}\n';
  const WARNING = `[forge-ui-platform-view-transition] a cross-document navigation with no \`@view-transition { navigation: auto; }\` in the stylesheets — opt the navigation into a view transition in CSS`;

  it("raises no warning when the app stylesheet opts into a view transition", () => {
    const root = fixtureRoot({ "src/ui/main.ts": NAVIGATE, "src/ui/app.css": addLayer("@view-transition {\n  navigation: auto;\n}\n") });

    expect(messages(root)).toEqual([]);
  });

  it("warns on the navigation when no stylesheet opts in", () => {
    const root = fixtureRoot({ "src/ui/main.ts": NAVIGATE, "src/ui/app.css": addLayer(".a {\n  color: red;\n}\n") });

    expect([run(root).ok, messages(root)]).toEqual([true, [WARNING]]);
  });

  it("still warns when the file holds the bare string `startViewTransition` beside the navigation", () => {
    const root = fixtureRoot({
      "src/ui/main.ts": `const api = "startViewTransition";\n${NAVIGATE}`,
      "src/ui/app.css": addLayer(".a {\n  color: red;\n}\n"),
    });

    expect(messages(root)).toEqual([WARNING]);
  });
});

describe("checkModernCss() — the deferral list", () => {
  const deferral: DeferredFinding = { path: "src/ui/a.css", ruleId: "forge-ui-platform-isolation", owner: "task-1" };

  it("filters a violation the list defers and counts it in the summary", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });
    const result = run(root, { deferred: [deferral] });

    expect(result.ok).toBe(true);
    expect(result.summary).toBe(`1 files scanned against ${fixedRules} rules, 1 deferred.`);
  });

  it("defers every file under a directory prefix", () => {
    const root = fixtureRoot({ "src/ui/core/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(messages(root, { deferred: [{ path: "src/ui/core", ruleId: "forge-ui-platform-isolation", owner: "task-1" }] })).toEqual([]);
  });

  it("defers an adoption rule on a sheet that violates it, and counts it rather than calling the entry stale", () => {
    const root = fixtureRoot({ "src/ui/a.css": ".a {\n  color: red;\n}\n" });
    const result = run(root, { deferred: [{ path: "src/ui/a.css", ruleId: "forge-ui-platform-layer", owner: "task-1" }] });

    expect([result.ok, result.findings, result.summary]).toEqual([true, [], `1 files scanned against ${fixedRules} rules, 1 deferred.`]);
  });

  it("defers only the rule it names", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n  margin-left: 1rem;\n}\n") });

    expect(messages(root, { deferred: [deferral] })).toEqual([
      `[forge-ui-platform-logical-spacing] physical property \`margin-left\` — use \`margin-inline-start\``,
    ]);
  });

  it("refuses an entry whose file no longer violates the rule", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  isolation: isolate;\n}\n") });

    expect(messages(root, { deferred: [deferral] })).toEqual([
      "`src/ui/a.css` defers `forge-ui-platform-isolation`, which it no longer violates — delete the entry, the list only shrinks",
    ]);
  });

  it("refuses an entry naming a path the scan never reaches", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(messages(root, { deferred: [{ path: "src/ui/gone.css", ruleId: "forge-ui-platform-isolation", owner: "task-1" }] })).toEqual([
      `[forge-ui-platform-isolation] \`z-index: -1\` escapes the parent's paint order — create a stacking context with \`isolation: isolate\``,
      "`src/ui/gone.css` defers `forge-ui-platform-isolation`, which it no longer violates — delete the entry, the list only shrinks",
    ]);
  });

  it("refuses an entry that repeats a path and rule already listed", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(messages(root, { deferred: [deferral, { ...deferral, owner: "task-2" }] })).toEqual([
      "`src/ui/a.css` defers `forge-ui-platform-isolation` twice — delete the duplicate entry",
    ]);
  });

  it("defers nothing when no list is given", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(checkModernCss({ root, sources: ["src/ui"] }).summary).toBe(`1 files scanned against ${fixedRules} rules, 0 deferred.`);
  });

  it("refuses an entry with no owner", () => {
    const root = fixtureRoot({ "src/ui/a.css": addLayer(".a {\n  z-index: -1;\n}\n") });

    expect(messages(root, { deferred: [{ ...deferral, owner: "  " }] })).toEqual([
      `[forge-ui-platform-isolation] \`z-index: -1\` escapes the parent's paint order — create a stacking context with \`isolation: isolate\``,
      "`src/ui/a.css` defers `forge-ui-platform-isolation` with no owner — a deferral names the task that closes it",
    ]);
  });

  it("does not let a deferral suppress a violation a suppression comment already covers", () => {
    const root = fixtureRoot({
      "src/ui/a.css": addLayer(".a {\n  /* modern-css-allow: forge-ui-platform-isolation — behind an ancestor on purpose */\n  z-index: -1;\n}\n"),
    });

    expect(messages(root, { deferred: [deferral] })).toEqual([
      "`src/ui/a.css` defers `forge-ui-platform-isolation`, which it no longer violates — delete the entry, the list only shrinks",
    ]);
  });
});
