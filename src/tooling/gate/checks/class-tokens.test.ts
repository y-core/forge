import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import { checkClassTokens, validateDanglingVariants, validateUnknownTokens } from "./class-tokens";
import { hasTailwind, loadDesignSystem } from "./design-system";
import { gateFixtureRoot } from "./gate.fixture";

const repoRoot = resolve(import.meta.dir, "../../../..");
const STYLESHEET = "src/ui/assets/css/tailwind.css";

const CHECKED = "[[data-slot~=switch-input]:checked~[data-slot~=switch-track]_&]:";
const SWITCH_SOURCE = `const CHECKED = "${CHECKED}";\nconst THUMB = \`size-4 \${CHECKED}translate-x-4\`;`;

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-class-tokens-check-");
  roots.push(root);
  return root;
}

function createFakeDesignSystem(
  known: readonly string[],
  declared: readonly string[],
): { known: (token: string) => boolean; declared: Set<string> } {
  return { known: (token) => known.includes(token), declared: new Set(declared) };
}

describe("validateUnknownTokens", () => {
  const oracle = createFakeDesignSystem(["rounded-sm", "text-(--tone-text)", "flex"], ["focus-ring-outset", "rounded", "text", "flex"]);

  it("reports a character appended to a forge `@utility`, which no dash prefix could reach", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
    const source = 'const BASE = "flex rounded-sm state-invalidd";';
    expect(validateUnknownTokens("src/ui/core/input.tsx", source, forge.known, forge.declared)).toEqual([
      {
        level: "fail",
        message: "class token matches no utility the design system produces CSS for",
        file: "src/ui/core/input.tsx",
        line: 1,
        detail: ["`state-invalidd`", "`state-invalid` is a utility this design system declares — `state-invalidd` is not, so it renders nothing"],
      },
    ]);
  });

  it("reports a forge `@utility` with its last character dropped", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["focus-ring", "flex", "rounded"]);
    const source = 'const BASE = "flex rounded-sm focus-rin";';
    expect(validateUnknownTokens("src/ui/core/input.tsx", source, forge.known, forge.declared).map((finding) => finding.detail?.[1])).toEqual([
      "`focus-ring` is a utility this design system declares — `focus-rin` is not, so it renders nothing",
    ]);
  });

  it("says nothing about a word that merely shares a short opening with a utility", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
    const source = 'const BASE = "flex rounded-sm sta-x";';
    expect(validateUnknownTokens("src/ui/core/input.tsx", source, forge.known, forge.declared)).toEqual([]);
  });

  it("reports a doubled `@utility` suffix in a module-level const", () => {
    const source = 'const LINK_BASE = "rounded-sm text-(--tone-text) focus-ring-outset-outset";';
    expect(validateUnknownTokens("src/ui/core/link.tsx", source, oracle.known, oracle.declared)).toEqual([
      {
        level: "fail",
        message: "class token matches no utility the design system produces CSS for",
        file: "src/ui/core/link.tsx",
        line: 1,
        detail: [
          "`focus-ring-outset-outset`",
          "`focus-ring-outset` is a utility this design system declares — `focus-ring-outset-outset` is not, so it renders nothing",
        ],
      },
    ]);
  });

  it("reports the same token once per line, however many literals repeat it", () => {
    const source = 'cn("flex focus-ring-outset-outset", "flex focus-ring-outset-outset");';
    expect(validateUnknownTokens("a.tsx", source, oracle.known, oracle.declared)).toHaveLength(1);
  });

  it("reports a token on the line its literal opens on", () => {
    const source = '<div class="flex" />\n<div class="flex focus-ring-outset-outset" />';
    expect(validateUnknownTokens("a.tsx", source, oracle.known, oracle.declared).map((finding) => finding.line)).toEqual([2]);
  });

  it("says nothing about a literal every token of which resolves", () => {
    expect(validateUnknownTokens("a.tsx", 'cn("rounded-sm flex")', oracle.known, oracle.declared)).toEqual([]);
  });

  it("says nothing about a literal with no resolving token at all, which is not a class string", () => {
    expect(validateUnknownTokens("a.tsx", 'turnstile("always")', oracle.known, oracle.declared)).toEqual([]);
    expect(validateUnknownTokens("a.tsx", 'placement("top-start")', oracle.known, createFakeDesignSystem([], ["top"]).declared)).toEqual([]);
  });

  it("reports a literal every token of which is a near miss, where it sits in a class attribute or a `cn()` call", () => {
    const tokens = (source: string) => validateUnknownTokens("a.tsx", source, oracle.known, oracle.declared).map((finding) => finding.detail?.[0]);

    expect(tokens('<div class="rounded-smm" />')).toEqual(["`rounded-smm`"]);
    expect(tokens('<div className={"rounded-smm"} />')).toEqual(["`rounded-smm`"]);
    expect(tokens('cn("flexx-1", cond && "rounded-smm")')).toEqual(["`flexx-1`", "`rounded-smm`"]);
    expect(tokens('placement("rounded-smm")')).toEqual([]);
  });

  it("says nothing about prose that happens to carry a utility word", () => {
    const source = 'expect(x, "the closed disclosure has no from-value to transition out of").toBe("0px");';
    expect(
      validateUnknownTokens("a.tsx", source, createFakeDesignSystem(["transition"], ["from", "transition"]).known, new Set(["from", "transition"])),
    ).toEqual([]);
  });

  it("says nothing about a dead token whose utility part carries no dash to probe", () => {
    expect(
      validateUnknownTokens("a.tsx", 'cn("flex sr-onlyy")', createFakeDesignSystem(["flex"], ["sr", "flex"]).known, new Set(["flex"])),
    ).toEqual([]);
  });

  it("says nothing about a literal holding a bare English word, which is prose rather than a class string", () => {
    expect(validateUnknownTokens("a.tsx", 'label("flex layouts focus-ring-outset-outset")', oracle.known, oracle.declared)).toEqual([]);
  });

  it("reads a class string after a regex holding a backtick, rather than swallowing it into a template", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
    const source = 'const re = /`/;\nconst BASE = "flex rounded-sm state-invalidd";\nconst a = `px-2`;';
    expect(validateUnknownTokens("src/ui/core/input.tsx", source, forge.known, forge.declared)).toEqual([
      {
        level: "fail",
        message: "class token matches no utility the design system produces CSS for",
        file: "src/ui/core/input.tsx",
        line: 2,
        detail: ["`state-invalidd`", "`state-invalid` is a utility this design system declares — `state-invalidd` is not, so it renders nothing"],
      },
    ]);
  });

  for (const source of [
    'const re = /"/; const BASE = "flex rounded-sm state-invalidd";',
    "const re = /'/; const BASE = 'flex rounded-sm state-invalidd';",
  ]) {
    it(`reads a class string after a regex holding its own quote: ${source}`, () => {
      const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
      expect(validateUnknownTokens("a.tsx", source, forge.known, forge.declared).map((finding) => [finding.line, finding.detail?.[0]])).toEqual([
        [1, "`state-invalidd`"],
      ]);
    });
  }

  it("judges a class string inside a conditional interpolation", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
    const source = 'const a = `flex ${on ? "flex rounded-sm" : "rounded-sm state-invalidd"}`;';
    expect(validateUnknownTokens("a.tsx", source, forge.known, forge.declared).map((finding) => [finding.line, finding.detail?.[0]])).toEqual([
      [1, "`state-invalidd`"],
    ]);
  });

  it("judges a class string after an interpolation whose regex holds a backtick", () => {
    const forge = createFakeDesignSystem(["flex", "rounded-sm"], ["state-invalid", "flex", "rounded"]);
    const source = 'const a = `${s.replace(/`/g, "")} flex`;\nconst BASE = "flex rounded-sm state-invalidd";';
    expect(validateUnknownTokens("a.tsx", source, forge.known, forge.declared).map((finding) => [finding.line, finding.detail?.[0]])).toEqual([
      [2, "`state-invalidd`"],
    ]);
  });

  for (const marker of ["group", "peer"]) {
    it(`still judges a class string that carries the bare \`${marker}\` marker`, () => {
      const source = `cn("${marker} flex focus-ring-outset-outset")`;
      expect(validateUnknownTokens("a.tsx", source, oracle.known, oracle.declared).map((finding) => finding.detail?.[0])).toEqual([
        "`focus-ring-outset-outset`",
      ]);
      expect(validateUnknownTokens("a.tsx", `const a = "${marker}";`, oracle.known, new Set([marker, "flex"]))).toEqual([]);
    });
  }

  it("still judges a class string that carries a marker class no utility compiles", () => {
    const source = 'cn("group/filter flex focus-ring-outset-outset")';
    expect(validateUnknownTokens("a.tsx", source, oracle.known, oracle.declared).map((finding) => finding.detail?.[0])).toEqual([
      "`focus-ring-outset-outset`",
    ]);
  });
});

