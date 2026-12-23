import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createFailure } from "../finding";
import { checkContrast, resolveColor } from "./contrast";
import type { AcceptedRow, ContrastCheckOptions, ContrastPairInput, ParsedTheme } from "./types";

const CRITERIA = { "aa-text": { floor: 4.5, name: "WCAG 2.2 AA text" } };

const PAIRS = [{ token: "body text", criterion: "aa-text", foreground: { token: "--ink" }, background: { token: "--surface" } }];

interface FixtureOptions {
  extra?: string;
  mapping?: string;
  files?: Readonly<Record<string, string>>;
  accepted?: readonly AcceptedRow[];
  tokenFiles?: readonly string[];
  pairs?: readonly ContrastPairInput[];
}

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(light: string, options: FixtureOptions = {}): ContrastCheckOptions {
  const css = [
    ":root {",
    "  --gray-1: light-dark(#ffffff, #000000);",
    `  --gray-12: light-dark(${light}, #ffffff);`,
    "  --ink: var(--gray-12);",
    "  --surface: var(--gray-1);",
    "}",
    options.extra ?? "",
  ].join("\n");
  const dir = mkdtempSync(resolve(tmpdir(), "forge-contrast-"));
  roots.push(dir);
  writeFileSync(resolve(dir, "theme.css"), css, "utf-8");
  if (options.mapping !== undefined) writeFileSync(resolve(dir, "mapping.css"), options.mapping, "utf-8");
  for (const [name, source] of Object.entries(options.files ?? {})) writeFileSync(resolve(dir, name), source, "utf-8");

  return {
    root: dir,
    cssDir: ".",
    tokenFiles: options.tokenFiles ?? (options.mapping === undefined ? ["theme.css"] : ["theme.css", "mapping.css"]),
    mappingFile: "mapping.css",
    pairs: options.pairs ?? PAIRS,
    criteria: CRITERIA,
    ...(options.accepted === undefined ? {} : { accepted: options.accepted }),
  };
}

describe("checkContrast() — the floor", () => {
  it("fails a pair below the floor that rounds up to it, which `listLiveRatios` also fails", () => {
    // 4.4994:1 — `toFixed(2)` prints it as 4.50, and the verdict must still be red.
    const result = checkContrast(fixture("#158a00"));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toBe("body text (light) measures 4.50:1 against a 4.5:1 floor — WCAG 2.2 AA text. #158a00 on #ffffff");
  });

  it("passes a pair exactly on the floor", () => {
    const result = checkContrast(fixture("#767676"));

    expect(result.findings).toEqual([]);
  });
});

