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
    detectors: [
      { kind: "lint", key: "eslint/no-restricted-imports" },
      {
        kind: "rg",
        pattern: String.raw`from "(?:\.\./)+[a-z][\w-]*(?:/[a-z][\w-]*)*/mod(?:\.tsx?)?"`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "A barrel the repository's `docs/` names as an exemption, a §3c foundational primitive, is correctly imported whole; any other sibling barrel is the defect.",
        examples: {
          hits: [
            ["src/auth/session/cookie.ts", 'import { encode } from "../../codec/mod";'],
            ["src/auth/tokens/codec.ts", 'import { sha256 } from "../../crypto/hash/mod";'],
          ],
          passes: [
            ["src/session/cookie.ts", 'import { encode } from "../codec/encode";'],
            ["src/session/mod.ts", 'export { createSession } from "./session";'],
          ],
        },
      },
    ],
  },
  {
    id: "namespace-design-behaviour-suffix",
    statement:
      "A type of behavior knobs shall take the `Options` suffix, not `Config` or `Definition`, and a declarative shape shall not take `Config`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcreate\w*\([^)]*:\s*\w+(?:Config|Definition)\b`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "warn",
        triage:
          "A factory whose parameter is validated data, such as a resolved env shape, is correctly `Config`; one taking behavior knobs so named is the defect.",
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
