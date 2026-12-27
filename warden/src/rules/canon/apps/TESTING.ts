import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "apps-testing-exact-header-status",
    statement: "A test shall assert a security header and an HTTP status with exact equality, not a substring match or a range comparison.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`headers\.get\([^)]*\)\)\.(?:not\.)?(?:toContain|toMatch)\(|\.status\)\.(?:not\.)?(?:toBeGreaterThan|toBeLessThan)`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "A header whose value is not deterministic, such as one carrying a nonce or a date, may be matched by pattern; a security header or a status is the defect.",
      },
    ],
  },
  {
    id: "apps-testing-no-mock-library",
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
    id: "apps-testing-split-not-dropped",
    statement:
      "A heavy test inside `unit` shall be split out into a scheduled row of its own, not deleted, skipped, left as a todo, dropped by a focused case or ignored.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|skipIf|fixme|todo|todoIf|if|only)\b|\bx(?:it|test|describe)\(|#\[ignore\]`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx", "*.browser.ts", "*.browser.tsx", "*.spec.ts", "*.rs"],
        level: "warn",
        triage:
          "A skip on one browser engine, written as the case's first line and naming its task, is the sanctioned form; an unconditional skip or a todo drops the test from every run, and an `.only` can drop every other.",
        examples: {
          hits: [
            ["tests/a.test.ts", 'it.skip("x", () => {});'],
            ["tests/a.test.ts", 'it.skipIf(true)("x", () => {});'],
            ["tests/a.test.ts", 'it.todo("x");'],
            ["tests/a.test.ts", 'it.todoIf(true)("x", () => {});'],
            ["tests/a.test.ts", 'it.if(false)("x", () => {});'],
            ["tests/a.test.ts", 'describe.only("x", () => {});'],
            ["tests/a.test.ts", 'xit("x", () => {});'],
            ["tests/browser/a.browser.ts", 'test.skip("x", async () => {});'],
            ["tests/browser/a.browser.ts", 'test.describe.skip("x", () => {});'],
          ],
          passes: [
            ["tests/a.test.ts", 'it("x", () => {});'],
            ["tests/a.test.ts", "process.exit(1);"],
          ],
        },
      },
    ],
  },
  {
    id: "apps-testing-origin-spelling",
    statement:
      "A browser run shall spell each origin as its server's own: `127.0.0.1` for a single Worker, and a distinct host under `.localhost` for each Worker of a run served through `enableLocalOrigins`, never a bare `localhost`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?<![\w.-])localhost\b`,
        paths: ["playwright.config.ts", "tests/"],
        pcre: true,
        level: "warn",
        triage:
          "A hit that is no origin a browser run sends, such as a comment or a log line, is fine; a `*.localhost` host never hits, and a bare `localhost` origin is the defect.",
        examples: {
          hits: [["tests/browser/origin.ts", 'const origin = "https://localhost:8788";']],
          passes: [
            ["tests/browser/origin.ts", 'const origin = "https://auth.localhost:8790";'],
            ["tests/browser/origin.ts", 'const origin = "https://127.0.0.1:8788";'],
          ],
        },
      },
    ],
  },
  {
    id: "apps-testing-port-in-runner",
    statement: "A browser run's port override shall live in the browser runner's config, not in the Worker config.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"port"\s*:|^\s*port\s*=`,
        paths: ["wrangler.jsonc", "wrangler.json", "wrangler.toml"],
        level: "warn",
        triage: "A port outside the `dev` block, such as a container's, is fine; a `dev` port is the override in the wrong file.",
      },
    ],
  },
  {
    id: "apps-testing-ephemeral-port",
    statement: "A server a spec starts per run shall take an ephemeral port, not a number.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bport\s*[:=]\s*[1-9]|\.listen\(\s*[1-9]`,
        paths: ["playwright.config.ts", "tests/"],
        ignoreCase: true,
        level: "warn",
        triage: "A fixed port on a server a human starts or attaches to is legitimate; one on a server the run starts is the defect.",
        examples: {
          hits: [
            ["playwright.config.ts", "  use: { port: 8788 },"],
            ["playwright.config.ts", "const PORT = 8788;"],
            ["tests/browser/a.browser.ts", "server.listen({ port: 8788 });"],
            ["tests/browser/a.browser.ts", "server.listen(8788);"],
          ],
          passes: [
            ["playwright.config.ts", "  use: { port: 0 },"],
            ["tests/browser/a.browser.ts", "server.listen({ port: 0 });"],
          ],
        },
      },
    ],
  },
  {
    id: "apps-testing-no-retries",
    statement: "A browser run shall take no retries.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bretries:\s*[1-9]`,
        paths: ["playwright.config.ts"],
        level: "warn",
        triage: "A hit in a comment is fine; any configured retry count above zero is the defect.",
      },
    ],
  },
  {
    id: "apps-testing-browser-dir-name",
    statement: "A directory a repository dedicates to its browser set shall be named `browser/`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`testDir:\s*["'](?![^"']*\bbrowser/?["'])`,
        paths: ["playwright.config.ts"],
        pcre: true,
        level: "warn",
        triage:
          "A project whose directory holds another set, such as a Worker-runtime suite, is fine; the browser set's own directory under another name is the defect.",
        examples: {
          hits: [["playwright.config.ts", 'const BROWSER_SET = { testDir: "tests/e2e", testMatch: "**/*.browser.ts" };']],
          passes: [["playwright.config.ts", 'const BROWSER_SET = { testDir: "tests/browser", testMatch: "**/*.browser.ts" };']],
        },
      },
    ],
  },
  {
    id: "apps-testing-browser-suffix",
    statement: "A browser spec shall take the `.browser.ts` suffix, never one the unit runner collects.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["']@playwright/test["']`,
        paths: ["."],
        include: ["*.spec.ts", "*.spec.tsx", "*_spec.ts", "*_spec.tsx"],
        level: "fail",
        examples: {
          hits: [["tests/browser/home.spec.ts", 'import { expect, test } from "@playwright/test";']],
          passes: [["tests/browser/home.browser.ts", 'import { expect, test } from "@playwright/test";']],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`\bfrom\s+["']@playwright/test["']`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx", "*_test.ts", "*_test.tsx"],
        level: "warn",
        triage:
          "A set held to its own step under a deliberate tier split keeps `.test.ts`, because its own runner collects it; a browser spec a bare unit run collects is the defect.",
      },
    ],
  },
  {
    id: "apps-testing-no-config-test",
    statement: "A configuration file shall get no test of its own.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["'][^"']*(?:\.config(?:\.[cm]?[jt]s)?|wrangler\.jsonc?)["']`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "A test of the code that reads a config, handed the config as its input, is fine; a test asserting the config's own entries back is the defect.",
        examples: {
          hits: [["tests/steps.test.ts", 'import { stepsConfig } from "../config/steps.config";']],
          passes: [["tests/config.test.ts", 'import { loadConfig } from "../src/app/config";']],
        },
      },
    ],
  },
  {
    id: "apps-testing-escaped-markup",
    statement: "A markup assertion shall expect the escaped form of a special character, not the raw character.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.(?:toBe|toEqual)\((?:"[^"]*<[a-z][^"]*(?:'|&(?!#?\w+;))|\x60[^\x60]*<[a-z][^\x60]*(?:'|&(?!#?\w+;)))`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        pcre: true,
        level: "warn",
        triage:
          "A string that is not rendered markup, such as a log line holding a `<`, is fine; an expected rendering holding a raw apostrophe or ampersand passes only against a renderer that failed to escape.",
        examples: {
          hits: [["src/views/home.test.tsx", 'expect(html).toBe("<td>O\'Brien & Associates</td>");']],
          passes: [
            ["src/views/home.test.tsx", 'expect(html).toBe("<td>O&#39;Brien &amp; Associates</td>");'],
            ["src/app/log.test.ts", 'expect(message).toBe("can\'t parse the body");'],
          ],
        },
      },
    ],
  },
  {
    id: "apps-testing-network-seam-stub",
    statement: "A test shall stub an outbound call at the network seam, not by replacing the service module.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:mock\.module|vi\.mock|jest\.mock)\(`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        level: "warn",
        triage:
          "Replacing a module that is itself the network seam is fine; replacing a service whose logic the test exists to cover is the defect, and a handler test passes a fake service in instead.",
        examples: {
          hits: [["tests/services/mail.test.ts", 'mock.module("../../src/services/mail", () => ({ sendMail: async () => true }));']],
          passes: [["tests/services/mail.test.ts", 'globalThis.fetch = async () => new Response("{}", { status: 200 });']],
        },
      },
    ],
  },
  {
    id: "apps-testing-no-mock-security-primitive",
    statement: "A test shall not mock a security primitive to make itself pass.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:mock\.module|vi\.mock|jest\.mock|spyOn)\([^)]*(?:csrf|auth|session|security|crypto|token|signature|verif|keyring)`,
        paths: ["."],
        include: ["*.test.ts", "*.test.tsx"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A spy that only observes a call and lets the real primitive run is fine; one that answers for a verifier, a token check or a guard is the defect.",
        examples: {
          hits: [
            ["tests/routes/login.test.ts", 'mock.module("@y-core/forge/auth", () => ({ verifySession: async () => ({ ok: true }) }));'],
            ["tests/routes/login.test.ts", 'spyOn(crypto.subtle, "verify").mockResolvedValue(true);'],
          ],
          passes: [["tests/routes/login.test.ts", 'spyOn(console, "log").mockImplementation(() => {});']],
        },
      },
    ],
  },
  {
    id: "apps-testing-no-reuse-server",
    statement: "A browser run shall set `reuseExistingServer` to `false`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`reuseExistingServer:(?!\s*false\b)`,
        paths: ["playwright.config.ts"],
        pcre: true,
        level: "warn",
        triage:
          "A repository that records the exception with its compensating control is fine; any other value lets a run measure the stylesheet a reused server built at boot.",
        examples: {
          hits: [["playwright.config.ts", "reuseExistingServer: !process.env.CI,"]],
          passes: [["playwright.config.ts", "reuseExistingServer: false,"]],
        },
      },
    ],
  },
  {
    id: "apps-testing-declares-gate-scripts",
    statement:
      "An application's `package.json` shall declare `verify:edit`, `verify:review`, `verify:commit` and `verify:push`, running the gate with `--tier static`, `unit`, `runtime` and `scheduled`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
]);