describe("validateDanglingVariants", () => {
  const variant = (token: string): boolean => token === "hover:" || token === CHECKED;

  it("reports a variant const that a template completes, as the switch thumb once did", () => {
    expect(validateDanglingVariants("src/ui/core/switch.tsx", SWITCH_SOURCE, variant)).toEqual([
      {
        level: "fail",
        message: "class fragment ends in a variant — Tailwind scans source text and never sees the composed class",
        file: "src/ui/core/switch.tsx",
        line: 1,
        detail: [`\`${CHECKED}\``],
      },
    ]);
  });

  it("reports a variant written inline ahead of an interpolation", () => {
    const source = "const a = `hover:${x}`;";
    expect(validateDanglingVariants("a.tsx", source, variant).map((finding) => finding.detail)).toEqual([["`hover:`"]]);
  });

  it("says nothing about a colon-ending word the predicate does not take for a variant", () => {
    expect(validateDanglingVariants("a.tsx", 'label("Expected:")', variant)).toEqual([]);
  });

  it("says nothing about a whole class string, however permissive the predicate", () => {
    expect(validateDanglingVariants("a.tsx", 'cn("hover:bg-accent size-4")', () => true)).toEqual([]);
  });

  it("reports a variant fragment after a regex holding a backtick", () => {
    const source = 'const re = /`/;\nconst V = "hover:";\nconst a = `x`;';
    expect(validateDanglingVariants("a.tsx", source, variant).map((finding) => [finding.line, finding.detail])).toEqual([[2, ["`hover:`"]]]);
  });

  it("reports a variant fragment inside a nested template", () => {
    const source = 'const a = `flex ${on ? `hover:${x}` : ""} p-2`;';
    expect(validateDanglingVariants("a.tsx", source, variant).map((finding) => [finding.line, finding.detail])).toEqual([[1, ["`hover:`"]]]);
  });

  it("reports the same fragment once per line, however many literals repeat it", () => {
    const source = "cn(`hover:${a}`, `hover:${b}`);";
    expect(validateDanglingVariants("a.tsx", source, variant).map((finding) => [finding.line, finding.detail])).toEqual([[1, ["`hover:`"]]]);
  });
});

