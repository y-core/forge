import { describe, expect, it } from "bun:test";

import {
  mergeThemes,
  parseThemeDeclarations,
  resolveRoleStepDeclaration,
  validateAcceptedRows,
  validateDarkModeDeclarations,
} from "./contrast-parse";

describe("parseThemeDeclarations", () => {
  const css = `:root {
  --gray-6: light-dark(oklch(88.53% 0 0), oklch(34.85% 0 0));
  --gray-9: oklch(64.34% 0 0);
  --border: var(--gray-6);
}`;

  it("puts each branch of a light-dark() in its own mode", () => {
    const parsed = parseThemeDeclarations(css);
    expect(parsed.light.get("--gray-6")?.value).toBe("oklch(88.53% 0 0)");
    expect(parsed.dark.get("--gray-6")?.value).toBe("oklch(34.85% 0 0)");
  });

  it("leaves a mode-free step out of the dark map, which resolveRoleStepDeclaration falls back for", () => {
    const parsed = parseThemeDeclarations(css);
    expect(parsed.dark.has("--gray-9")).toBe(false);
    expect(resolveRoleStepDeclaration(parsed, "dark", "--gray-9")?.value).toBe("oklch(64.34% 0 0)");
  });

  it("reports both halves of a split on the one line they are written on", () => {
    const parsed = parseThemeDeclarations(css);
    expect(parsed.light.get("--gray-6")?.line).toBe(2);
    expect(parsed.dark.get("--gray-6")?.line).toBe(2);
  });

  it("reads a second :root block, whose declarations the cascade paints over the first", () => {
    const parsed = parseThemeDeclarations(`${css}\n:root {\n  --gray-9: oklch(50% 0 0);\n  --accent: oklch(60% 0.1 250);\n}`);

    expect(parsed.light.get("--gray-9")?.value).toBe("oklch(50% 0 0)");
    expect(parsed.light.get("--gray-9")?.line).toBe(7);
    expect(parsed.light.get("--accent")?.value).toBe("oklch(60% 0.1 250)");
    expect(parsed.light.get("--gray-6")?.value).toBe("oklch(88.53% 0 0)");
  });

  it("drops the dark branch a later mode-free redeclaration replaces", () => {
    const parsed = parseThemeDeclarations(`${css}\n:root { --gray-6: oklch(50% 0 0); }`);

    expect(parsed.dark.has("--gray-6")).toBe(false);
    expect(resolveRoleStepDeclaration(parsed, "dark", "--gray-6")?.value).toBe("oklch(50% 0 0)");
  });

  it("reads nothing from a `:root` inside an at-rule, and the top-level one after it", () => {
    const parsed = parseThemeDeclarations(
      `@media print {\n  :root { --gray-9: #000; }\n  .a { color: red; }\n  :root { --gray-9: #111; }\n}\n:root { --accent: #222; }`,
    );
    expect([...parsed.light]).toEqual([["--accent", { value: "#222", line: 6 }]]);
  });

  it("reads only a block's own declarations, keeping the line of one written after a nested block", () => {
    const parsed = parseThemeDeclarations(
      ":root {\n  --a: #111;\n  @container style(--b: 1) {\n    --a: #222;\n    & .x { --a: #333; }\n  }\n  --c: #444;\n}",
    );
    expect([...parsed.light]).toEqual([
      ["--a", { value: "#111", line: 2 }],
      ["--c", { value: "#444", line: 7 }],
    ]);
  });

  it("counts no brace written inside a string or escaped in a selector", () => {
    const parsed = parseThemeDeclarations(
      `.q::before { content: "{"; }\n.q::after { content: '\\'{'; }\n.b\\{ { color: red; }\n:root { --a: #111; }`,
    );
    expect([...parsed.light]).toEqual([["--a", { value: "#111", line: 4 }]]);
  });

  it("reads a `:root` that follows a statement on its own line", () => {
    expect([...parseThemeDeclarations('@import "x.css"; :root { --a: #111; }').light.keys()]).toEqual(["--a"]);
  });

  it("reads nothing from a .dark block, which is no longer a declaration site", () => {
    const parsed = parseThemeDeclarations(`${css}\n.dark { --gray-6: oklch(11.11% 0 0); --gray-9: oklch(22.22% 0 0); }`);
    expect(parsed.dark.get("--gray-6")?.value).toBe("oklch(34.85% 0 0)");
    expect(parsed.dark.has("--gray-9")).toBe(false);
  });
});

