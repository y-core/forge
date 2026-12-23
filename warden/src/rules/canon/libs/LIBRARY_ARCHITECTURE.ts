import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "library-architecture-facade-import",
    statement: "Consumers shall import a wrapped dependency from a library subpath, not from the wrapped package directly.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "library-architecture-no-namespace-reexport",
    statement: "A facade shall not re-export the entire third-party namespace.",
    detectors: [{ kind: "step", label: "validate-exports" }],
  },
  {
    id: "library-architecture-no-node-modules-path",
    statement: "Application code shall not import a path into `node_modules` directly.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["'][^"']*node_modules/`,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.js", "*.mjs"],
        level: "warn",
        triage: "A hit inside a string that documents the mistake is fine; an import that resolves through the path is the defect.",
      },
    ],
  },
  {
    id: "library-architecture-web-apis-only",
    statement: "A runtime source file shall not reach `process.env`, `require()`, a runtime-specific global or a Node.js built-in.",
    detectors: [
      { kind: "lint", key: "eslint/no-restricted-globals" },
      { kind: "lint", key: "eslint/no-restricted-imports" },
      {
        kind: "rg",
        pattern: String.raw`\b(?:from|import)\s*\(?\s*["']node:|\brequire\(|\bprocess\.env\b`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*", "src/tooling/**", "*.d.ts"],
        level: "warn",
        triage: "A build-time module no Worker-executed entry point reaches is exempt (§1e); one a Worker executes is the defect.",
        examples: {
          hits: [
            ["src/a.ts", 'import { readFileSync } from "node:fs";'],
            ["src/a.ts", 'const fs = await import("node:fs");'],
            ["src/a.ts", 'import "node:fs";'],
          ],
          passes: [["src/a.ts", 'import { ok } from "../result/result";']],
        },
      },
    ],
  },
  {
    id: "library-architecture-declared-edge",
    statement: "Code shall not add an import across namespaces that the declared dependency graph does not hold.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "library-architecture-semantic-color-token",
    statement: "A published component shall name a semantic color token, never a numbered palette step such as `bg-blue-500`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|accent|caret|decoration|shadow|placeholder)-[a-z]+-(?:50|[1-9]00|950)\b`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*", "src/tooling/**"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/badge.tsx", 'const tone = "bg-blue-500 text-white";']],
          passes: [
            ["src/ui/core/badge.tsx", 'const tone = "bg-primary text-primary-foreground";'],
            ["src/ui/core/utils/cn.test.ts", 'expect(cn("text-red-500")).toBe("text-red-500");'],
          ],
        },
      },
    ],
  },
  {
    id: "library-architecture-no-aggregator",
    statement: "A library's `exports` map shall hold neither a root `.` entry nor a wildcard subpath.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*"\.(?:/(?:[^"*]*/)?\*(?:/[^"]*|\.[cm]?[jt]sx?)?)?"\s*:`,
        paths: ["package.json"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "./ui/*": "./src/ui/*/mod.ts",'],
            ["package.json", '    "./ui/*/client": "./src/ui/*/client.ts",'],
            ["package.json", '    ".": "./src/mod.ts",'],
            ["package.json", '    "./*": "./src/*/mod.ts",'],
          ],
          passes: [
            ["package.json", '    "./ui/assets/css/*.css": "./src/ui/assets/css/*.css",'],
            ["package.json", '    "./http": { "types": "./src/http/mod.ts", "default": "./src/http/mod.ts" },'],
          ],
        },
      },
    ],
  },
  {
    id: "library-architecture-module-scope-inert",
    statement: "Module-level initialization shall not open a network connection or read an environment variable.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?:export\s+)?(?:const|let|var)\s+\w+(?::[^=]+)?\s*=\s*(?:await\s+)?(?:[\w.]*\benv)\.[A-Z]|^(?:export\s+)?(?:(?:const|let|var)\s+\w+(?::[^=]+)?\s*=\s*)?(?:await\s+)?(?:fetch|connect)\(`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*", "src/tooling/**"],
        level: "warn",
        triage:
          "A column-0 line inside a template literal or a multi-line expression is not module scope; a declaration that reads a binding or calls `fetch`/`connect` at load is the defect.",
        examples: {
          hits: [
            ["src/storage/kv/store.ts", "const region = env.KV_REGION;"],
            ["src/http/client.ts", 'export const manifest = await fetch("https://example.com/manifest.json");'],
          ],
          passes: [
            ["src/storage/kv/store.ts", "const resolve: Resolver = (env) => env.KV_REGION;"],
            ["src/storage/kv/store.ts", "  const region = env.KV_REGION;"],
          ],
        },
      },
    ],
  },
  {
    id: "library-architecture-waituntil-covers-work",
    statement: "The promise a function hands to `waitUntil` shall cover every piece of work the function started.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bvoid\s+[^;]*\.(?:catch|then)\(|(?:^\s*|[;{>]\s*)void\s+[\w$.?]+\(`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*", "src/tooling/**"],
        level: "warn",
        triage:
          "Browser code and a test-time harness run in no isolate that suspends, so either may detach a branch; a detached branch in Worker-executed code is the defect.",
        examples: {
          hits: [
            ["src/logging/sink.ts", "    void flush(batch);"],
            ["src/logging/sink.ts", "  onFull: () => void this.flush(batch),"],
            ["src/logging/sink.ts", "    void flush(batch).catch(() => undefined);"],
          ],
          passes: [
            ["src/logging/sink.ts", "  flush(batch: Batch): void {"],
            ["src/logging/sink.ts", "    ctx.waitUntil(flush(batch).catch(() => undefined));"],
          ],
        },
      },
    ],
  },
  {
    id: "library-architecture-no-ambient-types",
    statement: "Each `tsconfig` file at the repository root shall set `compilerOptions.types` to `[]`, itself or through the file it extends.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
]);