describe("validateUnknownTokens — the constructs it must not flag", () => {
  it.skipIf(!hasTailwind())("leaves every real-corpus form the design system does compile alone", async () => {
    const ds = await loadDesignSystem(resolve(repoRoot, STYLESHEET));
    const declared = new Set([...ds.utilities.keys("static"), ...ds.utilities.keys("functional")]);
    const literals = [
      "focus-ring-outset",
      "[--tone:var(--color-primary)]",
      "group/filter",
      "has-[:checked]:bg-primary",
      "@md/field-group:[&>[data-slot~=field-content]]:flex-1",
      "[&>*]:[grid-area:1/1]",
      "[scrollbar-color:var(--color-border)_transparent]",
      "-translate-x-1/2",
      "bg-muted/40",
      "text-(--tone-text)",
      "has-[select:disabled]:opacity-50",
      "peer-focus-visible:ring-2",
      "@container/field-group",
    ];
    const parsed = ds.candidatesToAst(literals);
    expect(literals.filter((_, i) => (parsed[i]?.length ?? 0) === 0)).toEqual(["group/filter"]);

    const known = new Set(literals.filter((_, i) => (parsed[i]?.length ?? 0) > 0));
    const source = `cn("${literals.join(" ")}");`;
    expect(validateUnknownTokens("a.tsx", source, (token) => known.has(token), declared)).toEqual([]);
  });
});

