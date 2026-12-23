import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { execute } from "../../../src/tooling/cli/execute";
import type { CliIO } from "../../../src/tooling/cli/types";
import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import { checkPatterns } from "../steps";
import { createWardenCommands } from "./commands";

const ALLOW = "warden-allow";

const EXCLUDES = " --glob '!config/rules.config.ts'";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const RULES = `export const rules = [
  { id: "forge-no-todo", statement: "Never leave a TODO.", detectors: [{ kind: "rg", pattern: "TODO", paths: ["src/"], level: "fail" }] },
  {
    id: "forge-env-read",
    statement: "Read config through the schema.",
    detectors: [{ kind: "rg", pattern: "c\\\\.env\\\\.[A-Z]+", paths: ["src/"], level: "warn", triage: "A binding is fine." }],
  },
];
`;

const FILES = {
  "docs/RULES.md": ["## 1. Rules", "", "<!-- rule:forge-no-todo --> Because.", "", "<!-- rule:forge-env-read --> Because too.", ""].join("\n"),
  "config/rules.config.ts": RULES,
  "src/a.ts": "// TODO later\n  const db = c.env.DB;\n  const k = c.env.KEY;\n",
  "src/b.ts": "fine\n",
};

function fixture(files: Record<string, string> = FILES): string {
  const root = gateFixtureRoot(files, "warden-check-cli-");
  roots.push(root);
  return root;
}

async function warden(root: string, ...argv: string[]): Promise<{ out: string; code: number | null }> {
  const out: string[] = [];
  let code: number | null = null;
  const io: CliIO = {
    stdout: (message) => out.push(message),
    stderr: (message) => out.push(message),
    exit: ((status: number) => {
      code = status;
    }) as CliIO["exit"],
  };
  const { log } = console;
  console.log = (...parts: unknown[]) => out.push(parts.join(" "));
  try {
    await execute(createWardenCommands(), [...argv, `--root=${root}`, "--kind=libs"], io);
  } finally {
    console.log = log;
  }
  return { out: out.join("\n"), code };
}