describe("checkContrast() — the `.dark` declaration-site rule", () => {
  it("fails a `.dark` block that declares a custom property", () => {
    const result = checkContrast(fixture("#000000", { extra: ".dark {\n  --ink: #ffffff;\n}" }));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message.startsWith("declares --ink under `.dark`")).toBe(true);
  });

  it("fails a mode block spelled `:root:where(.dark)`, `[data-theme=dark]` or a dark-scheme media query", () => {
    const blocks: readonly (readonly [string, string])[] = [
      [":root:where(.dark)", ":root:where(.dark) {\n  --ink: #ffffff;\n}"],
      ['[data-theme="dark"]', '[data-theme="dark"] {\n  --ink: #ffffff;\n}'],
      ["@media (prefers-color-scheme: dark)", "@media (prefers-color-scheme: dark) {\n  :root {\n    --ink: #ffffff;\n  }\n}"],
    ];
    for (const [selector, block] of blocks) {
      const result = checkContrast(fixture("#000000", { extra: block }));

      expect(result.findings.map((finding) => finding.message.split(" — ")[0])).toEqual([`declares --ink under \`${selector}\``]);
    }
  });

  it("fails a block other than `:root` that re-declares an audited token, naming the selector", () => {
    for (const selector of ["html", ".card", ":root .panel"]) {
      const result = checkContrast(fixture("#000000", { extra: `${selector} {\n  --ink: #777777;\n}` }));

      expect(result.findings.map((finding) => finding.message)).toEqual([
        `declares --ink under \`${selector}\`, which the audit never measures — declare a theme token only in a top-level \`:root\``,
      ]);
    }
  });

  const HIDING_BLOCKS: readonly { name: string; extra: string; selector: string; line: number }[] = [
    { name: "a print query", extra: "@media print {\n  :root {\n    --gray-12: #000000;\n  }\n}", selector: "@media print :root", line: 8 },
    {
      name: "a contrast query",
      extra: "@media (prefers-contrast: more) {\n  :root { --gray-12: #000000; }\n}",
      selector: "@media (prefers-contrast: more) :root",
      line: 8,
    },
    { name: "a layer", extra: "@layer base {\n  :root { --gray-12: #000000; }\n}", selector: "@layer base :root", line: 8 },
    {
      name: "a layer within a query",
      extra: "@supports (color: red) {\n  @layer base {\n    :root { --gray-12: #000000; }\n  }\n}",
      selector: "@supports (color: red) @layer base :root",
      line: 9,
    },
    { name: "a utility", extra: "@utility card {\n  --gray-12: #000000;\n}", selector: "@utility card", line: 7 },
    { name: "a scope", extra: "@scope (.card) {\n  --gray-12: #000000;\n}", selector: "@scope (.card)", line: 7 },
    {
      name: "a query nested inside `:root`",
      extra: ":root {\n  @media print {\n    --gray-12: #000000;\n  }\n}",
      selector: ":root @media print",
      line: 8,
    },
    {
      name: "a query nested inside another block",
      extra: ".card {\n  @media print {\n    --gray-12: #000000;\n  }\n}",
      selector: ".card @media print",
      line: 8,
    },
  ];

  for (const { name, extra, selector, line } of HIDING_BLOCKS) {
    it(`fails a failing palette whose passing value sits in ${name}`, () => {
      const result = checkContrast(fixture("#cccccc", { extra }));

      expect(result.findings.map((finding) => [finding.line, finding.message])).toEqual([
        [line, `declares --gray-12 under \`${selector}\`, which the audit never measures — declare a theme token only in a top-level \`:root\``],
      ]);
    });
  }

  it("fails a nested `:root` in a token file outside `cssDir`", () => {
    const options = fixture("#cccccc", { extra: "@media print { :root { --gray-12: #000000; } }" });
    const result = checkContrast({ ...options, cssDir: "styles" });

    expect(result.findings.map((finding) => [finding.file, finding.message.split(",")[0]])).toEqual([
      ["theme.css", "declares --gray-12 under `@media print :root`"],
    ]);
  });

  it("names the block of an audited token no top-level `:root` declares", () => {
    const options = fixture("#767676", { files: { "layered.css": "@layer base { :root { --ink: #000000; --surface: #ffffff; } }" } });
    const result = checkContrast({ ...options, tokenFiles: ["layered.css"] });

    expect(result.findings.filter(({ file }) => file === "layered.css").map(({ message }) => message.split(",")[0])).toEqual(["declares --ink"]);
    expect(result.findings.map(({ message }) => message.split(" — ")[0])).toContain("no light values parsed from any top-level `:root` block");
  });

  it("leaves `@theme`, in a query or not, and a nested `:root` declaring no theme token alone", () => {
    const extra =
      "@theme inline { --ink: var(--ink); }\n@media screen { @theme { --ink: #000000; } }\n@media print { :root { --page-gap: 0; } }\n:root { @media print { --page-gap: 0; } }";
    expect(checkContrast(fixture("#767676", { extra })).findings).toEqual([]);
  });

  it("leaves a block alone that declares only a custom property `:root` does not", () => {
    expect(checkContrast(fixture("#000000", { extra: ".card {\n  --card-gap: 1rem;\n}" })).findings).toEqual([]);
  });

  it("leaves a class merely prefixed `dark` alone — `.dark-overlay` is not a mode block", () => {
    const result = checkContrast(fixture("#000000", { extra: ".dark-overlay {\n  --scrim: #00000080;\n}" }));

    expect(result.findings).toEqual([]);
  });
});

describe("checkContrast() — the vacuity refusal", () => {
  it("refuses an empty pair list, which is a configuration that measures nothing", () => {
    const result = checkContrast({ ...fixture("#158a00"), pairs: [] });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([createFailure("no audited pairs — refusing to report a green contrast gate that measured nothing")]);
    expect(result.summary).toBe("");
  });

  it("measures two rows per pair, so the count is only ever zero when the pair list is", () => {
    const result = checkContrast(fixture("#158a00"));

    expect(result.summary).toBe("2 measurements over 1 pairs, 0 exemptions, 0 schemes.");
  });
});

