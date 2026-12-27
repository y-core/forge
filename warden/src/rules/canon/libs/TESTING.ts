import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "libs-testing-suite-nesting",
    statement: "A test file shall nest `describe` suites at most two levels deep.",
    detectors: [{ kind: "lint", key: "forge/suite-nesting" }],
  },
  {
    id: "libs-testing-exact-match",
    statement: "A test shall assert markup with `toBe` on the full string or an extracted fragment, not with a substring match.",
    detectors: [{ kind: "lint", key: "forge/exact-markup-assertion" }],
  },
  {
    id: "libs-testing-runner-imports",
    statement: "A test shall import every test utility from the runner itself, not from an assertion or mocking library layered over it.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["'](?:chai|sinon|jest|vitest|@jest/[^"']+|@testing-library/[^"']+)["']`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx", "*.browser.ts", "*.browser.tsx"],
        level: "warn",
        triage: "A browser driver is the one external test dependency allowed; any other assertion or mocking import is the defect.",
      },
    ],
  },
  {
    id: "libs-testing-no-runtime-types",
    statement: "A project shall not add the runtime's published type package, directly or as a transitive dependency of a convenience plugin.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"(?:bun-types|@types/bun)"`,
        paths: ["package.json", "bun.lock"],
        level: "warn",
        triage: "A lock entry is the transitive case and still the defect; a hit only names the package in a script or a comment.",
      },
    ],
  },
  {
    id: "libs-testing-runtime-global-ban",
    statement: "Worker source shall reach no `process`, no `Buffer` and no runtime namespace, as a global or through the module that supplies it.",
    detectors: [
      { kind: "lint", key: "eslint/no-restricted-globals" },
      { kind: "lint", key: "eslint/no-restricted-imports" },
    ],
  },
  {
    id: "libs-testing-no-dom-shim",
    statement: "A project shall not add a DOM shim to the unit runner.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"(?:happy-dom|jsdom|linkedom|domino|@happy-dom/[^"]+)"`,
        paths: ["package.json", "bun.lock"],
        level: "warn",
        triage: "A lock entry pulled in by a tool that never loads it into the unit runner is fine; a shim the runner preloads is the defect.",
        examples: {
          hits: [
            ["package.json", '    "happy-dom": "^15.0.0",'],
            ["package.json", '    "linkedom": "^0.18.0",'],
          ],
          passes: [["package.json", '    "@playwright/test": "1.50.0",']],
        },
      },
    ],
  },
  {
    id: "libs-testing-browser-state",
    statement: "A browser case shall assert a DOM or focus state, not a call count.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`toHaveBeenCalled|\.callCount\b|calls\.length`,
        paths: ["."],
        include: ["*.browser.ts", "*.browser.tsx"],
        level: "warn",
        triage: "A count read to wait for a state the case then asserts is fine; a count that is itself the assertion is the defect.",
      },
    ],
  },
  {
    id: "libs-testing-colocated",
    statement: "Test files shall not go in a top-level `__tests__/` or `tests/` directory.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:describe|it|test)\(`,
        paths: ["."],
        include: ["tests/**/*.test.*", "**/__tests__/**"],
        level: "warn",
        triage: "A fixture application under `tests/`, whose own layout a consumer would use, is fine; a library test placed there is the defect.",
      },
    ],
  },
  {
    id: "libs-testing-concrete-import",
    statement: "A test shall import the concrete source file, not the namespace barrel or the package name.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?:import\b[^;]*\b|\s*\}\s*)from\s+["'](?:(?:\.{1,2}/)+(?:[\w.-]+/)*mod(?:\.tsx?)?|@y-core/[^"']+)["']|^[^"'\x60]*\bimport\(\s*["'](?:\.{1,2}/)+(?:[\w.-]+/)*mod(?:\.tsx?)?["']`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        exclude: ["**/mod.test.ts", "**/mod.*.test.ts"],
        level: "warn",
        triage:
          "A barrel's own test, which exists to hold the published surface, imports the barrel legitimately, and a library's test may import another fleet package it depends on; any other test doing so is the defect.",
        examples: {
          hits: [
            ["src/http/cookie.test.ts", 'import { serializeCookie } from "@y-core/forge/http";'],
            ["src/http/cookie.test.ts", '  const http = await import("./mod");'],
            ["src/session/store.test.ts", 'import { createSession } from "./mod";'],
            ["src/session/store.test.ts", '} from "../mod";'],
          ],
          passes: [
            ["src/session/mod.test.ts", 'import { createSession } from "./mod";'],
            ["src/session/store.test.ts", "  const source = 'import { createSession } from \"./mod\";';"],
          ],
        },
      },
    ],
  },
  {
    id: "libs-testing-no-mock-library",
    statement: "A project shall not install or add a mock library.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"(?:sinon|testdouble|jest-mock|ts-mockito|@sinonjs/[^"]+)"`,
        paths: ["package.json"],
        level: "warn",
        triage: "A hit only names the package in a script or a comment; a dependency entry is the defect.",
      },
    ],
  },
  {
    id: "libs-testing-test-only-unpublished",
    statement: "A module only a test reaches shall not ship in the published package.",
    detectors: [{ kind: "step", label: "validate-packaging" }],
  },
  {
    id: "libs-testing-no-config-test",
    statement: "A project shall not add a test whose subject is a configuration file.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["'][^"']*\.config(?:\.tsx?)?["']`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "A test of the code that reads a config, importing the real config as that code's input, is fine; a test asserting the config's own values back is the defect.",
        examples: {
          hits: [
            ["src/tooling/gate/steps.test.ts", 'import { stepsConfig } from "../../../config/steps.config";'],
            ["src/app/build.test.ts", 'import config from "./vite.config.ts";'],
          ],
          passes: [
            ["src/config/config.test.ts", 'import { defineConfig } from "./config";'],
            ["src/tooling/gate/steps.ts", 'import { stepsConfig } from "../../../config/steps.config";'],
          ],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`\b(?:describe|it|test)\(`,
        paths: ["."],
        include: ["*.config.test.ts", "*.config.test.tsx"],
        level: "warn",
        triage:
          "A `*.config.ts` holding logic, such as a factory, is a module rather than a configuration file and may have a test; a test over declared values is the defect.",
        examples: {
          hits: [["src/tooling/vite.config.test.ts", 'describe("vite config", () => {']],
          passes: [["src/config/config.test.ts", 'describe("defineConfig", () => {']],
        },
      },
    ],
  },
  {
    id: "libs-testing-no-security-mock",
    statement: "A test shall exercise a security primitive's real implementation against a fake binding, not a mock of it.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`mock\.module\(\s*["'][^"']*(?:security|csrf|auth|session|crypto)|spyOn\(\s*crypto\.subtle\b`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "A spy that delegates to the real primitive to record its calls, as a mechanism test does, is fine; a replacement that decides what the primitive answers is the defect.",
        examples: {
          hits: [
            ["src/security/csrf.test.ts", 'await mock.module("./csrf", () => ({ verifyCsrfToken: () => true }));'],
            ["src/auth/session.test.ts", 'spyOn(crypto.subtle, "verify").mockResolvedValue(true);'],
          ],
          passes: [
            ["src/storage/kv/store.test.ts", 'const written = spyOn(console, "log").mockImplementation(() => {});'],
            ["src/security/csrf.ts", 'await mock.module("./csrf", () => ({}));'],
          ],
        },
      },
    ],
  },
  {
    id: "libs-testing-no-dropped-case",
    statement: "A unit test shall not be committed skipped, left as a todo, held behind a condition that never lets it run, or focused.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*(?:(?:it|test|describe)(?:\.\w+)*\.(?:(?:skip|todo|only)\b|(?:skipIf|todoIf)\(true\)|if\(false\))|x(?:it|test|describe)\()`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage: "A skip or a todo whose title names the ledger task that removes it is fine; any other, and every `.only`, is the defect.",
        examples: {
          hits: [
            ["src/a.test.ts", '  it.skip("x", () => {});'],
            ["src/a.test.ts", '  it.todo("x");'],
            ["src/a.test.ts", '  it.skipIf(true)("x", () => {});'],
            ["src/a.test.ts", '  it.todoIf(true)("x", () => {});'],
            ["src/a.test.ts", '  it.if(false)("x", () => {});'],
            ["src/a.test.ts", 'xit("x", () => {});'],
            ["src/a.test.ts", 'describe.only("x", () => {'],
            ["src/a.test.tsx", '  test.only.each([1])("x", () => {});'],
          ],
          passes: [
            ["src/a.test.ts", '  it("x", () => {});'],
            ["src/a.test.ts", "  const source = 'it.skip(\"x\", () => {});';"],
            ["src/a.test.ts", '  it.skipIf(!hasTailwind())("x", () => {});'],
            ["src/a.browser.ts", '    test.skip(browserName === "webkit", "no forced palette");'],
          ],
        },
      },
    ],
  },
  {
    id: "libs-testing-declares-gate-scripts",
    statement:
      "A repository's `package.json` shall declare `verify:edit`, `verify:review`, `verify:commit` and `verify:push`, running the gate with `--tier static`, `unit`, `runtime` and `scheduled`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
]);
