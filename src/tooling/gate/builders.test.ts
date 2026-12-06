import { describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";

import {
  assetManifestStep,
  assetRootStep,
  browserStep,
  browserRequired,
  COMPAT_SERVER,
  bundleShadowStep,
  bundleStep,
  classGroupsStep,
  classOrderStep,
  classTokensStep,
  coLocationStep,
  commentBudgetStep,
  compatibilityStep,
  configFileStep,
  contrastStep,
  crossEngineStep,
  crossEngineTagsStep,
  cssCoverageStep,
  cssSourcesStep,
  cssTokensStep,
  dbSteps,
  designScaleStep,
  declaredImportsStep,
  deployUnarmedStep,
  devBoundaryStep,
  devBundleStep,
  exportsStep,
  exposureStep,
  fadedTextStep,
  formatStep,
  iccProfileStep,
  importBoundaryStep,
  jsxStep,
  lintStep,
  markdownStep,
  menuNamingStep,
  modernCssStep,
  namespaceGraphStep,
  namespaceWatches,
  packagingStep,
  PRIMARY_SERVER,
  secretsBoundaryStep,
  sourceWatches,
  ssrBoundaryStep,
  stubGlobalsStep,
  testStep,
  typeAwareLintStep,
  typecheckStep,
  workerdStep,
} from "./builders";
import { checkBundleShadows } from "./checks/bundle-shadow";
import { checkConfigFiles } from "./checks/config-files";
import { hasTailwind } from "./checks/design-system";
import { gateFixtureRoot } from "./checks/gate.fixture";
import type { PlaywrightServerStatus } from "./checks/types";
import { hasWorkerd } from "./checks/workerd";
import { isCheckStep, requirementsOf } from "./steps";
import type { Step } from "./types";

const EXPORTS = { ".": "./src/mod.ts" };

const GRAPH = { primitives: ["p"], leaf: ["l"], edges: { a: { b: "value" }, b: { c: "type" }, d: { a: "value" } } } as const satisfies Parameters<
  typeof namespaceWatches
>[1];

const playwrightVersion = (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;

const CHECK_STEPS: readonly Step[] = [
  exportsStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, files: ["src"] }),
  namespaceGraphStep({ root: "/nowhere", exports: EXPORTS, graph: { primitives: [], leaf: [], edges: {} } }),
  jsxStep({ root: "/nowhere" }),
  contrastStep({
    root: "/nowhere",
    cssDir: "css",
    tokenFiles: ["css/theme.css"],
    mappingFile: "css/theme.css",
    pairs: [],
    criteria: {},
    palettePath: () => "/nowhere/theme.css",
  }),
  cssSourcesStep({ root: "/nowhere", uiDir: "ui", cssDir: "css", sourceDir: "src", readme: "README.md", packageName: "pkg", exports: {} }),
  assetManifestStep({ root: "/nowhere", assetConfig: "assets.config.ts" }),
  fadedTextStep({ root: "/nowhere", sources: ["src/ui", "!src/ui/design"], pairs: [] }),
];

const COMMAND_STEPS: readonly Step[] = [typecheckStep(), lintStep(), formatStep(), testStep(), browserStep()];

describe("builders — the two step kinds", () => {
  it("makes every check an in-process step, so none needs a spawnable file of its own", () => {
    expect(CHECK_STEPS.filter((step) => !isCheckStep(step))).toEqual([]);
  });

  it("leaves every external tool a spawned command", () => {
    expect(COMMAND_STEPS.filter(isCheckStep)).toEqual([]);
  });

  it("gives every step a label distinct from every other, since a label is an --only token", () => {
    const labels = [...COMMAND_STEPS, ...CHECK_STEPS].map((step) => step.label);

    expect(new Set(labels).size).toBe(labels.length);
  });

  it("labels every check `validate-<what>`", () => {
    expect(CHECK_STEPS.map((step) => step.label)).toEqual([
      "validate-exports",
      "validate-namespace-graph",
      "validate-jsx",
      "validate-contrast",
      "validate-css-sources",
      "validate-asset-manifest",
      "validate-faded-text",
    ]);
  });
});

describe("markdownStep()", () => {
  it("carries an in-process fixer, which the other checks do not", () => {
    expect(typeof markdownStep({ root: "/nowhere" }).fix).toBe("function");
    expect(CHECK_STEPS.filter((step) => isCheckStep(step) && step.fix !== undefined)).toEqual([]);
  });
});

