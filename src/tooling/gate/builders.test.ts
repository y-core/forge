import { describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { gitIn, worktreeFixture } from "../cli/worktree.fixture";
import {
  createAssetManifestStep,
  createChangelogCoverageStep,
  createCheckStep,
  createDocSymbolsStep,
  createAssetRootStep,
  createBarrelDisciplineStep,
  createBrowserStep,
  createBrowserRequirement,
  COMPAT_SERVER,
  createBundleShadowStep,
  createBundleStep,
  createClassGroupsStep,
  createClassOrderStep,
  createClassTokensStep,
  createCoLocationStep,
  createCommentBudgetStep,
  createCompatibilityStep,
  createConfigFileStep,
  createContrastStep,
  createCrossEngineStep,
  createCrossEngineTagsStep,
  createCssCoverageStep,
  createCssSourcesStep,
  createCssTokensStep,
  createDbSteps,
  createDesignScaleStep,
  createDeclaredImportsStep,
  createDeployUnarmedStep,
  createDevBoundaryStep,
  createDevBundleStep,
  createExportsStep,
  createExposureStep,
  createFadedTextStep,
  createFormatStep,
  createIccProfileStep,
  createImportBoundaryStep,
  createJsxStep,
  createLintStep,
  createMarkdownStep,
  createMenuNamingStep,
  createModernCssStep,
  createNamespaceGraphStep,
  createNoBuildStep,
  deriveNamespaceWatches,
  createPackagingStep,
  createPlaywrightProjectStep,
  createPlaywrightSetStep,
  createQueryBudgetStep,
  PRIMARY_SERVER,
  createSecretsBoundaryStep,
  createServiceWorkerStep,
  deriveSourceWatches,
  createSsrBoundaryStep,
  createStraySecretFilesStep,
  createStubGlobalsStep,
  createTestStep,
  createTypeAwareLintStep,
  createTypecheckStep,
  createUnusedExportsStep,
  createReachableFilesStep,
  createRedProofStep,
  createWorkerdStep,
} from "./builders";
import { checkBundleShadows } from "./checks/bundle-shadow";
import { checkConfigFiles } from "./checks/config-files";
import { hasTailwind } from "./checks/design-system";
import { gateFixtureRoot } from "./checks/gate.fixture";
import type { PlaywrightServerStatus } from "./checks/types";
import { hasWorkerd } from "./checks/workerd";
import { createCheckResult } from "./finding";
import { proveHead } from "./red-proof/red-proof.fixture";
import { isCheckStep, listRequirements, selectStepRuns } from "./steps";
import { resolveTiers } from "./tiers";
import type { Step, StepOptions } from "./types";

const EXPORTS = { ".": "./src/mod.ts" };

const GRAPH = { primitives: ["p"], leaf: ["l"], edges: { a: { b: "value" }, b: { c: "type" }, d: { a: "value" } } } as const satisfies Parameters<
  typeof deriveNamespaceWatches
>[1];

const playwrightVersion = (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;

const CHECK_STEPS: readonly Step[] = [
  createExportsStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, files: ["src"] }),
  createNamespaceGraphStep({ root: "/nowhere", exports: EXPORTS, graph: { primitives: [], leaf: [], edges: {} } }),
  createBarrelDisciplineStep({ root: "/nowhere", exports: EXPORTS }),
  createJsxStep({ root: "/nowhere" }),
  createContrastStep({
    root: "/nowhere",
    cssDir: "css",
    tokenFiles: ["css/theme.css"],
    mappingFile: "css/theme.css",
    pairs: [],
    criteria: {},
    palettePath: () => "/nowhere/theme.css",
  }),
  createCssSourcesStep({ root: "/nowhere", uiDir: "ui", cssDir: "css", sourceDir: "src", readme: "README.md", packageName: "pkg", exports: {} }),
  createAssetManifestStep({ root: "/nowhere", assetConfig: "assets.config.ts" }),
  createFadedTextStep({ root: "/nowhere", sources: ["src/ui", "!src/ui/design"], pairs: [] }),
];

const COMMAND_STEPS: readonly Step[] = [createTypecheckStep(), createLintStep(), createFormatStep(), createTestStep(), createBrowserStep()];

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
      "validate-barrel-discipline",
      "validate-jsx",
      "validate-contrast",
      "validate-css-sources",
      "validate-asset-manifest",
      "validate-faded-text",
    ]);
  });
});

describe("createReachableFilesStep()", () => {
  it("labels its row `validate-reachable-files`", () => {
    expect(createReachableFilesStep({ root: "/nowhere", sources: ["src"] }).label).toBe("validate-reachable-files");
  });
});