describe("checkClassTokens", () => {
  it.skipIf(!hasTailwind())("passes over the tree as it stands", async () => {
    const result = await checkClassTokens({ root: repoRoot, sources: ["src/ui", "!src/ui/design"], stylesheet: STYLESHEET });
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it.skipIf(!hasTailwind())("fails on a token the compiled design system produces no CSS for", async () => {
    const root = fixtureRoot({ "src/ui/core/link.tsx": 'const BASE = "rounded-sm focus-ring-outset-outset";' });
    const result = await checkClassTokens({ root, sources: ["src/ui"], stylesheet: resolve(repoRoot, STYLESHEET) });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/ui/core/link.tsx", 1]]);
  });

  it.skipIf(!hasTailwind())("refuses a green verdict when the sources match no file", async () => {
    const root = fixtureRoot({ "src/other/a.ts": "export const a = 1;" });
    const result = await checkClassTokens({ root, sources: ["src/ui"], stylesheet: resolve(repoRoot, STYLESHEET) });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src/ui` matched no source — refusing to report a green class-token gate that scanned nothing",
    ]);
  });

  it.skipIf(!hasTailwind())("scans no spec, whose class strings are fragments of rendered markup", async () => {
    const root = fixtureRoot({ "src/ui/core/link.test.tsx": "expect(html).toBe('<a class=\"rounded-sm gap-4\"></a>');" });
    const result = await checkClassTokens({ root, sources: ["src/ui"], stylesheet: resolve(repoRoot, STYLESHEET) });
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src/ui` matched no source — refusing to report a green class-token gate that scanned nothing",
    ]);
  });

  it.skipIf(!hasTailwind())("fails on a variant const completed by a template, and reads `Expected:` as prose", async () => {
    const root = fixtureRoot({ "src/ui/core/switch.tsx": `${SWITCH_SOURCE}\nlabel("Expected:");` });
    const result = await checkClassTokens({ root, sources: ["src/ui"], stylesheet: resolve(repoRoot, STYLESHEET) });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.detail])).toEqual([
      ["src/ui/core/switch.tsx", 1, [`\`${CHECKED}\``]],
    ]);
  });

  for (const spec of [
    "src/ui/core/switch.browser.ts",
    "src/ui/core/switch.browser.tsx",
    "src/ui/core/switch.fixture.ts",
    "src/ui/core/switch.fixture.tsx",
  ]) {
    it.skipIf(!hasTailwind())(`scans no browser spec or fixture such as \`${spec}\``, async () => {
      const root = fixtureRoot({ [spec]: SWITCH_SOURCE });
      const result = await checkClassTokens({ root, sources: ["src/ui"], stylesheet: resolve(repoRoot, STYLESHEET) });
      expect(result.findings.map((finding) => finding.message)).toEqual([
        "`src/ui` matched no source — refusing to report a green class-token gate that scanned nothing",
      ]);
    });
  }

  it("fails on a `sources` entry naming nothing, even beside one that finds files", async () => {
    const root = fixtureRoot({ "src/ui/a.tsx": 'const a = "p-2";' });
    const result = await checkClassTokens({ root, sources: ["src/ui", "src/uii"], stylesheet: resolve(repoRoot, STYLESHEET) });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `src/uii` names no file or directory under the root"]);
  });
});
