import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "forge-consumption-internal-path",
    statement:
      "An application shall import a dependency only through its published entry, never through a library-internal path such as `@y-core/forge/src/` or a `node_modules/` path.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:from|import|require)\s*\(?\s*["'](?:@y-core/forge/src/|[^"'\n]*\bnode_modules/)`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/config.ts", 'import { defineConfig } from "@y-core/forge/src/config/define";'],
            ["src/app/config.ts", 'import { v } from "../../node_modules/@y-core/forge/src/validation/mod";'],
            ["tests/app.test.ts", 'const { parse } = await import("../node_modules/valibot/dist/index.js");'],
          ],
          passes: [
            ["src/app/config.ts", 'import { defineConfig } from "@y-core/forge/config";'],
            ["src/app/config.ts", 'import * as v from "valibot";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-consumption-transitive-dependency",
    statement: "An application shall not import a package that it reaches only as a transitive dependency of the library.",
    detectors: [{ kind: "step", label: "validate-declared-imports" }],
  },
  {
    id: "forge-consumption-no-codeload",
    statement: "An application shall not pin the library to a `codeload.github.com` URL.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`codeload\.github\.com`,
        paths: ["package.json", "bun.lock"],
        level: "warn",
        triage: "A lock entry for an unrelated package fetched that way is outside this rule; the library's own entry so pinned is the defect.",
      },
    ],
  },
  {
    id: "forge-consumption-upgrade-cast",
    statement: "An upgrade shall not silence a type error the library's changed contract surfaces with a cast or a suppression directive.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bas unknown as\b|\bas any\b|@ts-(?:ignore|expect-error|nocheck)`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "warn",
        triage:
          "A cast the upgrade did not add, such as a test stub typed as a binding, is outside this rule; one an upgrade change adds where a library signature moved is the defect.",
      },
    ],
  },
  {
    id: "forge-consumption-inline-step",
    statement:
      "Markup shall reach a numbered scale step by the utility the application's stylesheet registers for it, never through an inline escape hatch.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`-[\[(](?:var\()?--color-[a-z]+-\d+\b`,
        paths: ["src/"],
        include: ["*.tsx"],
        exclude: ["*.test.tsx"],
        level: "fail",
        examples: {
          hits: [
            ["src/views/pricing.tsx", '<section class="bg-(--color-blue-50) py-16">'],
            ["src/views/home.tsx", '<div class="border-[var(--color-emerald-200)] rounded-box">'],
          ],
          passes: [
            ["src/views/pricing.tsx", '<section class="bg-blue-50 py-16">'],
            ["src/views/home.tsx", '<div class="bg-(--surface) text-foreground">'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-consumption-color-literal",
    statement: "Markup and a component shall not carry a raw color literal.",
    detectors: [
      { kind: "lint", key: "forge/color-token-only" },
      {
        kind: "rg",
        pattern: String.raw`\b(?:rgba?|hsla?|oklch|oklab|color-mix)\(|\b(?:hwb|lab|lch)\(\s*(?:from\b|[\d.+-])|\bcolor\(\s*(?:from\b|srgb|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz)|\b(?:color|background|fill|stroke|border|outline|shadow)[\w-]*["']?\s*[:=]\s*["'{]*\s*#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})\b`,
        paths: ["src/"],
        include: ["*.tsx"],
        exclude: ["*.test.tsx"],
        level: "fail",
        examples: {
          hits: [
            ["src/views/home.tsx", '<p style="color: #ff0000">'],
            ["src/views/home.tsx", '<path fill="#0af" />'],
            ["src/views/home.tsx", '<p style="color: lab(50% 1 1)">'],
            ["src/views/home.tsx", '<p style="color: lch(50% 1 1)">'],
            ["src/views/home.tsx", '<p style="color: hwb(1 2% 3%)">'],
            ["src/views/home.tsx", '<p style="color: color(srgb 1 0 0)">'],
            ["src/views/home.tsx", '<div style="color: rgb(12, 34, 56)">'],
            ["src/views/banner.tsx", '<p style={{ background: "oklch(0.7 0.1 250)" }}>'],
          ],
          passes: [
            ["src/views/home.tsx", '<a href="#add">'],
            ["src/views/home.tsx", '<svg fill="url(#fade)">'],
            ["src/views/home.tsx", '<div class="bg-surface text-foreground">'],
            ["src/views/banner.tsx", '<p class="bg-amber-100 text-amber-900">'],
          ],
        },
      },
    ],
  },
]);