describe("checkContrast() — the missing-token-file refusal", () => {
  it("refuses a configured token file that is not on disk, rather than auditing the rest", () => {
    const result = checkContrast(fixture("#767676", { tokenFiles: ["theme.css", "gone.css"] }));

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect({ file: result.findings[0]?.file, message: result.findings[0]?.message }).toEqual({
      file: "gone.css",
      message: "a token file is missing — the audit reads the whole layer, so a gap in it is not something to work around",
    });
  });
});

describe("checkContrast() — the unresolved-color finding", () => {
  const ghost = [{ token: "ghost text", criterion: "aa-text", foreground: { token: "--ghost" }, background: { token: "--surface" } }];

  it("reports a pair whose token no stylesheet declares, in both modes", () => {
    const result = checkContrast(fixture("#767676", { pairs: ghost }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "ghost text (light): foreground `--ghost` is declared in no stylesheet",
      "ghost text (dark): foreground `--ghost` is declared in no stylesheet",
    ]);
  });
});

describe("resolveColor", () => {
  const theme = (light: Record<string, string>): ParsedTheme => ({
    light: new Map(Object.entries(light).map(([property, value]) => [property, { value, line: 1, file: "theme.css" }])),
    dark: new Map(),
  });

  it("refuses a token declared in no stylesheet, naming the token itself", () => {
    expect(resolveColor("--ink", "light", theme({}), new Map())).toEqual({ token: "--ink", at: "--ink", reason: "is declared in no stylesheet" });
  });

  it("refuses a chain that reaches a hop no stylesheet declares, naming the hop", () => {
    expect(resolveColor("--ink", "light", theme({ "--ink": "var(--gray-12)" }), new Map())).toEqual({
      token: "--ink",
      at: "--gray-12",
      reason: "resolves through `--gray-12`, which is declared in no stylesheet",
    });
  });

  it("refuses a value that is no color a browser could paint", () => {
    expect(resolveColor("--ink", "light", theme({ "--ink": "inherit" }), new Map())).toEqual({
      token: "--ink",
      at: "--ink",
      reason: "resolves to `inherit`, which is neither a hex literal, an `oklch()` nor a single `var()`",
    });
  });

  it("refuses a cycle at the hop cap rather than following it forever", () => {
    const cyclic = theme({ "--a": "var(--b)", "--b": "var(--a)" });

    expect(resolveColor("--a", "light", cyclic, new Map())).toEqual({
      token: "--a",
      at: "--a",
      reason: "resolves through more than eight indirections — the chain is cyclic",
    });
  });

  it("paints a three-digit hex, an `oklch()` and a palette entry the theme does not hold", () => {
    const palette = new Map([["--color-red-500", "#ff0000"]]);

    expect(resolveColor("--a", "light", theme({ "--a": "#FFF" }), new Map())).toBe("#ffffff");
    expect(resolveColor("--a", "light", theme({ "--a": "oklch(0% 0 0)" }), new Map())).toBe("#000000");
    expect(resolveColor("--a", "light", theme({ "--a": "var(--color-red-500)" }), palette)).toBe("#ff0000");
  });
});

describe("checkContrast() — the accepted-exemption table", () => {
  const row: AcceptedRow = {
    token: "--border",
    step: "--gray-6",
    value: { light: "#cccccc", dark: "#333333" },
    measured: { light: { "--surface": 1.24 }, dark: { "--surface": 1.4 } },
    reason: "decorative separation only",
  };

  it("reports an exemption naming a step no stylesheet declares", () => {
    const result = checkContrast(fixture("#767676", { extra: ":root { --border: var(--gray-6); }", accepted: [row] }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`--gray-6` is an accepted exemption for `--border` but is declared nowhere — an exemption must name a real step",
      "`--gray-6` is an accepted exemption for `--border` but is declared nowhere — an exemption must name a real step",
    ]);
  });

  it("reports an exemption whose recorded value no longer matches the step", () => {
    const declared = ":root { --gray-6: light-dark(#dddddd, #333333); --border: var(--gray-6); }";
    const result = checkContrast(fixture("#767676", { extra: declared, accepted: [row] }));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toBe(
      "`--gray-6` (light) is `#dddddd` but the exemption records `#cccccc` for `--border` — the exemption states what this measures (1.24 on --surface in light; 1.40 on --surface in dark), so a changed value invalidates it",
    );
  });

  it("passes an exemption that still states what the stylesheet says", () => {
    const declared = ":root { --gray-6: light-dark(#cccccc, #333333); --border: var(--gray-6); }";

    expect(checkContrast(fixture("#767676", { extra: declared, accepted: [row] })).findings).toEqual([]);
  });
});