describe("warden check", () => {
  it("prints each rule with hits once — statement, rationale, triage and the rg command — then its hits by level, and exits 1 on a fail-level hit", async () => {
    const { out, code } = await warden(fixture(), "check");

    expect(out.split("\n")).toEqual([
      "[forge-no-todo] fail — Never leave a TODO.",
      "  rationale: project:docs/RULES.md#1",
      `  rg: rg -n -e TODO src/${EXCLUDES}`,
      "  fail src/a.ts:1: // TODO later",
      "[forge-env-read] warn — Read config through the schema.",
      "  rationale: project:docs/RULES.md#1",
      "  triage: A binding is fine.",
      `  rg: rg -n -e 'c\\.env\\.[A-Z]+' src/${EXCLUDES}`,
      "  warn src/a.ts:2: const db = c.env.DB;",
      "  warn src/a.ts:3: const k = c.env.KEY;",
      "3 hit(s), 1 fail-level, across 2 rule(s) over 3 file(s), 0 skipped as binary",
      "Error: 1 fail-level hit(s) — each is a rule the gate holds",
    ]);
    expect(code).toBe(1);
  });

  it("heads a rule whose detectors differ in level with both levels, and prints every rg detector and each hit's own level", async () => {
    const rules = `export const rules = [
  {
    id: "forge-markers",
    statement: "Never leave a marker.",
    detectors: [
      { kind: "rg", pattern: "FIXME", paths: ["src/"], level: "fail" },
      { kind: "rg", pattern: "NOTE", paths: ["src/"], level: "warn" },
    ],
  },
];
`;
    const files = {
      "docs/RULES.md": "## 1. Rules\n\n<!-- rule:forge-markers --> Because.\n",
      "config/rules.config.ts": rules,
      "src/a.ts": "// NOTE one\n// FIXME two\n",
    };

    const { out } = await warden(fixture(files), "check");

    expect(out.split("\n").slice(0, 6)).toEqual([
      "[forge-markers] fail+warn — Never leave a marker.",
      "  rationale: project:docs/RULES.md#1",
      `  rg: rg -n -e FIXME src/${EXCLUDES}`,
      `  rg: rg -n -e NOTE src/${EXCLUDES}`,
      "  fail src/a.ts:2: // FIXME two",
      "  warn src/a.ts:1: // NOTE one",
    ]);
  });

  it("names a file holding a NUL byte as skipped, and exits non-zero though no pattern hit", async () => {
    const { out, code } = await warden(fixture({ ...FILES, "src/a.ts": "clean\n", "src/n.ts": "const nul = '\0';\n" }), "check");

    expect(out.split("\n")).toEqual([
      "[binary] src/n.ts: holds a NUL byte, so no pattern checked it — write the byte as an escape",
      "0 hit(s), 0 fail-level, across 0 rule(s) over 3 file(s), 1 skipped as binary",
      "Error: 1 file(s) no pattern could read — the gate fails each",
    ]);
    expect(code).toBe(1);
  });

  it("prints the report as JSON under --json, narrowed by --rules and --files", async () => {
    const { out, code } = await warden(fixture(), "check", "--json", "--rules=forge-env-read", "--files=src/a.ts");

    expect(code).toBeNull();
    expect(JSON.parse(out)).toEqual({
      findings: [
        { rule: "forge-env-read", level: "warn", file: "src/a.ts", line: 2, match: "const db = c.env.DB;" },
        { rule: "forge-env-read", level: "warn", file: "src/a.ts", line: 3, match: "const k = c.env.KEY;" },
      ],
      rules: [
        { id: "forge-env-read", statement: "Read config through the schema.", rationale: "project:docs/RULES.md#1", triage: "A binding is fine." },
      ],
      scanned: 1,
      skipped: [],
      allowProblems: [],
    });
  });

  it("refuses a register whose marker does not join its rule, naming the marker", async () => {
    const unjoined = {
      ...FILES,
      "docs/RULES.md": ["<!-- rule:forge-no-todo --> Because.", "", "## 1. Rules", "", "<!-- rule:forge-env-read --> Because too.", ""].join("\n"),
    };
    const { out, code } = await warden(fixture(unjoined), "check");

    expect(code).toBe(1);
    expect(out).toContain("docs/RULES.md:1: rule marker `forge-no-todo` sits under no numbered section");
  });

  it("drops a warn hit its marker allows, names each refused marker with what to write, and exits 1", async () => {
    const files = {
      ...FILES,
      "src/a.ts": `const db = c.env.DB; // ${ALLOW} forge-env-read — a binding\nconst k = c.env.KEY; // ${ALLOW} forge-env-read\n`,
    };
    const { out, code } = await warden(fixture(files), "check", "--rules=forge-env-read");

    expect(out.split("\n").slice(-4)).toEqual([
      `  warn src/a.ts:2: const k = c.env.KEY; // ${ALLOW} forge-env-read`,
      "[warden-allow] src/a.ts:2: the `warden-allow forge-env-read` marker states no reason — write `warden-allow forge-env-read — <reason>`",
      "1 hit(s), 0 fail-level, across 1 rule(s) over 2 file(s), 0 skipped as binary",
      "Error: 1 allow marker(s) refused — the gate fails each",
    ]);
    expect(code).toBe(1);
  });

  it("refuses --files with --diff, and an unknown rule id", async () => {
    const root = fixture();
    expect((await warden(root, "check", "--files=src/a.ts", "--diff=HEAD")).out).toBe("Error: name --files or --diff, not both");
    expect((await warden(root, "check", "--rules=forge-ghost")).out).toBe("Error: no registered rule is named `forge-ghost`");
  });
});