describe("mergeThemes", () => {
  const forge = parseThemeDeclarations(":root {\n  --gray-1: light-dark(#ffffff, #000000);\n}");

  it("drops an earlier file's dark branch when a later file restates the step as one value", () => {
    const merged = mergeThemes([
      { file: "forge.css", parsed: forge },
      { file: "app.css", parsed: parseThemeDeclarations(":root { --gray-1: #777777; }") },
    ]);

    expect(merged.dark.has("--gray-1")).toBe(false);
    expect(resolveRoleStepDeclaration(merged, "dark", "--gray-1")).toEqual({ value: "#777777", line: 1, file: "app.css" });
  });

  it("keeps a later file's own dark branch, and an earlier one no later file restates", () => {
    const merged = mergeThemes([
      { file: "forge.css", parsed: forge },
      { file: "app.css", parsed: parseThemeDeclarations(":root { --gray-2: light-dark(#eeeeee, #111111); }") },
    ]);

    expect(merged.dark.get("--gray-1")?.value).toBe("#000000");
    expect(merged.dark.get("--gray-2")?.file).toBe("app.css");
  });
});

describe("validateDarkModeDeclarations", () => {
  it("passes a role step written per-mode", () => {
    expect(validateDarkModeDeclarations(parseThemeDeclarations(":root { --gray-6: light-dark(#fff, #000); }"), "theme.css")).toEqual([]);
  });

  it("fails a semantic token given two values, which the step below it owns instead", () => {
    const findings = validateDarkModeDeclarations(parseThemeDeclarations(":root { --border: light-dark(#fff, #000); }"), "theme.css");
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain("`--border` is written with `light-dark()`");
  });
});

describe("validateAcceptedRows", () => {
  const parsed = parseThemeDeclarations(":root { --gray-9: #777777; --muted: var(--gray-9); }");
  const row = {
    token: "--muted",
    step: "--gray-9",
    value: { light: "#777777", dark: "#777777" },
    measured: { light: { "--background": 4.2 }, dark: { "--background": 4.2 } },
  };

  it("passes an accepted row whose step, value and reason all hold", () => {
    expect(validateAcceptedRows(parsed, [{ ...row, reason: "decorative only" }], "theme.css")).toEqual([]);
  });

  it("fails an accepted row whose reason is blank, naming its token", () => {
    expect(validateAcceptedRows(parsed, [{ ...row, reason: "  " }], "theme.css").map(({ message }) => message)).toEqual([
      "`--muted` is an accepted exemption with an empty reason — an exemption without a stated reason does not hold",
    ]);
  });

  const judge = (css: string) =>
    validateAcceptedRows(parseThemeDeclarations(css), [{ ...row, reason: "decorative only" }], "theme.css").map(({ file, line, message }) => [
      file,
      line,
      message,
    ]);

  it("fails an accepted row whose token `:root` does not declare", () => {
    expect(judge(":root { --gray-9: #777777; }")).toEqual([
      ["theme.css", 1, "`--muted` is not declared in `:root` — the contract resolves it through `var(--gray-9)`"],
    ]);
  });

  it("fails an accepted row whose token is re-pointed off the step its ratios were measured against, at the token's line", () => {
    expect(judge(":root {\n  --gray-9: #777777;\n  --gray-10: #555555;\n  --muted: var(--gray-10);\n}")).toEqual([
      [
        "theme.css",
        4,
        "`--muted` is `var(--gray-10)` but the contract resolves it through `var(--gray-9)` — the ratios below were measured against that step, so re-point the token or move the row to the step it now uses",
      ],
    ]);
  });

  it("fails an accepted row whose token is written with `light-dark()`, since only a role step may differ by mode", () => {
    expect(judge(":root {\n  --gray-9: #777777;\n  --muted: light-dark(var(--gray-9), var(--gray-9));\n}")).toEqual([
      [
        "theme.css",
        3,
        "`--muted` is written with `light-dark()` — the semantic layer is mode-free, and only a role step may differ by mode. A step means the same thing in both modes, so re-point `--gray-9` instead of giving the token two values",
      ],
    ]);
  });
});