describe("checkContrast() — the mapping layer is mode-free", () => {
  it("reports a mapping file declaring a per-mode value, even one shaped as a role step", () => {
    const result = checkContrast(fixture("#767676", { mapping: ":root { --brand-6: light-dark(#111111, #eeeeee); }" }));

    expect(result.findings).toHaveLength(1);
    expect({ file: result.findings[0]?.file, message: result.findings[0]?.message }).toEqual({
      file: "mapping.css",
      message:
        "declares 1 property with `light-dark()` — the mapping layer is mode-free by construction, and a mode-varying value belongs in a scheme file",
    });
  });

  it("passes a mapping file whose properties have one value each", () => {
    expect(checkContrast(fixture("#767676", { mapping: ":root { --brand-6: #111111; }" })).findings).toEqual([]);
  });
});

describe("checkContrast() — a scheme may not override an audited token", () => {
  it("reports a scheme re-declaring an audited semantic token", () => {
    const result = checkContrast(fixture("#767676", { files: { "theme-brand.css": ":root { --ink: #222222; }" } }));

    expect(result.findings).toHaveLength(1);
    expect({ file: result.findings[0]?.file, message: result.findings[0]?.message }).toEqual({
      file: "./theme-brand.css",
      message: "overrides audited tokens beyond the scale (--ink) — re-measure against this scheme's values",
    });
  });

  it("names a token the scheme overrides with `light-dark()` once, though it sets both modes", () => {
    const result = checkContrast(fixture("#767676", { files: { "theme-brand.css": ":root { --ink: light-dark(#222222, #eeeeee); }" } }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "overrides audited tokens beyond the scale (--ink) — re-measure against this scheme's values",
    ]);
  });

  it("passes a scheme re-declaring only the grey scale the audit resolves through", () => {
    const result = checkContrast(fixture("#767676", { files: { "theme-brand.css": ":root { --gray-12: #222222; }" } }));

    expect(result.findings).toEqual([]);
  });
});

describe("checkContrast() — a translucent foreground", () => {
  const atAlpha = (foreground: ContrastPairInput["foreground"], background: ContrastPairInput["background"] = { token: "--surface" }) => [
    { token: "body text", criterion: "aa-text", foreground, background },
  ];

  it("measures the color the foreground paints once composited, failing the mode it drops below the floor in", () => {
    const result = checkContrast(fixture("#000000", { pairs: atAlpha({ token: "--ink", alpha: 0.5 }) }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "body text (light) measures 3.95:1 against a 4.5:1 floor — WCAG 2.2 AA text. #000000 at 50% on #ffffff",
    ]);
  });

  it("passes the same pair painted opaque", () => {
    expect(checkContrast(fixture("#000000")).findings).toEqual([]);
  });

  it("measures a foreground at alpha 1 as the opaque color, so a pair exactly on the floor still passes", () => {
    expect(checkContrast(fixture("#767676", { pairs: atAlpha({ token: "--ink", alpha: 1 }) })).findings).toEqual([]);
  });

  it("refuses a translucent background in both modes, which has no single color without the surface beneath it", () => {
    const result = checkContrast(fixture("#000000", { pairs: atAlpha({ token: "--ink" }, { token: "--surface", alpha: 0.5 }) }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "body text (light): background `--surface` carries an alpha — a translucent background has no single color without the surface beneath it",
      "body text (dark): background `--surface` carries an alpha — a translucent background has no single color without the surface beneath it",
    ]);
  });

  it("refuses a foreground alpha outside 0–1 in both modes rather than compositing it", () => {
    const result = checkContrast(fixture("#000000", { pairs: atAlpha({ token: "--ink", alpha: 1.5 }) }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "body text (light): foreground `--ink` carries alpha 1.5, outside 0–1",
      "body text (dark): foreground `--ink` carries alpha 1.5, outside 0–1",
    ]);
  });
});