describe("checkPatterns() — the warden:check step", () => {
  it("fails each fail-level hit with its statement, rule id and rationale, and warns once per warn rule naming the listing command", () => {
    const result = checkPatterns({ root: fixture(), kind: "libs" });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "Never leave a TODO.",
        file: "src/a.ts",
        line: 1,
        rule: "forge-no-todo",
        detail: ["// TODO later", "rationale: project:docs/RULES.md#1"],
      },
      {
        level: "warn",
        message: "2 hit(s) to triage — `warden check --rules forge-env-read` lists them with the triage",
        rule: "forge-env-read",
        file: "src/a.ts",
        line: 2,
      },
    ]);
  });

  it("fails a marker covering no warn hit, naming its rule", () => {
    const files = { ...FILES, "src/a.ts": `clean // ${ALLOW} forge-env-read — a binding\n` };

    expect(checkPatterns({ root: fixture(files), kind: "libs", trees: [] }).findings).toEqual([
      {
        level: "fail",
        message:
          "the `warden-allow forge-env-read` marker covers no warn-level hit of its rule on its line or, alone on a line, the line below — delete it",
        file: "src/a.ts",
        line: 1,
        rule: "forge-env-read",
      },
    ]);
  });

  it.each([
    ["all", 'all: [{ globs: ["src/**"], reason: "" }]', "`detectorExcludes.all` holds out `src/**` with no reason"],
    ["warn", 'warn: [{ globs: ["src/**"], reason: " " }]', "`detectorExcludes.warn` holds out `src/**` with no reason"],
    [
      "rules",
      'rules: { "forge-no-todo": { globs: ["src/**"], reason: "" } }',
      "`detectorExcludes` holds `forge-no-todo` out of `src/**` with no reason",
    ],
  ])("fails an exclude under `%s` that states no reason", (_, entry, message) => {
    const file = "config/detector-excludes.config.ts";
    const root = fixture({ ...FILES, "src/a.ts": "clean\n", [file]: `export const detectorExcludes = { ${entry} };\n` });

    expect(checkPatterns({ root, kind: "libs", trees: [] }).findings).toEqual([
      { level: "fail", message: `${message} — state why no hit there is a defect`, file },
    ]);
  });

  it("fails each file holding a NUL byte, which no pattern could read", () => {
    const result = checkPatterns({
      root: fixture({ ...FILES, "src/a.ts": "clean\n", "src/n.ts": "const nul = '\0';\n" }),
      kind: "libs",
      trees: [],
    });

    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "holds a NUL byte, so `rg` reads it as binary and no pattern checks it — write the byte as an escape",
        file: "src/n.ts",
      },
    ]);
  });

  it("passes a tree no fail-level pattern matches, summarizing the patterns and files", () => {
    const result = checkPatterns({ root: fixture({ ...FILES, "src/a.ts": "clean\n" }), kind: "libs", trees: [] });

    expect(result).toEqual({ ok: true, findings: [], summary: "2 patterns over 2 files" });
  });

  it("fails a rule whose marker does not join it, rather than dropping the rule from the match", () => {
    const unjoined = {
      ...FILES,
      "docs/RULES.md": ["<!-- rule:forge-no-todo --> Because.", "", "## 1. Rules", "", "<!-- rule:forge-env-read --> Because too.", ""].join("\n"),
    };

    expect(checkPatterns({ root: fixture(unjoined), kind: "libs", trees: [] }).findings).toEqual([
      {
        level: "fail",
        message: "docs/RULES.md:1: rule marker `forge-no-todo` sits under no numbered section, so the rule has no rationale to cite",
      },
    ]);
  });

  it("runs a canon tree's rules only in a repository of that kind", () => {
    const rulesOf = (kind: "libs" | "apps", trees: readonly ("shared" | "libs" | "apps")[]) =>
      checkPatterns({ root: fixture(), kind, trees }).findings.map((finding) => finding.rule);

    expect(rulesOf("libs", ["shared", "libs", "apps"])).toEqual(["forge-no-todo", "forge-env-read"]);
    expect(rulesOf("apps", ["shared", "apps"])).toEqual(["forge-no-todo", "forge-env-read", "apps-code-review-raw-env"]);
  });
});