describe("builders — the tool steps", () => {
  it("points the type checker at the whole project, with no source list to drift from lint's", () => {
    expect(typecheckStep().cmd).toEqual(["bun", "check", "--no-script", "--no-pretty"]);
  });

  it("defaults lint to src/ alone", () => {
    expect(lintStep().cmd).toEqual(["oxlint", "--deny-warnings", "src/"]);
  });

  it("defaults format to src/ alone", () => {
    expect(formatStep().cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/"]);
  });

  it("fails lint on a warning, without letting the fixer inherit the flag", () => {
    const lint = lintStep();

    expect(lint.cmd).toContain("--deny-warnings");
    expect(lint.fix).not.toContain("--deny-warnings");
  });

  it("checks formatting without writing, and lets only the fixer write", () => {
    const format = formatStep();

    expect(format.cmd).toContain("--check");
    expect(format.fix).not.toContain("--check");
  });

  it("threads sources through both the lint command and its fixer, so the two cannot diverge", () => {
    const lint = lintStep({ sources: ["src/", "scripts/"] });

    expect(lint.cmd).toEqual(["oxlint", "--deny-warnings", "src/", "scripts/"]);
    expect(lint.fix).toEqual(["oxlint", "--fix", "src/", "scripts/"]);
  });

  it("threads sources through both the format command and its fixer, so the two cannot diverge", () => {
    const format = formatStep({ sources: ["src/", "scripts/"] });

    expect(format.cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/", "scripts/"]);
    expect(format.fix).toEqual(["bun", "fmt", "--no-script", "src/", "scripts/"]);
  });

  // `lint` before `format`: under `--fix` the formatter must write last and own the final layout.
  it("gives lint and format the only fixers, so --fix never rewrites what another step generated", () => {
    expect(COMMAND_STEPS.filter((step) => !isCheckStep(step) && step.fix !== undefined).map((step) => step.label)).toEqual(["lint", "format"]);
  });

  it("tests the whole project when no paths are named", () => {
    expect(testStep().cmd).toEqual(["bun", "test", "--randomize"]);
  });

  it("passes every named test path to one bun test invocation", () => {
    expect(testStep({ sources: ["tests/unit/", "tests/seam/"] }).cmd).toEqual(["bun", "test", "--randomize", "tests/unit/", "tests/seam/"]);
  });

  it("takes a label, so a suite split into sets gets one row per set", () => {
    expect(testStep({ label: "test:seam", sources: ["tests/seam/"] }).label).toBe("test:seam");
  });

  it("runs the files in a random order, so a test leaning on another's leftovers fails", () => {
    expect(testStep().cmd).toContain("--randomize");
  });

  it("runs the files serially unless the caller opts in to one worker per core", () => {
    expect(testStep({ sources: ["src/"] }).cmd).toEqual(["bun", "test", "--randomize", "src/"]);
    expect(testStep({ sources: ["src/"], parallel: true }).cmd).toEqual(["bun", "test", "--randomize", "--parallel", "src/"]);
  });

  it("passes a default per-test timeout to bun test only when the caller sets one", () => {
    expect(testStep({ sources: ["src/"], parallel: true, timeoutMs: 30_000 }).cmd).toEqual([
      "bun",
      "test",
      "--randomize",
      "--parallel",
      "--timeout",
      "30000",
      "src/",
    ]);
    expect(testStep({ sources: ["src/"] }).cmd).not.toContain("--timeout");
  });

  it("refuses a timeout that is not a positive whole number of milliseconds", () => {
    for (const value of [0, -1, 1.5]) {
      expect(() => testStep({ timeoutMs: value })).toThrow(
        new Error(`testStep: timeoutMs is ${value}, and needs a positive whole number of milliseconds`),
      );
    }
    expect(() => testStep({ timeoutMs: 1 })).not.toThrow();
  });

  it("leaves a suite's temp leftovers unjudged unless the caller opts in", () => {
    expect(testStep().leavesNoTemp).toBeUndefined();
    expect(testStep({ leavesNoTemp: true }).leavesNoTemp).toBe(true);
  });

  it("stays the test row when no label is named", () => {
    expect(testStep().label).toBe("test");
    expect(testStep({ sources: ["tests/"] }).label).toBe("test");
  });

  it("gives the suite steps a wider tail than the tool steps, so late noise cannot bury a failure", () => {
    expect(testStep().tail).toBe(120);
    expect(browserStep().tail).toBe(120);
    expect(typecheckStep().tail).toBe(20);
    expect(lintStep().tail).toBe(20);
    expect(formatStep().tail).toBe(20);
  });
});

describe("typeAwareLintStep()", () => {
  it("reports unused suppression directives as errors", () => {
    expect(typeAwareLintStep().cmd).toEqual([
      "oxlint",
      "--type-aware",
      "--deny-warnings",
      "--report-unused-disable-directives-severity",
      "error",
      "src/",
    ]);
  });

  it("has no fixer: a type-aware finding is never safe to rewrite unattended", () => {
    expect(typeAwareLintStep().fix).toBeUndefined();
  });
});

describe("browserStep()", () => {
  it("never widens, because only a runtime row follows the pending changes", () => {
    expect(browserStep().widen).toBeUndefined();
  });

  it("asks Playwright for its JSON report beside the console's failures-only one, through the variable naming the file", () => {
    const results = browserStep().results;

    expect([results?.args, results?.env]).toEqual([["--reporter=failures,json"], "PLAYWRIGHT_JSON_OUTPUT_FILE"]);
  });
});

describe("browserStep() — its command and requirement", () => {
  it("spawns the installed binary under node over the chromium project alone, so the workerd project stays its own row", () => {
    expect(browserStep().cmd).toEqual(["playwright", "test", "--project=chromium"]);
  });

  it("never routes through a resolver that could fetch a binary from the registry", () => {
    expect(browserStep().cmd).not.toContain("bunx");
  });

  it("carries the browser requirement when the caller states none", () => {
    expect(requirementsOf(browserStep())[0]?.probe).toBeFunction();
  });

  it("carries the requirement the caller states over its own", () => {
    const requires = { tool: "Playwright server", hint: "start the sidecar" };

    expect(browserStep({ requires }).requires).toBe(requires);
  });

  it("carries a list of requirements the caller states, in its order", () => {
    const requires = [
      { tool: "cargo", hint: "install rustup" },
      { tool: "Playwright server", hint: "start the sidecar" },
    ];

    expect(browserStep({ requires }).requires).toBe(requires);
  });
});

describe("browserRequired() — no Playwright server named", () => {
  it("fails, so an unset endpoint never falls back to a local browser", () => {
    const requires = browserRequired(PRIMARY_SERVER, { env: {} });

    expect(requires.probe?.()).toBe(false);
    expect([requires.tool, requires.hint]).toEqual([
      "Playwright server",
      "`PW_TEST_CONNECT_WS_ENDPOINT` is unset; set it to the Playwright container's ws:// URL",
    ]);
  });

  it("treats an empty endpoint as unset, the way Playwright does", () => {
    expect(browserRequired(PRIMARY_SERVER, { env: { PW_TEST_CONNECT_WS_ENDPOINT: "" } }).probe?.()).toBe(false);
  });
});

describe("browserRequired() — a Playwright server named by PW_TEST_CONNECT_WS_ENDPOINT", () => {
  const ENDPOINT = "ws://playwright:3000/";

  function sidecar(status: PlaywrightServerStatus, env: Record<string, string> = {}) {
    const calls: { endpoint: string; client: string; headers: Readonly<Record<string, string>> | undefined }[] = [];
    const probes = {
      env: { PW_TEST_CONNECT_WS_ENDPOINT: ENDPOINT, ...env },
      serverStatus: (endpoint: string, client: string, headers?: Readonly<Record<string, string>>) => {
        calls.push({ endpoint, client, headers });
        return Promise.resolve(status);
      },
    };
    return { requires: browserRequired(PRIMARY_SERVER, probes), calls };
  }

  it("names the server as the prerequisite, since under a connection no local browser is launched", () => {
    expect(sidecar({ state: "ready" }).requires.tool).toBe(`Playwright server at ${ENDPOINT}`);
  });

  it("passes with no local engines when the server accepts the connection", async () => {
    expect(await sidecar({ state: "ready" }).requires.probe?.()).toBe(true);
  });

  it("asks the server as the installed @playwright/test, carrying PW_TEST_CONNECT_HEADERS", async () => {
    const { requires, calls } = sidecar({ state: "ready" }, { PW_TEST_CONNECT_HEADERS: '{"x-token":"abc"}' });
    await requires.probe?.();

    expect(calls).toEqual([{ endpoint: ENDPOINT, client: playwrightVersion, headers: { "x-token": "abc" } }]);
  });

  it("fails when the server does not answer, with a hint naming the endpoint and what to check", async () => {
    const { requires } = sidecar({ state: "unreachable", reason: "connect ECONNREFUSED" });

    expect(await requires.probe?.()).toBe(false);
    expect(requires.hint).toBe(
      `nothing answered at ${ENDPOINT} (connect ECONNREFUSED); check the Playwright sidecar is running and that NO_PROXY includes \`playwright\``,
    );
  });

  it("fails on a version mismatch, with a hint naming both versions and the pin that fixes it", async () => {
    const { requires } = sidecar({ state: "mismatch", server: "1.64" });

    expect(await requires.probe?.()).toBe(false);
    expect(requires.hint).toBe(
      `the server runs Playwright 1.64 and \`@playwright/test\` is ${playwrightVersion}; pin \`@playwright/test\` to 1.64`,
    );
  });

  it("fails rather than throwing on unreadable PW_TEST_CONNECT_HEADERS, and names the variable", async () => {
    const { requires, calls } = sidecar({ state: "ready" }, { PW_TEST_CONNECT_HEADERS: "{not json" });

    expect(await requires.probe?.()).toBe(false);
    expect(calls).toEqual([]);
    expect(requires.hint).toContain("PW_TEST_CONNECT_HEADERS");
  });

  it("blames a missing @playwright/test rather than the headers or the sidecar", async () => {
    const probes = {
      env: { PW_TEST_CONNECT_WS_ENDPOINT: "ws://no-client.test:3000/" },
      clientVersion: () => {
        throw new Error("Cannot find package '@playwright/test'");
      },
      serverStatus: () => Promise.resolve({ state: "ready" as const }),
    };
    const requires = browserRequired(PRIMARY_SERVER, probes);

    expect(await requires.probe?.()).toBe(false);
    expect(requires.hint).toBe(
      "`@playwright/test` cannot be resolved (Cannot find package '@playwright/test'); add it as a devDependency at the server's Playwright version",
    );
  });
});

describe("the Playwright rows", () => {
  it("take no `watches`, so no hand-kept list can skip a spec the change reaches", () => {
    const watches = ["src/**"];
    // @ts-expect-error -- a Playwright row's options carry no `watches`; the cast-free call is what a table would write
    const rows = [browserStep({ watches }), crossEngineStep({ watches } as object), workerdStep({ watches } as object)];

    expect(rows.map((step) => [step.label, Object.hasOwn(step, "watches"), step.widen])).toEqual([
      ["test:browser", false, undefined],
      ["test:browser:cross-engine", false, undefined],
      ["test:workerd", false, undefined],
    ]);
  });
});

describe("crossEngineStep()", () => {
  it("runs Firefox and WebKit together through the installed binary, under the label a cron report files them by", () => {
    const step = crossEngineStep();

    expect([step.label, step.cmd]).toEqual(["test:browser:cross-engine", ["playwright", "test", "--project=firefox", "--project=webkit"]]);
  });

  it("never widens, so a cron run covers every spec", () => {
    expect(crossEngineStep().widen).toBeUndefined();
  });

  it("asks Playwright for the JSON report a per-spec failure with its engine is read from", () => {
    expect(crossEngineStep().results).toEqual(browserStep().results);
  });

  it("puts the compat server behind the row, and carries the requirement the caller states", () => {
    const requires = { tool: "Playwright compat server", hint: "start it" };

    expect(requirementsOf(crossEngineStep())[0]?.tool.startsWith("Playwright compat server")).toBe(true);
    expect(crossEngineStep({ requires }).requires).toBe(requires);
  });
});

describe("browserRequired() — Firefox and WebKit on the compat server", () => {
  const PRIMARY = "ws://playwright:3000/";
  const COMPAT = "ws://compat.test:3000/";
  const COMPAT_UNSET = [
    "Playwright compat server",
    "`PLAYWRIGHT_COMPAT_WS_ENDPOINT` is unset; Firefox and WebKit run on the playwright-compat server — start it with `devctl infra up playwright-compat` and set the variable to its ws:// URL",
  ];

  function compat(env: Record<string, string>, status: PlaywrightServerStatus = { state: "ready" }) {
    const calls: { endpoint: string; headers: Readonly<Record<string, string>> | undefined }[] = [];
    const probes = {
      env,
      serverStatus: (endpoint: string, _client: string, headers?: Readonly<Record<string, string>>) => {
        calls.push({ endpoint, headers });
        return Promise.resolve(status);
      },
    };
    return { requires: browserRequired(COMPAT_SERVER, probes), calls };
  }

  it("fails with the compat server's hint when only the primary server is named", async () => {
    const { requires, calls } = compat({ PW_TEST_CONNECT_WS_ENDPOINT: PRIMARY });

    expect(await requires.probe?.()).toBe(false);
    expect([requires.tool, requires.hint]).toEqual(COMPAT_UNSET);
    expect(calls).toEqual([]);
  });

  it("treats an empty compat endpoint as unset", async () => {
    const { requires, calls } = compat({ PW_TEST_CONNECT_WS_ENDPOINT: PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: "" });

    expect(await requires.probe?.()).toBe(false);
    expect([requires.tool, requires.hint]).toEqual(COMPAT_UNSET);
    expect(calls).toEqual([]);
  });

  it("asks the compat server alone, never the primary", async () => {
    const { requires, calls } = compat({ PW_TEST_CONNECT_WS_ENDPOINT: PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT });

    expect(requires.tool).toBe("Playwright compat server at ws://compat.test:3000/");
    expect(await requires.probe?.()).toBe(true);
    expect(calls.map((call) => call.endpoint)).toEqual([COMPAT]);
  });

  it("fails when the compat server does not answer, with a hint naming how to bring it up", async () => {
    const { requires } = compat(
      { PLAYWRIGHT_COMPAT_WS_ENDPOINT: "ws://playwright-compat:3000/" },
      { state: "unreachable", reason: "connect ECONNREFUSED" },
    );

    expect(await requires.probe?.()).toBe(false);
    expect(requires.hint).toBe(
      "nothing answered at ws://playwright-compat:3000/ (connect ECONNREFUSED); check the playwright-compat server is up (`devctl infra up playwright-compat`) and that NO_PROXY includes `playwright-compat`",
    );
  });

  it("carries PW_TEST_CONNECT_HEADERS to the compat server", async () => {
    const { requires, calls } = compat({ PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_HEADERS: '{"x-token":"abc"}' });
    await requires.probe?.();

    expect(calls).toEqual([{ endpoint: COMPAT, headers: { "x-token": "abc" } }]);
  });
});

describe("workerdStep()", () => {
  it("declares no `widen`, as the browser row does not", () => {
    expect(workerdStep().widen).toBeUndefined();
  });

  it("runs the workerd Playwright project under node, where createTestHarness answers HTTP", () => {
    expect(workerdStep().cmd).toEqual(["playwright", "test", "--project=workerd"]);
  });

  it("narrows the project to the sources a caller names", () => {
    expect(workerdStep({ sources: ["tests/runtime/"] }).cmd).toEqual(["playwright", "test", "--project=workerd", "tests/runtime/"]);
  });

  it("never routes through a resolver that could fetch a binary from the registry", () => {
    expect(workerdStep().cmd).not.toContain("bunx");
  });

  it("names the runtime as the prerequisite, not the playwright CLI that is always installed", () => {
    expect(requirementsOf(workerdStep())[0]?.tool).toBe("workerd");
  });

  it("probes for the runtime itself rather than spawning a command that could pass vacuously", () => {
    expect(requirementsOf(workerdStep())[0]?.probe).toBe(hasWorkerd);
  });

  it("leaves a run's temp leftovers unjudged unless the caller opts in", () => {
    expect(workerdStep().leavesNoTemp).toBeUndefined();
    expect(workerdStep({ leavesNoTemp: true }).leavesNoTemp).toBe(true);
  });

  it("declares Playwright's transform cache as a temp entry it keeps by design", () => {
    expect(workerdStep().tempCaches).toEqual(["playwright-transform-cache-*"]);
  });
});

describe("builders — tier", () => {
  it("emits no tier on any step, since a table's tier keys place every row", () => {
    const built: readonly Step[] = [
      ...CHECK_STEPS,
      ...COMMAND_STEPS,
      typeAwareLintStep(),
      crossEngineStep(),
      workerdStep(),
      devBundleStep({ root: "/nowhere" }),
      deployUnarmedStep({ root: "/nowhere" }),
      configFileStep({ root: "/nowhere" }),
      ...dbSteps().static,
      ...dbSteps().runtime,
    ];

    expect(built.filter((step) => "tier" in step).map((step) => step.label)).toEqual([]);
  });
});

describe("bundleStep()", () => {
  const BUNDLE = { root: "/nowhere", entry: "src/lint/mod.ts", bundle: "src/lint/plugin.mjs", fixer: "gen" };

  it("takes a label, so each committed bundle gets a drift row of its own", () => {
    expect([bundleStep("validate-a", BUNDLE).label, bundleStep("validate-b", BUNDLE).label]).toEqual(["validate-a", "validate-b"]);
  });

  it("requires esbuild, naming the command that installs it, and carries no in-process fixer", () => {
    const step = bundleStep("validate-a", BUNDLE);

    expect([requirementsOf(step)[0]?.tool, requirementsOf(step)[0]?.hint, step.fix]).toEqual(["esbuild", "run `bun add -d esbuild`", undefined]);
  });
});

describe("builders — conditional on tailwindcss", () => {
  const conditional = () => [
    classGroupsStep({ root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/class-groups.ts", fixer: "regen" }),
    designScaleStep({ root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/design-scale.ts", fixer: "regen" }),
    classTokensStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/tailwind.css" }),
    cssCoverageStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/tailwind.css" }),
    cssTokensStep({ root: "/nowhere", stylesheet: "css/tailwind.css", cssDir: "css" }),
  ];

  it("names tailwindcss and the command that installs it on every design-system step", () => {
    expect(conditional().map((step) => [step.label, requirementsOf(step)[0]?.tool, requirementsOf(step)[0]?.hint])).toEqual([
      ["validate-class-groups", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-design-scale", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-class-tokens", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-css-coverage", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-css-tokens", "tailwindcss", "run `bun add -d tailwindcss`"],
    ]);
  });

  // The default probe spawns `tailwindcss --version`, and the package has no guaranteed bin — it would
  // report the dependency absent on a machine that has it.
  it("probes for the resolvable package rather than a command that may not exist", () => {
    expect(conditional().every((step) => requirementsOf(step)[0]?.probe === hasTailwind)).toBe(true);
  });

  it("gives each step a requirement of its own, so no two steps alias one record", () => {
    const [first, second] = conditional();

    expect(first?.requires).not.toBe(second?.requires);
  });

  it("attaches the requirement to the contrast step only when it was pointed at a palette", () => {
    const withPalette = contrastStep({
      root: "/nowhere",
      cssDir: "css",
      tokenFiles: [],
      mappingFile: "css/theme.css",
      pairs: [],
      criteria: {},
      palettePath: () => "/nowhere/theme.css",
    });
    const without = contrastStep({ root: "/nowhere", cssDir: "css", tokenFiles: [], mappingFile: "css/theme.css", pairs: [], criteria: {} });

    expect(requirementsOf(withPalette)[0]?.tool).toBe("tailwindcss");
    expect(Object.hasOwn(without, "requires")).toBe(false);
  });

  it("lets a project that vendors the dependency drop it, rather than being gated on probing it", () => {
    const step = classGroupsStep(
      { root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/class-groups.ts", fixer: "regen" },
      { requires: null },
    );

    expect(Object.hasOwn(step, "requires")).toBe(false);
  });
});

describe("builders — config threading", () => {
  it("defers the walk until the runner calls it, so building a table touches no disk", () => {
    expect(() => jsxStep({ root: "/nowhere/forge-no-such-root" })).not.toThrow();
  });

  it("defers the palette resolve too, so a table builds on a machine that cannot resolve one", () => {
    const build = () =>
      contrastStep({
        root: "/nowhere",
        cssDir: "css",
        tokenFiles: [],
        mappingFile: "css/theme.css",
        pairs: [],
        criteria: {},
        palettePath: () => {
          throw new Error("Cannot find package 'tailwindcss'");
        },
      });

    expect(build).not.toThrow();
  });
});

describe("sourceWatches()", () => {
  it("covers each entry and everything beneath it, whatever slashes the entry carries", () => {
    expect(sourceWatches(["src/", "./tests", "README.md"])).toEqual(["src", "src/**", "tests", "tests/**", "README.md", "README.md/**"]);
  });

  it("widens the repository root to every path", () => {
    expect(sourceWatches(["."])).toEqual(["**"]);
    expect(sourceWatches(["./"])).toEqual(["**"]);
  });

  it("drops a `!` exclusion, so the list stays a superset of what the walk reads", () => {
    expect(sourceWatches(["src", "!src/gen"])).toEqual(["src", "src/**"]);
  });

  it("names each glob once", () => {
    expect(sourceWatches(["src", "src/"])).toEqual(["src", "src/**"]);
  });
});

describe("namespaceWatches()", () => {
  it("follows edges of either kind transitively, never against their direction, and adds the primitives", () => {
    expect(namespaceWatches(["a"], GRAPH)).toEqual(["src/a/**", "src/b/**", "src/c/**", "src/p/**"]);
  });

  it("knows a namespace from any place the graph declares it", () => {
    expect(namespaceWatches(["l", "c", "p"], GRAPH)).toEqual(["src/c/**", "src/l/**", "src/p/**"]);
  });

  it("refuses a namespace the graph does not declare", () => {
    expect(() => namespaceWatches(["a", "nope"], GRAPH)).toThrow('"nope", which the namespace graph does not declare');
  });

  it("closes over a cycle in the edges, watching each namespace on it once", () => {
    const cyclic = { primitives: [], leaf: [], edges: { a: { b: "value" }, b: { c: "value" }, c: { a: "type" } } } as const;

    expect(namespaceWatches(["b"], cyclic)).toEqual(["src/a/**", "src/b/**", "src/c/**"]);
  });

  it("follows a primitive's own edges, since the closure starts from every primitive", () => {
    const graph = { primitives: ["p"], leaf: [], edges: { p: { q: "value" }, q: {}, x: {} } } as const;

    expect(namespaceWatches(["x"], graph)).toEqual(["src/p/**", "src/q/**", "src/x/**"]);
  });
});

describe("builders — derived watches", () => {
  const BUNDLE = { root: "/nowhere", entry: "src/lint/mod.ts", bundle: "src/lint/plugin.mjs", fixer: "gen" };
  const CONTRAST = { root: "/nowhere", cssDir: "css", tokenFiles: [], mappingFile: "css/theme.css", pairs: [], criteria: {} };

  it("derives each builder's default from its sources and config files", () => {
    const cases: [Step, readonly string[] | undefined][] = [
      [typecheckStep(), undefined],
      [typeAwareLintStep(), undefined],
      [testStep(), undefined],
      [browserStep(), undefined],
      [workerdStep(), undefined],
      [exportsStep({ root: "/nowhere", packageName: "p", exports: EXPORTS, files: [] }), undefined],
      [namespaceGraphStep({ root: "/nowhere", exports: EXPORTS, graph: { primitives: [], leaf: [], edges: {} } }), undefined],
      [packagingStep({ root: "/nowhere", files: [], exports: EXPORTS, entries: [], required: [] }), undefined],
      [assetRootStep({ root: "/nowhere", assetConfig: "assets.ts" }), undefined],
      [assetManifestStep({ root: "/nowhere", assetConfig: "assets.ts" }), undefined],
      [contrastStep(CONTRAST), undefined],
      [bundleStep("validate-bundle", BUNDLE), undefined],
      [lintStep(), ["src", "src/**", ".oxlintrc*", ".oxlintignore", ".gitignore"]],
      [formatStep({ sources: ["."] }), ["**", ".oxfmtrc*", ".prettierignore", ".gitignore"]],
      [jsxStep({ root: "/nowhere" }), ["src", "src/**"]],
      [menuNamingStep({ root: "/nowhere", sources: ["app/"] }), ["app", "app/**"]],
      [crossEngineTagsStep({ root: "/nowhere", sources: ["app/"] }), ["app", "app/**"]],
      [coLocationStep({ root: "/nowhere", sources: ["src", "warden"] }), ["src", "src/**", "warden", "warden/**"]],
      [commentBudgetStep({ root: "/nowhere", sources: ["src", "!**/.wrangler"] }), ["src", "src/**"]],
      [ssrBoundaryStep({ root: "/nowhere", clientDirs: [], sources: ["src/ui"], entryPoints: [] }), undefined],
      [classOrderStep({ root: "/nowhere", sources: ["src"] }), ["src", "src/**"]],
      [bundleShadowStep({ root: "/nowhere", sources: ["src", "!src/gen"] }), ["src", "src/**"]],
      [modernCssStep({ root: "/nowhere", sources: ["src/ui"] }), ["src/ui", "src/ui/**"]],
      [fadedTextStep({ root: "/nowhere", sources: ["src/ui", "!src/ui/design"], pairs: [] }), ["src/ui", "src/ui/**"]],
      [importBoundaryStep({ root: "/nowhere", guarded: ["src/tooling"] }), undefined],
      [secretsBoundaryStep({ root: "/nowhere" }), undefined],
      [devBoundaryStep({ root: "/nowhere" }), ["src", "src/**", "wrangler.jsonc", "package.json"]],
      [devBoundaryStep({ root: "/nowhere", workerConfig: "app/wrangler.jsonc" }), ["src", "src/**", "app/wrangler.jsonc", "package.json"]],
      [devBoundaryStep({ root: "/nowhere", workerConfig: null }), ["src", "src/**", "package.json"]],
      [
        stubGlobalsStep({ root: "/nowhere", stubs: [".types"], shared: [], sources: ["src", "!src/dev"] }),
        [".types", ".types/**", "src", "src/**"],
      ],
      [declaredImportsStep({ root: "/nowhere", sources: ["src", "!src/gen"] }), ["src", "src/**", "package.json", "tsconfig*.json"]],
      [classTokensStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/t.css" }), ["src/ui", "src/ui/**", "**/*.css"]],
      [classGroupsStep({ root: "/nowhere", stylesheet: "css/t.css", table: "src/groups.ts", fixer: "regen" }), ["**/*.css", "src/groups.ts"]],
      [designScaleStep({ root: "/nowhere", stylesheet: "css/t.css", table: "src/scale.ts", fixer: "regen" }), ["**/*.css", "src/scale.ts"]],
      [cssTokensStep({ root: "/nowhere", stylesheet: "css/t.css", cssDir: "css" }), ["**/*.css"]],
      [iccProfileStep({ root: "/nowhere", profile: "pdf/p.icc", module: "pdf/icc.ts" }), ["pdf/p.icc", "pdf/icc.ts"]],
      [
        cssSourcesStep({
          root: "/nowhere",
          uiDir: "src/ui",
          cssDir: "src/ui/css",
          sourceDir: "src",
          readme: "src/ui/README.md",
          packageName: "pkg",
          exports: {},
        }),
        ["src/ui", "src/ui/**", "src/ui/css", "src/ui/css/**", "src", "src/**", "src/ui/README.md", "src/ui/README.md/**"],
      ],
      [exposureStep({ root: "/nowhere" }), ["wrangler.jsonc"]],
      [compatibilityStep({ root: "/nowhere", workerConfigs: ["app.jsonc", "sandbox/wrangler.jsonc"] }), ["app.jsonc", "sandbox/wrangler.jsonc"]],
    ];

    for (const [step, watches] of cases) {
      expect([step.label, step.watches]).toEqual([step.label, watches]);
    }
  });

  it("reads only markdown for the markdown row, in each shape an entry takes", () => {
    expect(markdownStep({ root: "/nowhere" }).watches).toEqual(["src/**/*.md"]);
    expect(markdownStep({ root: "/nowhere", sources: [".", "./docs/", "README.md", "!docs/gen"] }).watches).toEqual([
      "**/*.md",
      "docs/**/*.md",
      "README.md",
    ]);
  });

  it("replaces a derived default with the caller's, and drops it on null", () => {
    expect(jsxStep({ root: "/nowhere" }, { watches: ["app/**"] }).watches).toEqual(["app/**"]);
    expect(lintStep({ watches: ["x/**"] }).watches).toEqual(["x/**"]);
    expect(Object.hasOwn(jsxStep({ root: "/nowhere" }, { watches: null }), "watches")).toBe(false);
    expect(Object.hasOwn(formatStep({ watches: null }), "watches")).toBe(false);
  });

  it("labels the deploy-unarmed row and declares it no watches, so it runs on every change", () => {
    const step = deployUnarmedStep({ root: "/nowhere" });
    expect([step.label, step.watches]).toEqual(["validate-deploy-unarmed", undefined]);
  });

  it("declares watches on a builder that derives none", () => {
    expect(typecheckStep({ watches: ["src/**"] }).watches).toEqual(["src/**"]);
    expect(contrastStep(CONTRAST, { watches: ["css/**"] }).watches).toEqual(["css/**"]);
  });

  it("watches the root and every namespace `exercises` reaches through the graph on every db row, primitives included", () => {
    const watched = ["src/a/**", "src/b/**", "src/c/**", "src/p/**", "db/fixture/**"];

    const db = dbSteps({ root: "db/fixture/", exercises: ["a"], graph: GRAPH });

    expect([...db.static, ...db.runtime].map((step) => step.watches)).toEqual([watched, watched, watched, watched]);
  });

  it("watches every change for a db row with no `exercises`, or whose root is the project itself", () => {
    const watching = (db: ReturnType<typeof dbSteps>) => [...db.static, ...db.runtime].map((step) => Object.hasOwn(step, "watches"));

    expect(watching(dbSteps())).toEqual([false, false, false, false]);
    expect(watching(dbSteps({ root: "db/fixture" }))).toEqual([false, false, false, false]);
    expect(watching(dbSteps({ root: "/app", exercises: ["a"], graph: GRAPH }))).toEqual([false, false, false, false]);
  });

  it("traces the source file its command runs, resolved from the gate's root, and nothing for a bare binary", async () => {
    const {
      static: [digests],
      runtime: [lint, replay, types],
    } = dbSteps({ forge: ["bun", "run", "./bin.ts"] });
    const root = gateFixtureRoot({ "bin.ts": 'import { a } from "./lib/a";\nexport { a };\n', "lib/a.ts": "export const a = 1;\n" });

    expect(await lint.widen?.(root)).toEqual(["bin.ts", "lib/a.ts"]);
    expect([digests.widen, replay.widen, types.widen].every((widen) => widen === lint.widen)).toBe(true);
    const db = dbSteps();
    expect([...db.static, ...db.runtime].map((step) => step.widen)).toEqual([undefined, undefined, undefined, undefined]);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps every row with the forge version installed under the gate's root, through one shared function", () => {
    const db = dbSteps();
    const rows = [...db.static, ...db.runtime];
    const root = gateFixtureRoot({ "node_modules/@y-core/forge/package.json": '{"version":"0.7.8"}' });

    expect(rows.map((step) => step.stamp?.(root))).toEqual(["0.7.8", "0.7.8", "0.7.8", "0.7.8"]);
    expect(rows.every((step) => step.stamp === rows[0]?.stamp)).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps nothing where no forge is installed, as in forge's own repository", () => {
    const root = gateFixtureRoot();

    expect(dbSteps().runtime[0].stamp?.(root)).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws when the installed forge manifest names no version", () => {
    const root = gateFixtureRoot({ "node_modules/@y-core/forge/package.json": '{"name":"@y-core/forge"}' });

    expect(() => dbSteps().runtime[0].stamp?.(root)).toThrow("node_modules/@y-core/forge/package.json names no version");
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses a namespace the graph does not declare, and `exercises` without a graph", () => {
    expect(() => dbSteps({ root: "/app", exercises: ["a", "nope"], graph: GRAPH })).toThrow(
      'dbSteps: `exercises` names "nope", which the namespace graph does not declare',
    );
    expect(() => dbSteps({ root: "db", exercises: ["a"] })).toThrow("needs the `graph`");
  });

  it("puts the lint, the replay and the row-types check in runtime behind workerd, and the digests in static", () => {
    const db = dbSteps();

    expect([db.static.map((step) => step.label), db.runtime.map((step) => step.label)]).toEqual([
      ["db:schema:digests"],
      ["db:lint", "db:schema", "db:types"],
    ]);
    expect([...db.static, ...db.runtime].map((step) => requirementsOf(step)[0]?.tool)).toEqual([undefined, "workerd", "workerd", "workerd"]);
  });

  it("passes --root and the forge command to every row", () => {
    const db = dbSteps({ root: "app", forge: ["bun", "x"] });

    expect([...db.static, ...db.runtime].map((step) => step.cmd.join(" "))).toEqual([
      "bun x db schema check --root app",
      "bun x db lint --root app",
      "bun x db schema check --replay --root app",
      "bun x db types --check --root app",
    ]);
  });
});

describe("configFileStep()", () => {
  it("labels the row validate-config-files and watches everything under `config/`, with no prerequisite", () => {
    const step = configFileStep({ root: "/nowhere" });

    expect([step.label, step.watches, Object.hasOwn(step, "requires")]).toEqual(["validate-config-files", ["config/**"], false]);
  });

  it("replaces its watches with the caller's", () => {
    expect(configFileStep({ root: "/nowhere" }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("declares no watches under `baseline`, since the Worker program it scans reaches `.types/` and whatever its imports reach", () => {
    expect(Object.hasOwn(configFileStep({ root: "/nowhere", baseline: true }), "watches")).toBe(false);
  });

  it("declares no watches for a named Worker program, however narrow its directory", () => {
    expect(Object.hasOwn(configFileStep({ root: "/nowhere", workerPrograms: ["tests/fixtures/x/tsconfig.json"] }), "watches")).toBe(false);
  });

  it("watches the tool configs and both tsconfigs under `baseline` when no Worker program is scanned", () => {
    expect(configFileStep({ root: "/nowhere", baseline: true, workerPrograms: [] }).watches).toEqual([
      "config/**",
      ".oxlintrc.json*",
      ".oxfmtrc.json*",
      "tsconfig.json*",
      "tsconfig.node.json",
      ".gitignore",
      "tests/**",
      "playwright.config.ts",
    ]);
  });

  it("still takes the caller's watches over a scanned Worker program", () => {
    expect(configFileStep({ root: "/nowhere", baseline: true }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("runs the config-file check over the root it was given", async () => {
    const root = gateFixtureRoot({ "config/x.config.ts": 'import { defineX } from "x";\nexport default defineX({});\n' });

    expect(await configFileStep({ root }).run("static")).toEqual(checkConfigFiles({ root }));
    rmSync(root, { recursive: true, force: true });
  });
});

describe("bundleShadowStep()", () => {
  it("labels the row validate-bundle-shadows, as an in-process check with no prerequisite", () => {
    const step = bundleShadowStep({ root: "/nowhere", sources: ["src"] });

    expect([step.label, isCheckStep(step), Object.hasOwn(step, "requires"), Object.hasOwn(step, "fix")]).toEqual([
      "validate-bundle-shadows",
      true,
      false,
      false,
    ]);
  });

  it("replaces its watches with the caller's", () => {
    expect(bundleShadowStep({ root: "/nowhere", sources: ["src"] }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("runs the shadow check over the root and sources it was given, refusing a reached `.mjs`", async () => {
    const root = gateFixtureRoot({ "src/a.ts": "", "src/a.mjs": "", "src/b.ts": 'import "./a";\n' });
    const result = await bundleShadowStep({ root, sources: ["src"] }).run("static");

    expect([result.ok, result.findings.map((finding) => `${finding.file}:${finding.line}`)]).toEqual([false, ["src/b.ts:1"]]);
    expect(result).toEqual(checkBundleShadows({ root, sources: ["src"] }));
    rmSync(root, { recursive: true, force: true });
  });
});
