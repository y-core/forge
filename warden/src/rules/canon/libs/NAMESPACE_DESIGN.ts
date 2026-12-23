import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "namespace-design-named-exports",
    statement: "A barrel shall use named exports only, not a star re-export.",
    detectors: [{ kind: "step", label: "validate-exports" }],
  },
  {
    id: "namespace-design-sealed-barrel",
    statement: "A barrel with no export subpath shall be declared on the gate's sealed-internal allowlist.",
    detectors: [{ kind: "step", label: "validate-exports" }],
  },
  {
    id: "namespace-design-no-sibling-barrel",
    statement:
      "A module shall import another namespace's concrete source file, not its `mod.ts` barrel, outside the exemptions the repository's `docs/` names.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "namespace-design-behaviour-suffix",
    statement:
      "A type of behavior knobs shall take the `Options` suffix, not `Config` or `Definition`, and a declarative shape shall not take `Config`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcreate\w*(?:<[^()]*>)?\([^)]*\b\w+\??:\s*[A-Z]\w*(?:Config|Definition)\b`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "warn",
        triage:
          "A factory whose parameter is validated data, such as a resolved env shape, is correctly `Config`; one taking behavior knobs so named is the defect.",
        examples: {
          hits: [
            ["src/cache/cache.ts", "export function createCache(config: CacheConfig): Cache {"],
            ["src/cache/cache.ts", "export function createCache<T>(config: CacheConfig): Cache<T> {"],
          ],
          passes: [["src/cache/cache.ts", "export function createCache<T>(options: CacheOptions): Cache<T> {"]],
        },
      },
    ],
  },
  {
    id: "namespace-design-type-edge",
    statement: "A type-only import across namespaces shall be declared in the graph as an edge of kind `type`.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "namespace-design-closed-primitives",
    statement: "A foundational primitive shall not import a namespace outside the primitive set.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "namespace-design-subpath-namespace",
    statement: "An agent shall classify a namespace by its published subpath, not by its directory.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
]);
