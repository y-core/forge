import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "code-rules-failing-test-first",
    statement: "An author shall see a test fail for the lack of each behavior a change adds or alters before writing the code that supplies it.",
    detectors: [{ kind: "step", label: "red-proof" }, { kind: "step", label: "red-proof:unpushed" }, { kind: "review" }],
  },
  {
    id: "code-rules-comment-budget",
    statement:
      "A comment in the source tree shall take one of exactly three forms: one line of TSDoc on an exported symbol, the visibility tags, and a rare inline why of one or two lines.",
    detectors: [{ kind: "step", label: "validate-comment-budget" }],
  },
  {
    id: "code-rules-comment-forbidden",
    statement:
      "An author shall not write multi-paragraph TSDoc, an `@example` block, a restatement of the code, a section banner, commented-out code, narration of the obvious, meta-commentary, a defence of an unobservable choice or a TODO.",
    detectors: [{ kind: "step", label: "validate-comment-budget" }],
  },
  {
    id: "code-rules-field-gloss",
    statement:
      "A field's gloss shall earn its one line only by adding a default, a unit, a constraint or a caveat, not by spelling the field name back.",
    detectors: [{ kind: "step", label: "validate-comment-budget" }],
  },
  {
    id: "code-rules-module-state",
    statement: "Code shall not store request-scoped data in a module-level variable.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?:export\s+)?(?:(?:let|var)\s|const\s+\w+\b(?!\s*:\s*(?:readonly\s|Readonly(?:Array|Map|Set)<|Readonly<(?!\s*(?:Weak)?(?:Map|Set)\b))).*=\s*(?:new\s+(?:Weak)?(?:Map|Set)\b(?:<.*>)?\(\)|\{\}|\[\]);?\s*$)`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*", "src/tooling/**", "src/client/**"],
        pcre: true,
        level: "warn",
        triage:
          "A browser-only module holds page-scoped state legitimately (§1e), as does a binding written once at startup, a memo keyed by the object it derives from, or an empty constant nothing writes to; one written per request and read by the next is the defect.",
        examples: {
          hits: [
            ["src/a.ts", "let current: User | undefined;"],
            ["src/a.ts", "const seen = new Set<string>();"],
            ["src/a.ts", "const cache: Record<string, User> = {};"],
            ["src/a.ts", "const queue: Job[] = [];"],
            ["src/a.ts", "let names: readonly string[] = [];"],
            ["src/a.ts", "const cache: Readonly<Map<string, User>> = new Map();"],
            ["src/a.ts", "const seen: Readonly<Set<string>> = new Set();"],
            ["src/a.ts", "const memo: Readonly<WeakMap<Request, User>> = new WeakMap();"],
            ["src/a.ts", "const minted: Readonly<WeakSet<User>> = new WeakSet();"],
          ],
          passes: [
            ["src/a.ts", "const NO_JOBS: readonly Job[] = [];"],
            ["src/a.ts", "const NO_NAMES: ReadonlyArray<string> = [];"],
            ["src/a.ts", "export const NO_USERS: ReadonlyMap<string, User> = new Map();"],
            ["src/a.ts", "const NO_LABELS: Readonly<Record<string, string>> = {};"],
            ["src/a.ts", 'const KINDS = new Set(["a", "b"]);'],
            ["src/a.ts", "  const seen = new Set<string>();"],
          ],
        },
      },
    ],
  },
  {
    id: "code-rules-factory-verb",
    statement: "Code shall name a factory with the `create` prefix, not `make` or `new`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bexport\s+(?:async\s+)?(?:function|const)\s+(?:make|new)[A-Z]`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "warn",
        triage:
          "A function that instantiates nothing — a predicate or a verb that merely starts with the letters — is fine; a factory so named is the defect.",
      },
    ],
  },
  {
    id: "code-rules-validation-facade",
    statement:
      "All validation shall go through the project's validation facade, not the underlying schema library imported directly, in application code, a shared namespace or a test.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "code-rules-directive-reason",
    statement: "A directive's human-readable reason shall be self-contained, not a pointer to a note elsewhere.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`--\s*see\s+(?:the\s+)?(?:note|comment|above|below)`,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.js", "*.mjs", "*.css"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A reason citing a governing document by name and section survives alone and is fine; one pointing at a nearby comment is the defect.",
      },
    ],
  },
  {
    id: "code-rules-config-class-factory",
    statement: "A class holding configuration shall be built through a factory function, not a public constructor.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*(?:export\s+)?(?:abstract\s+)?class\s+\w*(?:Config|Options|Settings)\b`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.fixture.*", "*.d.ts"],
        level: "warn",
        triage:
          "A configuration class whose constructor is private and whose instances come from a factory is compliant, as is a carve-out the repository records; one a caller builds with `new` is the defect.",
        examples: {
          hits: [["src/storage/client.ts", "export class ClientOptions {"]],
          passes: [
            ["src/storage/client.ts", "export class StorageError extends Error {"],
            ["src/storage/client.test.ts", "class ClientOptions {"],
          ],
        },
      },
    ],
  },
  {
    id: "code-rules-fake-capture",
    statement: "A test shall assert the argument a fake captured with an exact `toBe`, not the number of times the fake was called.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`toHaveBeenCalledTimes\([1-9]|(?<!not)\.toHaveBeenCalled(?:Once)?\(\)|\.callCount\b|calls\.length\)\.to(?:Be|Equal|StrictEqual)\([1-9]`,
        pcre: true,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "A spy asserting that a step never ran, where there is no argument to capture, is fine; a count standing in for the captured value is the defect.",
        examples: {
          hits: [
            ["src/session/store.test.ts", "    expect(put).toHaveBeenCalledTimes(1);"],
            ["src/session/store.test.ts", "    expect(put.mock.calls.length).toEqual(1);"],
          ],
          passes: [
            ["src/session/store.test.ts", '    expect(capturedKey).toBe("session:abc123");'],
            ["src/session/store.browser.ts", "    expect(put).toHaveBeenCalledTimes(1);"],
            ["src/session/store.test.ts", "    expect(put).not.toHaveBeenCalled();"],
            ["src/session/store.test.ts", "    expect(put).toHaveBeenCalledTimes(0);"],
          ],
        },
      },
    ],
  },
  {
    id: "code-rules-import-alias",
    statement: "An import alias shall resolve a real name collision, not rename a symbol for taste.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^import\s+(?:type\s+)?\{[^}]*\b\w+\s+as\s+\w+`,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.js", "*.mjs"],
        level: "warn",
        triage:
          "An alias that separates two bindings of one name, such as a wrapper importing the component it wraps or two modules exporting the same name, is fine; one that renames a lone import is the defect. The pattern reads an import written on one line: read the aliases of a longer one by eye.",
        examples: {
          hits: [["src/ui/controls/select.tsx", 'import { Select as CoreSelect } from "../core/select";']],
          passes: [
            ["src/ui/controls/select.tsx", 'import { Select } from "../core/select";'],
            ["src/tooling/gate/checks/paths.ts", 'import * as path from "node:path";'],
            ["src/ui/controls/select.test.tsx", "  const source = 'import { Select as CoreSelect } from \"./select\";';"],
          ],
        },
      },
    ],
  },
  {
    id: "code-rules-named-exports",
    statement:
      "A module shall use named exports, keeping a default export only where an outside runtime or tool reads it: a Worker entry, a lint plugin, or a third-party tool's config or setup module.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^export\s+(?:default\b|\{[^}]*\bas\s+default\b)`,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.js", "*.mjs"],
        exclude: ["*.config.*", "*.setup.ts", "*.workerd.ts"],
        level: "warn",
        triage:
          "A Worker entry, or a file an outside tool reads by its default export, such as an oxlint plugin or a Playwright config or global setup, is fine; a library or application module exporting by default is the defect. The pattern skips `*.config.*`, so `validate-config-files` holds a config module's default.",
        examples: {
          hits: [
            ["src/http/respond.ts", "export { respond as default };"],
            ["src/http/respond.ts", "export default function respond(body: string): Response {"],
          ],
          passes: [
            ["src/http/respond.ts", "export function respond(body: string): Response {"],
            ["config/steps.config.ts", "export const stepsConfig = defineStepsConfig({"],
          ],
        },
      },
    ],
  },
  {
    id: "code-rules-order-independent-tests",
    statement: "A test shall pass whatever order its runner picks.",
    detectors: [{ kind: "step", label: "test" }],
  },
]);