describe("createRedProofStep()", () => {
  it("needs the parser, watches its sources, names no stamp, and runs the check it is given", async () => {
    const step = createRedProofStep({ root: "/nowhere", sources: ["src", "!src/gen"] });
    expect([step.label, step.judgesChange, step.stamp, step.watches, listRequirements(step).map(({ tool, hint }) => [tool, hint])]).toEqual([
      "red-proof",
      true,
      undefined,
      ["src", "src/**"],
      [["oxc-parser", "run `bun add -d oxc-parser`"]],
    ]);
    expect((await step.run()).findings[0]?.message).toContain("`sources` matched no module");
  });

  it("prints progress to stderr, and leaves it to a stated `onProgress`", async () => {
    const root = worktreeFixture({
      "src/a.ts": "export const a = (): number => 1;\n",
      "src/a.test.ts": 'import { it } from "bun:test";\nimport "./a";\nit("a", () => {});\n',
    });
    proveHead(root);
    writeFileSync(join(root, "src/a.ts"), "export const a = (): number => 2;\n");
    const [out, err] = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
    const lines: string[] = [];
    try {
      const config = { root, sources: ["src"], workers: 1 };
      await createRedProofStep(config).run();
      await createRedProofStep({ ...config, onProgress: (line) => void lines.push(line) }).run();
      const said = "no test notices src/a.ts:1 `export const a = (): number => 2;` put back to its old text";
      expect([err.mock.calls, lines, out.mock.calls]).toEqual([[[`red-proof: ${said}`]], [said], []]);
    } finally {
      out.mockRestore();
      err.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createChangelogCoverageStep()", () => {
  it("declares no watches, since it reads every exports target and git's HEAD, so --affected never skips it", () => {
    const step = createChangelogCoverageStep({ root: "/nowhere", packageName: "@acme/kit" });
    expect([step.watches, step.judgesChange]).toEqual([undefined, true]);
  });
});

describe("createDocSymbolsStep()", () => {
  it("watches package.json, every barrel target of any name, the docs, the sources and the changelog", () => {
    const step = createDocSymbolsStep({
      root: "/nowhere",
      exports: { "./a": "./src/a/mod.ts", "./h": { import: "./src/testing/harness.ts" }, "./css": "./a.css" },
      docs: ["docs"],
      sources: ["config"],
      changelog: "CHANGELOG.md",
    });

    expect(step.watches).toEqual(["package.json", "src/a/mod.ts", "src/testing/harness.ts", "docs/**/*.md", "config", "config/**", "CHANGELOG.md"]);
  });
});

describe("createDocSymbolsStep() — the release tag it reads its exports from", () => {
  const stampAt = async (root: string, options: { releaseTagPrefix?: string } = { releaseTagPrefix: "v" }): Promise<string | undefined> =>
    createDocSymbolsStep({ root, exports: {}, docs: ["docs"], ...options }).stamp?.(root);

  it("stamps the latest tag's name and commit, which no tree hash sees", async () => {
    const root = worktreeFixture({ "package.json": "{}\n" });
    try {
      const stamps = [await stampAt(root)];
      for (const args of [
        ["tag", "v1.0.0"],
        ["commit", "-q", "--allow-empty", "-m", "second"],
        ["tag", "v1.0.1"],
        ["tag", "other"],
      ]) {
        gitIn(root, args);
        stamps.push(await stampAt(root));
      }
      const [none, first, untagged, second, other] = stamps;
      gitIn(root, ["tag", "-d", "v1.0.1"]);
      const back = await stampAt(root);
      gitIn(root, ["commit", "-q", "--allow-empty", "-m", "next"]);
      gitIn(root, ["tag", "-f", "v1.0.0"]);
      const moved = await stampAt(root);

      expect([none, typeof first, back === first, moved === first]).toEqual(["none", "string", true, false]);
      expect([untagged === first, second === first, other === second]).toEqual([true, false, true]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stamps nothing without `releaseTagPrefix`, since it then reads no tag", async () => {
    expect(await stampAt("/nowhere", {})).toBeUndefined();
  });
});

describe("the rows that judge a build git ignores", () => {
  it("run every time, so each may read its tier", () => {
    const rows = [
      createAssetManifestStep({ root: "/nowhere", assetConfig: "assets.config.ts" }),
      createServiceWorkerStep({ root: "/nowhere", assetConfig: "assets.config.ts" }),
    ];

    expect(rows.map((step) => [step.label, step.everyRun])).toEqual([
      ["validate-asset-manifest", true],
      ["validate-service-worker", true],
    ]);
  });
});

describe("createMarkdownStep()", () => {
  it("carries an in-process fixer, which the other checks do not", () => {
    expect(typeof createMarkdownStep({ root: "/nowhere" }).fix).toBe("function");
    expect(CHECK_STEPS.filter((step) => isCheckStep(step) && step.fix !== undefined)).toEqual([]);
  });
});

describe("builders — the tool steps", () => {
  it("points the type checker at the whole project, with no source list to drift from lint's", () => {
    expect(createTypecheckStep().cmd).toEqual(["bun", "check", "--no-script", "--no-pretty"]);
  });

  it("defaults lint to src/ alone", () => {
    expect(createLintStep().cmd).toEqual(["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--max-warnings=0", "src/"]);
  });

  it("defaults format to src/ alone", () => {
    expect(createFormatStep().cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/"]);
  });

  it("fails lint on a warning, without letting the fixer inherit the flag", () => {
    const lint = createLintStep();

    expect({ cmd: lint.cmd.includes("--max-warnings=0"), fix: lint.fix?.includes("--max-warnings=0") }).toEqual({ cmd: true, fix: false });
  });

  const configured = (argv: readonly string[] | undefined): { config: string | undefined; noScript: boolean } => ({
    config: argv?.[argv.indexOf("-c") + 1],
    noScript: argv?.includes("--no-script") ?? false,
  });

  const linterRuns: { name: string; argv: () => readonly string[] | undefined }[] = [
    { name: "the lint command", argv: () => createLintStep().cmd },
    { name: "the lint fixer", argv: () => createLintStep().fix },
    { name: "the type-aware lint command", argv: () => createTypeAwareLintStep().cmd },
  ];

  for (const { name, argv } of linterRuns) {
    it(`points ${name} at the root .oxlintrc.json and runs no package.json script of the same name`, () => {
      expect(configured(argv())).toEqual({ config: ".oxlintrc.json", noScript: true });
    });
  }

  it("reports a stale suppression directive only on the type-aware run, the superset that can tell one apart", () => {
    const flag = "--report-unused-disable-directives-severity";

    expect({ typeAware: createTypeAwareLintStep().cmd.includes(flag), plain: createLintStep().cmd.includes(flag) }).toEqual({
      typeAware: true,
      plain: false,
    });
  });

  it("checks formatting without writing, and lets only the fixer write", () => {
    const format = createFormatStep();

    expect(format.cmd).toContain("--check");
    expect(format.fix).not.toContain("--check");
  });

  it("threads sources through both the lint command and its fixer, so the two cannot diverge", () => {
    const lint = createLintStep({ sources: ["src/", "scripts/"] });

    expect(lint.cmd).toEqual(["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--max-warnings=0", "src/", "scripts/"]);
    expect(lint.fix).toEqual(["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--fix", "src/", "scripts/"]);
  });

  it("threads sources through both the format command and its fixer, so the two cannot diverge", () => {
    const format = createFormatStep({ sources: ["src/", "scripts/"] });

    expect(format.cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/", "scripts/"]);
    expect(format.fix).toEqual(["bun", "fmt", "--no-script", "src/", "scripts/"]);
  });

  it("gives lint and format the only fixers, so --fix never rewrites what another step generated", () => {
    expect(COMMAND_STEPS.filter((step) => !isCheckStep(step) && step.fix !== undefined).map((step) => step.label)).toEqual(["lint", "format"]);
  });

  it("tests the whole project when no paths are named", () => {
    expect(createTestStep().cmd).toEqual(["bun", "test", "--randomize"]);
  });

  it("passes every named test path to one bun test invocation", () => {
    expect(createTestStep({ sources: ["tests/unit/", "tests/seam/"] }).cmd).toEqual(["bun", "test", "--randomize", "tests/unit/", "tests/seam/"]);
  });

  it("takes a label, so a suite split into sets gets one row per set", () => {
    expect(createTestStep({ label: "test:seam", sources: ["tests/seam/"] }).label).toBe("test:seam");
  });

  it("runs the files in a random order, so a test leaning on another's leftovers fails", () => {
    expect(createTestStep().cmd).toContain("--randomize");
  });

  it("runs the files serially unless the caller opts in to one worker per core", () => {
    expect(createTestStep({ sources: ["src/"] }).cmd).toEqual(["bun", "test", "--randomize", "src/"]);
    expect(createTestStep({ sources: ["src/"], parallel: true }).cmd).toEqual(["bun", "test", "--randomize", "--parallel", "src/"]);
  });

  it("passes a default per-test timeout to bun test only when the caller sets one", () => {
    expect(createTestStep({ sources: ["src/"], parallel: true, timeoutMs: 30_000 }).cmd).toEqual([
      "bun",
      "test",
      "--randomize",
      "--parallel",
      "--timeout",
      "30000",
      "src/",
    ]);
    expect(createTestStep({ sources: ["src/"] }).cmd).not.toContain("--timeout");
  });

  it("refuses a timeout that is not a positive whole number of milliseconds", () => {
    for (const value of [0, -1, 1.5]) {
      expect(() => createTestStep({ timeoutMs: value })).toThrow(
        new Error(`createTestStep: timeoutMs is ${value}, and needs a positive whole number of milliseconds`),
      );
    }
    expect(() => createTestStep({ timeoutMs: 1 })).not.toThrow();
  });

  it("leaves a suite's temp leftovers unjudged unless the caller opts in", () => {
    expect(createTestStep().leavesNoTemp).toBeUndefined();
    expect(createTestStep({ leavesNoTemp: true }).leavesNoTemp).toBe(true);
  });

  it("stays the test row when no label is named", () => {
    expect(createTestStep().label).toBe("test");
    expect(createTestStep({ sources: ["tests/"] }).label).toBe("test");
  });

  it("gives the suite steps a wider tail than the tool steps, so late noise cannot bury a failure", () => {
    expect(createTestStep().tail).toBe(120);
    expect(createBrowserStep().tail).toBe(120);
    expect(createTypecheckStep().tail).toBe(20);
    expect(createLintStep().tail).toBe(20);
    expect(createFormatStep().tail).toBe(20);
  });
});

describe("createTypeAwareLintStep()", () => {
  it("reports unused suppression directives as errors", () => {
    expect(createTypeAwareLintStep().cmd).toEqual([
      "bun",
      "lint",
      "--no-script",
      "-c",
      ".oxlintrc.json",
      "--type-aware",
      "--max-warnings=0",
      "--report-unused-disable-directives-severity",
      "error",
      "src/",
    ]);
  });

  it("has no fixer: a type-aware finding is never safe to rewrite unattended", () => {
    expect(createTypeAwareLintStep().fix).toBeUndefined();
  });
});

describe("createBrowserStep()", () => {
  it("never widens, because only a runtime row follows the pending changes", () => {
    expect(createBrowserStep().widen).toBeUndefined();
  });

  it("asks Playwright for its JSON report beside the console's failures-only one, through the variable naming the file", () => {
    const results = createBrowserStep().results;

    expect([results?.args, results?.env]).toEqual([["--reporter=failures,json"], "PLAYWRIGHT_JSON_OUTPUT_FILE"]);
  });
});

describe("createBrowserStep() — its command and requirement", () => {
  it("spawns the installed binary under node over the chromium project alone, so the workerd project stays its own row", () => {
    expect(createBrowserStep().cmd).toEqual(["playwright", "test", "--project=chromium"]);
  });

  it("never routes through a resolver that could fetch a binary from the registry", () => {
    expect(createBrowserStep().cmd).not.toContain("bunx");
  });

  it("carries the browser requirement when the caller states none", () => {
    expect(listRequirements(createBrowserStep())[0]?.probe).toBeFunction();
  });

  it("carries the requirement the caller states over its own", () => {
    const requires = { tool: "Playwright server", hint: "start the sidecar" };

    expect(createBrowserStep({ requires }).requires).toBe(requires);
  });

  it("carries a list of requirements the caller states, in its order", () => {
    const requires = [
      { tool: "cargo", hint: "install rustup" },
      { tool: "Playwright server", hint: "start the sidecar" },
    ];

    expect(createBrowserStep({ requires }).requires).toBe(requires);
  });
});

describe("createPlaywrightProjectStep()", () => {
  it("spawns the installed binary under node over the named project alone", () => {
    expect(createPlaywrightProjectStep({ project: "integration" }).cmd).toEqual(["playwright", "test", "--project=integration"]);
  });

  it("never routes through a resolver that could fetch a binary from the registry", () => {
    expect(createPlaywrightProjectStep({ project: "integration" }).cmd).not.toContain("bunx");
  });

  it("carries the primary Playwright server's requirement when the caller states none", () => {
    const [requirement] = listRequirements(createPlaywrightProjectStep({ project: "integration" }));

    expect(requirement?.tool).toBe(listRequirements(createBrowserStep())[0]?.tool);
    expect(requirement?.probe).toBeFunction();
  });

  it("carries the requirement the caller states over its own", () => {
    const requires = { tool: "Playwright server", hint: "start the sidecar" };

    expect(createPlaywrightProjectStep({ project: "integration", requires }).requires).toBe(requires);
  });

  it("labels the row test:<project> unless a label is given", () => {
    expect(createPlaywrightProjectStep({ project: "integration" }).label).toBe("test:integration");
    expect(createPlaywrightProjectStep({ project: "integration", label: "test:two-workers" }).label).toBe("test:two-workers");
  });

  it("reports through Playwright's JSON results, keeps a 120-line tail and declares no watches", () => {
    const step = createPlaywrightProjectStep({ project: "integration" });

    expect([step.results, step.tail, step.watches]).toEqual([createBrowserStep().results, 120, undefined]);
  });

  for (const project of ["chromium", "firefox", "webkit", "workerd", "Chromium", "WEBKIT", "Workerd"]) {
    it(`refuses the ${project} project, which has its own builder in any letter case`, () => {
      expect(() => createPlaywrightProjectStep({ project })).toThrow(`project "${project}" has its own builder`);
    });
  }

  for (const project of ["", "1st", "-x", "a b", "a/b", "--project=x", "a_b"]) {
    it(`refuses ${JSON.stringify(project)}, which is not a plain identifier`, () => {
      expect(() => createPlaywrightProjectStep({ project })).toThrow("is not a plain identifier");
    });
  }
});

describe("createPlaywrightSetStep()", () => {
  const toolsOf = (projects: readonly string[]): (string | undefined)[] =>
    listRequirements(createPlaywrightSetStep({ projects })).map((requirement) => requirement.tool.split(" at ")[0]);

  it("spawns the installed binary once over every named project, in the order given and with no worker count", () => {
    expect(createPlaywrightSetStep({ projects: ["workerd", "firefox", "webkit"] }).cmd).toEqual([
      "playwright",
      "test",
      "--project=workerd",
      "--project=firefox",
      "--project=webkit",
    ]);
    expect(createPlaywrightSetStep({ projects: ["webkit", "integration"] }).cmd).toEqual([
      "playwright",
      "test",
      "--project=webkit",
      "--project=integration",
    ]);
  });

  it("labels the row test: and the projects joined by + unless a label is given", () => {
    const projects = ["workerd", "firefox"];

    expect(createPlaywrightSetStep({ projects }).label).toBe("test:workerd+firefox");
    expect(createPlaywrightSetStep({ projects, label: "test:rest" }).label).toBe("test:rest");
  });

  const requirements: { projects: string[]; tools: string[] }[] = [
    { projects: ["chromium"], tools: ["Playwright server"] },
    { projects: ["integration"], tools: ["Playwright server"] },
    { projects: ["firefox"], tools: ["Playwright compat server"] },
    { projects: ["webkit"], tools: ["Playwright compat server"] },
    { projects: ["workerd"], tools: ["workerd"] },
    { projects: ["chromium", "integration"], tools: ["Playwright server"] },
    { projects: ["firefox", "webkit"], tools: ["Playwright compat server"] },
    { projects: ["chromium", "firefox"], tools: ["Playwright compat server", "Playwright server"] },
    { projects: ["chromium", "workerd"], tools: ["Playwright server", "workerd"] },
    { projects: ["workerd", "firefox", "webkit"], tools: ["Playwright compat server", "workerd"] },
    { projects: ["chromium", "integration", "firefox", "webkit", "workerd"], tools: ["Playwright compat server", "Playwright server", "workerd"] },
  ];
  it.each(requirements)("puts what each project needs behind the row, each once: %j", ({ projects, tools }) => {
    expect(toolsOf(projects).sort()).toEqual(tools);
  });

  it("puts Firefox behind the compat server in any letter case, since Playwright matches a project's name without case", () => {
    expect(toolsOf(["Firefox", "WEBKIT", "Workerd"]).sort()).toEqual(["Playwright compat server", "workerd"]);
  });

  it("asks for the workerd runtime exactly as createWorkerdStep does", () => {
    expect(listRequirements(createPlaywrightSetStep({ projects: ["workerd"] }))).toEqual(listRequirements(createWorkerdStep()));
  });

  it("carries the requirement the caller states over every project's own, and none where the caller states null", () => {
    const requires = [{ tool: "cargo", hint: "install rustup" }];
    const projects = ["workerd", "firefox"];

    expect(createPlaywrightSetStep({ projects, requires }).requires).toBe(requires);
    expect(listRequirements(createPlaywrightSetStep({ projects, requires: null }))).toEqual([]);
  });

  it("leaves a run's temp leftovers unjudged unless the caller opts in, and keeps Playwright's transform cache by design", () => {
    const projects = ["workerd", "firefox"];
    const step = createPlaywrightSetStep({ projects });

    expect([step.leavesNoTemp, step.tempCaches]).toEqual([undefined, ["playwright-transform-cache-*"]]);
    expect(createPlaywrightSetStep({ projects, leavesNoTemp: true }).leavesNoTemp).toBe(true);
  });

  it("reports through Playwright's JSON results, keeps a 120-line tail and always runs whole", () => {
    const step = createPlaywrightSetStep({ projects: ["workerd", "firefox"] });

    expect([step.results, step.tail, step.watches, step.widen]).toEqual([createBrowserStep().results, 120, undefined, undefined]);
  });

  it("refuses an empty set, which Playwright would run as every project", () => {
    expect(() => createPlaywrightSetStep({ projects: [] })).toThrow("createPlaywrightSetStep: `projects` is empty");
  });

  it.each([[["firefox", "webkit", "firefox"]], [["firefox", "Firefox"]], [["integration", "INTEGRATION"]]])(
    "refuses %j, which names one project twice",
    (projects) => {
      expect(() => createPlaywrightSetStep({ projects })).toThrow(/^createPlaywrightSetStep: project "[^"]+" is named twice/);
    },
  );

  it.each(["", "1st", "-x", "a b", "a/b", "--project=x", "a_b", "fire*"])("refuses %j beside a sound name, as not a plain identifier", (name) => {
    expect(() => createPlaywrightSetStep({ projects: ["firefox", name] })).toThrow(
      `createPlaywrightSetStep: project "${name}" is not a plain identifier`,
    );
  });
});

describe("builders — what a release carries over", () => {
  const suites: [string, (options: StepOptions) => Step][] = [
    ["createTestStep", createTestStep],
    ["createRedProofStep", (options) => createRedProofStep({ root: "/nowhere", sources: ["src"] }, options)],
    ["createBrowserStep", createBrowserStep],
    ["createCrossEngineStep", createCrossEngineStep],
    ["createWorkerdStep", createWorkerdStep],
    ["createPlaywrightProjectStep", (options) => createPlaywrightProjectStep({ ...options, project: "integration" })],
    ["createPlaywrightSetStep", (options) => createPlaywrightSetStep({ ...options, projects: ["workerd", "firefox"] })],
  ];
  it.each(suites)("%s carries by default, and `releaseCarries: false` leaves the mark off", (_name, build) => {
    expect([build({}).releaseCarries, build({ releaseCarries: true }).releaseCarries]).toEqual([true, true]);
    expect(Object.hasOwn(build({ releaseCarries: false }), "releaseCarries")).toBe(false);
  });

  const root = "/nowhere";
  const others: [string, (options: StepOptions) => Step][] = [
    ["createCheckStep", (options) => createCheckStep("validate-thing", () => createCheckResult([], ""), options)],
    ["createTypecheckStep", createTypecheckStep],
    ["createLintStep", createLintStep],
    ["createFormatStep", createFormatStep],
    ["createTypeAwareLintStep", createTypeAwareLintStep],
    ["createChangelogCoverageStep", (options) => createChangelogCoverageStep({ root, packageName: "@acme/kit" }, options)],
    ["createDeployUnarmedStep", (options) => createDeployUnarmedStep({ root }, options)],
    ["createStraySecretFilesStep", (options) => createStraySecretFilesStep({ root }, options)],
    ["createPackagingStep", (options) => createPackagingStep({ root, files: [], exports: EXPORTS, entries: [], required: [] }, options)],
  ];
  it.each(others)("%s carries only when its options say so", (_name, build) => {
    expect(build({ releaseCarries: true }).releaseCarries).toBe(true);
    expect([{}, { releaseCarries: false }].map((options) => Object.hasOwn(build(options), "releaseCarries"))).toEqual([false, false]);
  });
});

describe("createBrowserRequirement() — no Playwright server named", () => {
  it("fails, so an unset endpoint never falls back to a local browser", () => {
    const requires = createBrowserRequirement(PRIMARY_SERVER, { env: {} });

    expect(requires.probe?.()).toBe(false);
    expect([requires.tool, requires.hint]).toEqual([
      "Playwright server",
      "`PW_TEST_CONNECT_WS_ENDPOINT` is unset; set it to the Playwright container's ws:// URL",
    ]);
  });

  it("treats an empty endpoint as unset, the way Playwright does", () => {
    expect(createBrowserRequirement(PRIMARY_SERVER, { env: { PW_TEST_CONNECT_WS_ENDPOINT: "" } }).probe?.()).toBe(false);
  });
});

describe("createBrowserRequirement() — a Playwright server named by PW_TEST_CONNECT_WS_ENDPOINT", () => {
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
    return { requires: createBrowserRequirement(PRIMARY_SERVER, probes), calls };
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

  it.each(["{not json", '["x-token"]', '{"x-token":1}', "null"])(
    "fails on PW_TEST_CONNECT_HEADERS %p without asking the server, and blames the variable rather than the sidecar",
    async (headers) => {
      const { requires, calls } = sidecar({ state: "ready" }, { PW_TEST_CONNECT_HEADERS: headers });

      expect(await requires.probe?.()).toBe(false);
      expect(calls).toEqual([]);
      expect(requires.hint).toBe(
        '`PW_TEST_CONNECT_HEADERS` is not a JSON object of header strings; set it to one, such as `{"x-token":"…"}`, or unset it',
      );
    },
  );

  it("blames a missing @playwright/test rather than the headers or the sidecar", async () => {
    const probes = {
      env: { PW_TEST_CONNECT_WS_ENDPOINT: "ws://no-client.test:3000/" },
      clientVersion: () => {
        throw new Error("Cannot find package '@playwright/test'");
      },
      serverStatus: () => Promise.resolve({ state: "ready" as const }),
    };
    const requires = createBrowserRequirement(PRIMARY_SERVER, probes);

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
    const rows = [createBrowserStep({ watches }), createCrossEngineStep({ watches } as object), createWorkerdStep({ watches } as object)];

    expect(rows.map((step) => [step.label, Object.hasOwn(step, "watches"), step.widen])).toEqual([
      ["test:browser", false, undefined],
      ["test:browser:cross-engine", false, undefined],
      ["test:workerd", false, undefined],
    ]);
  });
});

describe("createCrossEngineStep()", () => {
  it("runs Firefox and WebKit together through the installed binary, under one label", () => {
    const step = createCrossEngineStep();

    expect([step.label, step.cmd]).toEqual(["test:browser:cross-engine", ["playwright", "test", "--project=firefox", "--project=webkit"]]);
  });

  it("never widens, so every run covers every spec", () => {
    expect(createCrossEngineStep().widen).toBeUndefined();
  });

  it("asks Playwright for the JSON report a per-spec failure with its engine is read from", () => {
    expect(createCrossEngineStep().results).toEqual(createBrowserStep().results);
  });

  it("puts the compat server behind the row, and carries the requirement the caller states", () => {
    const requires = { tool: "Playwright compat server", hint: "start it" };

    expect(listRequirements(createCrossEngineStep())[0]?.tool.startsWith("Playwright compat server")).toBe(true);
    expect(createCrossEngineStep({ requires }).requires).toBe(requires);
  });
});

describe("createBrowserRequirement() — Firefox and WebKit on the compat server", () => {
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
    return { requires: createBrowserRequirement(COMPAT_SERVER, probes), calls };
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

describe("createWorkerdStep()", () => {
  it("declares no `widen`, as the browser row does not", () => {
    expect(createWorkerdStep().widen).toBeUndefined();
  });

  it("runs the workerd Playwright project under node, where createTestHarness answers HTTP", () => {
    expect(createWorkerdStep().cmd).toEqual(["playwright", "test", "--project=workerd"]);
  });

  it("narrows the project to the sources a caller names", () => {
    expect(createWorkerdStep({ sources: ["tests/runtime/"] }).cmd).toEqual(["playwright", "test", "--project=workerd", "tests/runtime/"]);
  });

  it("never routes through a resolver that could fetch a binary from the registry", () => {
    expect(createWorkerdStep().cmd).not.toContain("bunx");
  });

  it("names the runtime as the prerequisite, not the playwright CLI that is always installed", () => {
    expect(listRequirements(createWorkerdStep())[0]?.tool).toBe("workerd");
  });

  it("probes for the runtime itself rather than spawning a command that could pass vacuously", () => {
    expect(listRequirements(createWorkerdStep())[0]?.probe).toBe(hasWorkerd);
  });

  it("leaves a run's temp leftovers unjudged unless the caller opts in", () => {
    expect(createWorkerdStep().leavesNoTemp).toBeUndefined();
    expect(createWorkerdStep({ leavesNoTemp: true }).leavesNoTemp).toBe(true);
  });

  it("declares Playwright's transform cache as a temp entry it keeps by design", () => {
    expect(createWorkerdStep().tempCaches).toEqual(["playwright-transform-cache-*"]);
  });
});

describe("builders — tier", () => {
  it("emits no tier on any step, since a table's tier keys place every row", () => {
    const built: readonly Step[] = [
      ...CHECK_STEPS,
      ...COMMAND_STEPS,
      createTypeAwareLintStep(),
      createCrossEngineStep(),
      createWorkerdStep(),
      createDevBundleStep({ root: "/nowhere" }),
      createDeployUnarmedStep({ root: "/nowhere" }),
      createConfigFileStep({ root: "/nowhere" }),
      createQueryBudgetStep({ root: "/nowhere" }),
      ...createDbSteps().static,
      ...createDbSteps().runtime,
    ];

    expect(built.filter((step) => "tier" in step).map((step) => step.label)).toEqual([]);
  });
});

describe("createBundleStep()", () => {
  const BUNDLE = { root: "/nowhere", entry: "src/lint/mod.ts", bundle: "src/lint/plugin.mjs", fixer: "gen" };

  it("takes a label, so each committed bundle gets a drift row of its own", () => {
    expect([createBundleStep("validate-a", BUNDLE).label, createBundleStep("validate-b", BUNDLE).label]).toEqual(["validate-a", "validate-b"]);
  });

  it("requires esbuild, naming the command that installs it, and carries no in-process fixer", () => {
    const step = createBundleStep("validate-a", BUNDLE);

    expect([listRequirements(step)[0]?.tool, listRequirements(step)[0]?.hint, step.fix]).toEqual([
      "esbuild",
      "run `bun add -d esbuild`",
      undefined,
    ]);
  });
});

describe("builders — conditional on tailwindcss", () => {
  const conditional = () => [
    createClassGroupsStep({ root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/class-groups.ts", fixer: "regen" }),
    createDesignScaleStep({ root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/design-scale.ts", fixer: "regen" }),
    createClassTokensStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/tailwind.css" }),
    createCssCoverageStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/tailwind.css" }),
    createCssTokensStep({ root: "/nowhere", stylesheet: "css/tailwind.css", cssDir: "css" }),
  ];

  it("names tailwindcss and the command that installs it on every design-system step", () => {
    expect(conditional().map((step) => [step.label, listRequirements(step)[0]?.tool, listRequirements(step)[0]?.hint])).toEqual([
      ["validate-class-groups", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-design-scale", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-class-tokens", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-css-coverage", "tailwindcss", "run `bun add -d tailwindcss`"],
      ["validate-css-tokens", "tailwindcss", "run `bun add -d tailwindcss`"],
    ]);
  });

  it("probes for the resolvable package rather than a command that may not exist", () => {
    expect(conditional().every((step) => listRequirements(step)[0]?.probe === hasTailwind)).toBe(true);
  });

  it("gives each step a requirement of its own, so no two steps alias one record", () => {
    const [first, second] = conditional();

    expect(first?.requires).not.toBe(second?.requires);
  });

  it("attaches the requirement to the contrast step only when it was pointed at a palette", () => {
    const withPalette = createContrastStep({
      root: "/nowhere",
      cssDir: "css",
      tokenFiles: [],
      mappingFile: "css/theme.css",
      pairs: [],
      criteria: {},
      palettePath: () => "/nowhere/theme.css",
    });
    const without = createContrastStep({ root: "/nowhere", cssDir: "css", tokenFiles: [], mappingFile: "css/theme.css", pairs: [], criteria: {} });

    expect(listRequirements(withPalette)[0]?.tool).toBe("tailwindcss");
    expect(Object.hasOwn(without, "requires")).toBe(false);
  });

  it("lets a project that vendors the dependency drop it, rather than being gated on probing it", () => {
    const step = createClassGroupsStep(
      { root: "/nowhere", stylesheet: "css/tailwind.css", table: "src/class-groups.ts", fixer: "regen" },
      { requires: null },
    );

    expect(Object.hasOwn(step, "requires")).toBe(false);
  });
});

describe("builders — config threading", () => {
  it("defers the walk until the runner calls it, so building a table reads no more than the watched sources", () => {
    const read: string[] = [];
    const config = new Proxy(
      { root: "/nowhere/forge-no-such-root", sources: ["src"] },
      {
        get(target, key, receiver) {
          read.push(String(key));
          return Reflect.get(target, key, receiver);
        },
      },
    );
    createJsxStep(config);

    expect(read).toEqual(["sources"]);
  });

  it("defers the palette resolve too, so a table builds on a machine that cannot resolve one", () => {
    const build = () =>
      createContrastStep({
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

describe("deriveSourceWatches()", () => {
  it("covers each entry and everything beneath it, whatever slashes the entry carries", () => {
    expect(deriveSourceWatches(["src/", "./tests", "README.md"])).toEqual(["src", "src/**", "tests", "tests/**", "README.md", "README.md/**"]);
  });

  it("widens the repository root to every path", () => {
    expect(deriveSourceWatches(["."])).toEqual(["**"]);
    expect(deriveSourceWatches(["./"])).toEqual(["**"]);
  });

  it("drops a `!` exclusion, so the list stays a superset of what the walk reads", () => {
    expect(deriveSourceWatches(["src", "!src/gen"])).toEqual(["src", "src/**"]);
  });

  it("names each glob once", () => {
    expect(deriveSourceWatches(["src", "src/"])).toEqual(["src", "src/**"]);
  });
});

describe("deriveNamespaceWatches()", () => {
  it("follows edges of either kind transitively, never against their direction, and adds the primitives", () => {
    expect(deriveNamespaceWatches(["a"], GRAPH)).toEqual(["src/a/**", "src/b/**", "src/c/**", "src/p/**"]);
  });

  it("knows a namespace from any place the graph declares it", () => {
    expect(deriveNamespaceWatches(["l", "c", "p"], GRAPH)).toEqual(["src/c/**", "src/l/**", "src/p/**"]);
  });

  it("refuses a namespace the graph does not declare", () => {
    expect(() => deriveNamespaceWatches(["a", "nope"], GRAPH)).toThrow('"nope", which the namespace graph does not declare');
  });

  it("closes over a cycle in the edges, watching each namespace on it once", () => {
    const cyclic = { primitives: [], leaf: [], edges: { a: { b: "value" }, b: { c: "value" }, c: { a: "type" } } } as const;

    expect(deriveNamespaceWatches(["b"], cyclic)).toEqual(["src/a/**", "src/b/**", "src/c/**"]);
  });

  it("follows a primitive's own edges, since the closure starts from every primitive", () => {
    const graph = { primitives: ["p"], leaf: [], edges: { p: { q: "value" }, q: {}, x: {} } } as const;

    expect(deriveNamespaceWatches(["x"], graph)).toEqual(["src/p/**", "src/q/**", "src/x/**"]);
  });
});

describe("builders — derived watches", () => {
  const BUNDLE = { root: "/nowhere", entry: "src/lint/mod.ts", bundle: "src/lint/plugin.mjs", fixer: "gen" };
  const CONTRAST = { root: "/nowhere", cssDir: "css", tokenFiles: [], mappingFile: "css/theme.css", pairs: [], criteria: {} };

  it("derives each builder's default from its sources and config files", () => {
    const cases: [Step, readonly string[] | undefined][] = [
      [createTypecheckStep(), undefined],
      [createTypeAwareLintStep(), undefined],
      [createTestStep(), undefined],
      [createBrowserStep(), undefined],
      [createWorkerdStep(), undefined],
      [createExportsStep({ root: "/nowhere", packageName: "p", exports: EXPORTS, files: [] }), undefined],
      [createNamespaceGraphStep({ root: "/nowhere", exports: EXPORTS, graph: { primitives: [], leaf: [], edges: {} } }), undefined],
      [createBarrelDisciplineStep({ root: "/nowhere", exports: EXPORTS }), undefined],
      [createPackagingStep({ root: "/nowhere", files: [], exports: EXPORTS, entries: [], required: [] }), undefined],
      [createAssetRootStep({ root: "/nowhere", assetConfig: "assets.ts" }), undefined],
      [createAssetManifestStep({ root: "/nowhere", assetConfig: "assets.ts" }), undefined],
      [createContrastStep(CONTRAST), undefined],
      [createBundleStep("validate-bundle", BUNDLE), undefined],
      [createLintStep(), ["src", "src/**", ".oxlintrc*", ".eslintignore", ".gitignore"]],
      [createFormatStep({ sources: ["."] }), ["**", ".oxfmtrc*", ".prettierignore", ".gitignore"]],
      [createJsxStep({ root: "/nowhere" }), ["src", "src/**"]],
      [createMenuNamingStep({ root: "/nowhere", sources: ["app/"] }), ["app", "app/**"]],
      [createCrossEngineTagsStep({ root: "/nowhere", sources: ["app/"] }), ["app", "app/**"]],
      [createCoLocationStep({ root: "/nowhere", sources: ["src", "warden"] }), ["src", "src/**", "warden", "warden/**"]],
      [createCommentBudgetStep({ root: "/nowhere", sources: ["src", "!**/.wrangler"] }), ["src", "src/**"]],
      [createSsrBoundaryStep({ root: "/nowhere", clientDirs: [], sources: ["src/ui"], entryPoints: [] }), undefined],
      [createClassOrderStep({ root: "/nowhere", sources: ["src"] }), ["src", "src/**"]],
      [createBundleShadowStep({ root: "/nowhere", sources: ["src", "!src/gen"] }), ["src", "src/**"]],
      [createModernCssStep({ root: "/nowhere", sources: ["src/ui"] }), ["src/ui", "src/ui/**"]],
      [createFadedTextStep({ root: "/nowhere", sources: ["src/ui", "!src/ui/design"], pairs: [] }), ["src/ui", "src/ui/**"]],
      [createImportBoundaryStep({ root: "/nowhere", guarded: ["src/tooling"] }), undefined],
      [createSecretsBoundaryStep({ root: "/nowhere" }), undefined],
      [createDevBoundaryStep({ root: "/nowhere" }), ["src", "src/**", "wrangler.jsonc", "package.json"]],
      [createDevBoundaryStep({ root: "/nowhere", workerConfig: "app/wrangler.jsonc" }), ["src", "src/**", "app/wrangler.jsonc", "package.json"]],
      [createDevBoundaryStep({ root: "/nowhere", workerConfig: null }), ["src", "src/**", "package.json"]],
      [
        createStubGlobalsStep({ root: "/nowhere", stubs: [".types"], shared: [], sources: ["src", "!src/dev"] }),
        [".types", ".types/**", "src", "src/**"],
      ],
      [createDeclaredImportsStep({ root: "/nowhere", sources: ["src", "!src/gen"] }), ["src", "src/**", "package.json", "tsconfig*.json"]],
      [
        createReachableFilesStep({ root: "/nowhere", sources: ["src", "!src/gen"] }),
        ["src", "src/**", "package.json", "tsconfig*.json", ".oxlintrc.json", "wrangler.json*", "wrangler.toml", "playwright.config.ts"],
      ],
      [
        createUnusedExportsStep({ root: "/nowhere", sources: ["src", "!src/gen"], exports: {}, baseline: "config/b.json" }),
        ["src", "src/**", ".oxlintrc.json", "package.json", "tsconfig*.json"],
      ],
      [createClassTokensStep({ root: "/nowhere", sources: ["src/ui"], stylesheet: "css/t.css" }), ["src/ui", "src/ui/**", "**/*.css"]],
      [createClassGroupsStep({ root: "/nowhere", stylesheet: "css/t.css", table: "src/groups.ts", fixer: "regen" }), ["**/*.css", "src/groups.ts"]],
      [createDesignScaleStep({ root: "/nowhere", stylesheet: "css/t.css", table: "src/scale.ts", fixer: "regen" }), ["**/*.css", "src/scale.ts"]],
      [createCssTokensStep({ root: "/nowhere", stylesheet: "css/t.css", cssDir: "css" }), ["**/*.css"]],
      [
        createIccProfileStep({ root: "/nowhere", profile: "pdf/p.icc", module: "pdf/icc.ts", fixer: "bun run gen:icc" }),
        ["pdf/p.icc", "pdf/icc.ts"],
      ],
      [
        createCssSourcesStep({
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
      [createExposureStep({ root: "/nowhere" }), ["wrangler.jsonc"]],
      [
        createCompatibilityStep({ root: "/nowhere", workerConfigs: ["app.jsonc", "sandbox/wrangler.jsonc"] }),
        ["app.jsonc", "sandbox/wrangler.jsonc"],
      ],
    ];

    for (const [step, watches] of cases) {
      expect([step.label, step.watches]).toEqual([step.label, watches]);
    }
  });

  it("reads only markdown for the markdown row, in each shape an entry takes", () => {
    expect(createMarkdownStep({ root: "/nowhere" }).watches).toEqual(["src/**/*.md"]);
    expect(createMarkdownStep({ root: "/nowhere", sources: [".", "./docs/", "README.md", "!docs/gen"] }).watches).toEqual([
      "**/*.md",
      "docs/**/*.md",
      "README.md",
    ]);
  });

  it("replaces a derived default with the caller's, and drops it on null", () => {
    expect(createJsxStep({ root: "/nowhere" }, { watches: ["app/**"] }).watches).toEqual(["app/**"]);
    expect(createLintStep({ watches: ["x/**"] }).watches).toEqual(["x/**"]);
    expect(Object.hasOwn(createJsxStep({ root: "/nowhere" }, { watches: null }), "watches")).toBe(false);
    expect(Object.hasOwn(createFormatStep({ watches: null }), "watches")).toBe(false);
  });

  it("derives no path a consumer-shaped tree lacks, so a table of defaults over `app/` selects without a dead-glob refusal", () => {
    const files = ["app/worker.ts", "app/theme.css", "config/steps.config.ts", "package.json", "wrangler.jsonc"];
    const sources = ["app"];
    const table = resolveTiers({
      static: [
        createNoBuildStep({ steps: () => [] }),
        createDevBoundaryStep({ root: "/nowhere", sources }),
        createExposureStep({ root: "/nowhere" }),
        createJsxStep({ root: "/nowhere", sources }),
        createModernCssStep({ root: "/nowhere", sources }),
        createCommentBudgetStep({ root: "/nowhere", sources }),
        createClassTokensStep({ root: "/nowhere", sources, stylesheet: "app/theme.css" }),
      ],
    });
    const selection = table.ok ? selectStepRuns(table.data, { tier: "static", files }) : table;

    expect(selection.ok ? "" : selection.error).toBe("");
  });

  it("labels the no-build row and declares it no watches, so it runs on every change", () => {
    const step = createNoBuildStep({ steps: () => [] });
    expect([step.label, step.watches]).toEqual(["validate-no-build", undefined]);
  });

  it("labels the deploy-unarmed row and declares it no watches, so it runs on every change", () => {
    const step = createDeployUnarmedStep({ root: "/nowhere" });
    expect([step.label, step.watches]).toEqual(["validate-deploy-unarmed", undefined]);
  });

  it("stamps the deploy-unarmed row with the `.env*` files at the root and the shell's `WRANGLER_BUILD_CONDITIONS`, which no tree hash sees", () => {
    const root = gateFixtureRoot();
    const stampOf = (env: Record<string, string>) => createDeployUnarmedStep({ root, env }).stamp?.(root);
    const plain = stampOf({});
    const armedShell = stampOf({ WRANGLER_BUILD_CONDITIONS: "forge-dev" });
    writeFileSync(join(root, ".env.production"), "WRANGLER_BUILD_CONDITIONS=forge-dev\n");

    expect([typeof plain, armedShell === plain, stampOf({}) === plain]).toEqual(["string", false, false]);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps the deploy-unarmed row with the armed state of the gitignored build output its config names", () => {
    const root = gateFixtureRoot({ "wrangler.jsonc": '{ "name": "app", "main": "dist/worker.js" }\n', "dist/worker.js": "export default {};\n" });
    const step = createDeployUnarmedStep({ root, env: {} });
    const before = step.stamp?.(root);
    writeFileSync(join(root, "dist/.forge-armed"), "armed\n");

    expect([typeof before, step.stamp?.(root) === before]).toEqual(["string", false]);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps the stray-secret-files row with the gitignored files beside the wrangler config", () => {
    const root = gateFixtureRoot({ "worker/wrangler.jsonc": "{}\n" });
    const step = createStraySecretFilesStep({ root, workerConfig: "worker/wrangler.jsonc" });
    const before = step.stamp?.(root);
    writeFileSync(join(root, "worker/.dev.vars"), "A=1\n");

    expect([typeof before, step.stamp?.(root) === before]).toEqual(["string", false]);
    rmSync(root, { recursive: true, force: true });
  });

  it("declares watches on a builder that derives none", () => {
    expect(createTypecheckStep({ watches: ["src/**"] }).watches).toEqual(["src/**"]);
    expect(createContrastStep(CONTRAST, { watches: ["css/**"] }).watches).toEqual(["css/**"]);
  });

  it("watches the root and every namespace `exercises` reaches through the graph on every db row, primitives included", () => {
    const watched = ["src/a/**", "src/b/**", "src/c/**", "src/p/**", "db/fixture/**"];

    const db = createDbSteps({ root: "db/fixture/", exercises: ["a"], graph: GRAPH });

    expect([...db.static, ...db.runtime].map((step) => step.watches)).toEqual([watched, watched, watched, watched]);
  });

  it("watches every change for a db row with no `exercises`, or whose root is the project itself", () => {
    const watching = (db: ReturnType<typeof createDbSteps>) => [...db.static, ...db.runtime].map((step) => Object.hasOwn(step, "watches"));

    expect(watching(createDbSteps())).toEqual([false, false, false, false]);
    expect(watching(createDbSteps({ root: "db/fixture" }))).toEqual([false, false, false, false]);
    expect(watching(createDbSteps({ root: "/app", exercises: ["a"], graph: GRAPH }))).toEqual([false, false, false, false]);
  });

  it("traces the source file its command runs, resolved from the gate's root, and nothing for a bare binary", async () => {
    const {
      static: [digests],
      runtime: [lint, replay, types],
    } = createDbSteps({ forge: ["bun", "run", "./bin.ts"] });
    const root = gateFixtureRoot({ "bin.ts": 'import { a } from "./lib/a";\nexport { a };\n', "lib/a.ts": "export const a = 1;\n" });

    expect(await lint.widen?.(root)).toEqual(["bin.ts", "lib/a.ts"]);
    expect([digests.widen, replay.widen, types.widen].every((widen) => widen === lint.widen)).toBe(true);
    const db = createDbSteps();
    expect([...db.static, ...db.runtime].map((step) => step.widen)).toEqual([undefined, undefined, undefined, undefined]);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps every row with the forge version installed under the gate's root, through one shared function", () => {
    const db = createDbSteps();
    const rows = [...db.static, ...db.runtime];
    const root = gateFixtureRoot({ "node_modules/@y-core/forge/package.json": '{"version":"0.7.8"}' });

    expect(rows.map((step) => step.stamp?.(root))).toEqual(["0.7.8", "0.7.8", "0.7.8", "0.7.8"]);
    expect(rows.every((step) => step.stamp === rows[0]?.stamp)).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps the forge version a workspace hoisted to an ancestor's node_modules", () => {
    const root = gateFixtureRoot({ "node_modules/@y-core/forge/package.json": '{"version":"0.7.8"}', "apps/web/package.json": "{}" });

    expect(createDbSteps().runtime[0].stamp?.(join(root, "apps/web"))).toBe("0.7.8");
    rmSync(root, { recursive: true, force: true });
  });

  it("stamps nothing where no forge is installed, as in forge's own repository", () => {
    const root = gateFixtureRoot();

    expect(createDbSteps().runtime[0].stamp?.(root)).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws when the installed forge manifest names no version", () => {
    const root = gateFixtureRoot({ "node_modules/@y-core/forge/package.json": '{"name":"@y-core/forge"}' });

    expect(() => createDbSteps().runtime[0].stamp?.(root)).toThrow("node_modules/@y-core/forge/package.json names no version");
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses a namespace the graph does not declare, and `exercises` without a graph", () => {
    expect(() => createDbSteps({ root: "/app", exercises: ["a", "nope"], graph: GRAPH })).toThrow(
      'createDbSteps: `exercises` names "nope", which the namespace graph does not declare',
    );
    expect(() => createDbSteps({ root: "db", exercises: ["a"] })).toThrow("needs the `graph`");
  });

  it("puts the lint, the replay and the row-types check in runtime behind workerd, and the digests in static", () => {
    const db = createDbSteps();

    expect([db.static.map((step) => step.label), db.runtime.map((step) => step.label)]).toEqual([
      ["db:schema:digests"],
      ["db:lint", "db:schema", "db:types"],
    ]);
    expect([...db.static, ...db.runtime].map((step) => listRequirements(step)[0]?.tool)).toEqual([undefined, "workerd", "workerd", "workerd"]);
  });

  it("passes --root and the forge command to every row", () => {
    const db = createDbSteps({ root: "app", forge: ["bun", "x"] });

    expect([...db.static, ...db.runtime].map((step) => step.cmd.join(" "))).toEqual([
      "bun x db schema check --root app",
      "bun x db lint --root app",
      "bun x db schema check --replay --root app",
      "bun x db types --check --root app",
    ]);
  });
});

describe("createQueryBudgetStep()", () => {
  const WATCHES = ["src/**", "tests/**"];

  it("labels the row `db:queries` and requires the installed runtime, as the `forge db` rows do", () => {
    const step = createQueryBudgetStep({ root: "/nowhere" });

    expect(step.label).toBe("db:queries");
    expect(listRequirements(step)).toEqual(listRequirements(createDbSteps().runtime[0]));
    expect(listRequirements(step)[0]?.probe).toBe(hasWorkerd);
  });

  it("watches the source and the tests, and the declaration where neither holds it", () => {
    const watchesOf = (module?: string) => createQueryBudgetStep({ root: "/nowhere", ...(module === undefined ? {} : { module }) }).watches;

    expect(watchesOf()).toEqual(WATCHES);
    expect(watchesOf("src/db/budgets.ts")).toEqual(WATCHES);
    expect(watchesOf("scripts/budgets.ts")).toEqual([...WATCHES, "scripts/budgets.ts"]);
  });

  it("takes the caller's watches and requirement, and drops either on null", () => {
    const requires = { tool: "mine", hint: "install it", probe: () => true };
    const replaced = createQueryBudgetStep({ root: "/nowhere" }, { watches: ["x/**"], requires });
    const dropped = createQueryBudgetStep({ root: "/nowhere" }, { watches: null, requires: null });

    expect([replaced.watches, listRequirements(replaced)]).toEqual([["x/**"], [requires]]);
    expect([Object.hasOwn(dropped, "watches"), Object.hasOwn(dropped, "requires")]).toEqual([false, false]);
  });

  it("judges the declaration its config names, under the config's root", async () => {
    const root = gateFixtureRoot({ "scripts/budgets.ts": "export const other = 1;\n" });
    const result = await createQueryBudgetStep({ root, module: "scripts/budgets.ts" }).run();

    expect([result.ok, result.findings.map(({ file, message }) => [file, message])]).toEqual([
      false,
      [
        [
          "scripts/budgets.ts",
          "`scripts/budgets.ts` has no `queryBudgets` export — a query budget declaration module must export the value it holds as `queryBudgets`.",
        ],
      ],
    ]);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("createConfigFileStep()", () => {
  it("labels the row validate-config-files and watches everything under `config/`, with no prerequisite", () => {
    const step = createConfigFileStep({ root: "/nowhere" });

    expect([step.label, step.watches, Object.hasOwn(step, "requires")]).toEqual(["validate-config-files", ["config/**"], false]);
  });

  it("replaces its watches with the caller's", () => {
    expect(createConfigFileStep({ root: "/nowhere" }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("declares no watches under `baseline`, since the Worker program it scans reaches `.types/` and whatever its imports reach", () => {
    expect(Object.hasOwn(createConfigFileStep({ root: "/nowhere", baseline: true }), "watches")).toBe(false);
  });

  it("declares no watches for a named Worker program, however narrow its directory", () => {
    expect(Object.hasOwn(createConfigFileStep({ root: "/nowhere", workerPrograms: ["tests/fixtures/x/tsconfig.json"] }), "watches")).toBe(false);
  });

  it("watches the tool configs and every tsconfig under `baseline` when no Worker program is scanned", () => {
    expect(createConfigFileStep({ root: "/nowhere", baseline: true, workerPrograms: [] }).watches).toEqual([
      "config/**",
      ".oxlintrc.json*",
      ".oxfmtrc.json*",
      "tsconfig.json*",
      "tsconfig.node.json",
      "tsconfig.config.json*",
      ".gitignore",
      "tests/**",
      "scripts/**",
      "playwright.config.ts",
    ]);
  });

  it("still takes the caller's watches over a scanned Worker program", () => {
    expect(createConfigFileStep({ root: "/nowhere", baseline: true }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("runs the config-file check over the root it was given", async () => {
    const root = gateFixtureRoot({ "config/x.config.ts": 'import { defineX } from "x";\nexport const x = defineX({});\n' });

    expect(await createConfigFileStep({ root }).run()).toEqual(checkConfigFiles({ root }));
    rmSync(root, { recursive: true, force: true });
  });
});

describe("createBundleShadowStep()", () => {
  it("labels the row validate-bundle-shadows, as an in-process check with no prerequisite", () => {
    const step = createBundleShadowStep({ root: "/nowhere", sources: ["src"] });

    expect([step.label, isCheckStep(step), Object.hasOwn(step, "requires"), Object.hasOwn(step, "fix")]).toEqual([
      "validate-bundle-shadows",
      true,
      false,
      false,
    ]);
  });

  it("replaces its watches with the caller's", () => {
    expect(createBundleShadowStep({ root: "/nowhere", sources: ["src"] }, { watches: ["x/**"] }).watches).toEqual(["x/**"]);
  });

  it("runs the shadow check over the root and sources it was given, refusing a reached `.mjs`", async () => {
    const root = gateFixtureRoot({ "src/a.ts": "", "src/a.mjs": "", "src/b.ts": 'import "./a";\n' });
    const result = await createBundleShadowStep({ root, sources: ["src"] }).run();

    expect([result.ok, result.findings.map((finding) => `${finding.file}:${finding.line}`)]).toEqual([false, ["src/b.ts:1"]]);
    expect(result).toEqual(checkBundleShadows({ root, sources: ["src"] }));
    rmSync(root, { recursive: true, force: true });
  });
});

describe("createCommentBudgetStep() — the baseline fixer", () => {
  const HELPERS = "// Parses it.\nfunction parse(): void {}\n// Checks it.\nfunction check(): void {}\n";
  const baselined = (counts: Record<string, number>, source = HELPERS): string =>
    gateFixtureRoot({ "src/a.ts": source, "config/baseline.json": JSON.stringify({ helperSummaries: counts }) });

  it("has no fixer without a baseline", () => {
    expect(createCommentBudgetStep({ root: "/nowhere", sources: ["src"] }).fix).toBeUndefined();
  });

  it("lowers an entry to the file's measured count", async () => {
    const root = baselined({ "src/a.ts": 5 });
    const step = createCommentBudgetStep({ root, sources: ["src"], baseline: "config/baseline.json" });
    if (typeof step.fix !== "function") throw new Error("no fixer");
    await step.fix();

    expect(JSON.parse(readFileSync(join(root, "config/baseline.json"), "utf-8"))).toEqual({ helperSummaries: { "src/a.ts": 2 } });
    rmSync(root, { recursive: true, force: true });
  });

  it("throws naming a file whose helper summaries rose, and never raises its entry", () => {
    const root = baselined({ "src/a.ts": 1 });
    const step = createCommentBudgetStep({ root, sources: ["src"], baseline: "config/baseline.json" });
    if (typeof step.fix !== "function") throw new Error("no fixer");

    expect(() => step.fix?.()).toThrow("`src/a.ts` gained a `//` helper summary; the baseline only tightens — delete it");
    expect(JSON.parse(readFileSync(join(root, "config/baseline.json"), "utf-8"))).toEqual({ helperSummaries: { "src/a.ts": 1 } });
    rmSync(root, { recursive: true, force: true });
  });
});

describe("createUnusedExportsStep() — the baseline fixer", () => {
  const BASELINE = "unused-exports.json";
  const FILES = { "src/a.ts": "export const kept = 1;\nexport const lone = 2;\n", "src/b.ts": 'import { kept } from "./a";\nconsole.log(kept);\n' };
  const fixture = (files: Record<string, string> = {}): string => gateFixtureRoot({ ...FILES, ...files }, "forge-unused-exports-step-");
  const step = (root: string): ReturnType<typeof createUnusedExportsStep> =>
    createUnusedExportsStep({ root, sources: ["src"], exports: {}, baseline: BASELINE });

  it("is labeled validate-unused-exports, with no fixer without a baseline", () => {
    const bare = createUnusedExportsStep({ root: "/nowhere", sources: ["src"], exports: {} });

    expect([bare.label, bare.fix]).toEqual(["validate-unused-exports", undefined]);
  });

  it("watches the baseline only once it exists, so a first `--fix` is not refused for a glob that matches no file", async () => {
    const root = fixture();
    const before = step(root).watches?.includes(BASELINE);
    await step(root).fix?.();

    expect([before, step(root).watches?.includes(BASELINE)]).toEqual([false, true]);
    rmSync(root, { recursive: true, force: true });
  });

  it("writes a baseline its own check then passes", async () => {
    const root = fixture();
    const built = step(root);

    expect((await built.run()).ok).toBe(false);
    await built.fix?.();

    expect(JSON.parse(readFileSync(join(root, BASELINE), "utf-8"))).toEqual({ unusedExports: { "src/a.ts": ["lone"] } });
    expect((await built.run()).ok).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("throws `only tightens` naming a fresh unused export, and keeps the tightened file", () => {
    const root = fixture({
      "src/c.ts": "export const fresh = 3;\n",
      [BASELINE]: JSON.stringify({ unusedExports: { "src/a.ts": ["lone"], "src/gone.ts": ["gone"] } }),
    });

    expect(() => step(root).fix?.()).toThrow("`src/c.ts` `fresh` became unused exports; the baseline only tightens — use, unexport or delete each");
    expect(JSON.parse(readFileSync(join(root, BASELINE), "utf-8"))).toEqual({ unusedExports: { "src/a.ts": ["lone"] } });
    rmSync(root, { recursive: true, force: true });
  });

  it("writes the baseline in the layout the repository's formatter leaves unchanged", async () => {
    const oxfmt = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../.oxfmtrc.json"), "utf-8")) as Record<string, unknown>;
    const { sortTailwindcss: _tailwind, ignorePatterns: _ignored, ...layout } = oxfmt;
    const root = fixture({ ".oxfmtrc.json": JSON.stringify(layout) });
    await step(root).fix?.();

    const formatted = spawnSync("bun", ["fmt", "--no-script", "--check", BASELINE], { cwd: root, encoding: "utf-8" });
    expect(formatted.status).toBe(0);
    rmSync(root, { recursive: true, force: true });
  });
});
