import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONTRAST_PAIRS, CRITERION } from "../../ui/contracts/theme/contrast-pairs";
import { createAssetsCommands } from "../assets/commands";
import { loadConfig } from "../assets/config";
import { buildAll } from "../assets/pipeline";
import { defaultEnvFlags, renderEnvSchema } from "../cf/gen/cf-env-command";
import type { SpawnSync } from "../cli/types";
import { gitIn, worktreeFixture } from "../cli/worktree.fixture";
import { CURATE_FIXTURE_MANIFEST, curateFixtureRepo, curateFixtureTemplate } from "../curate/curate.fixture";
import { createImportBoundaryStep, createProjectServerRequirement } from "./builders";
import { gateFixtureRoot } from "./checks/gate.fixture";
import type { ContrastCheckOptions } from "./checks/types";
import { createAppContrastConfig, createCloudflareWorkerSteps, createLibrarySteps, generateRuntimeTypes } from "./presets";
import { GUARD, guardTest } from "./red-proof/red-proof.fixture";
import { isCheckStep, listRequirements, selectStepRuns } from "./steps";
import { flattenStepTiers, resolveTiers } from "./tiers";
import { GATE_TIERS } from "./types";
import type {
  CheckResult,
  CheckStep,
  CloudflareWorkerStepOptions,
  CommandStep,
  LibraryStepOptions,
  ResolvedTiers,
  Step,
  StepTiers,
  TierRef,
} from "./types";

afterAll(() => {
  rmSync(curateFixtureTemplate(), { recursive: true, force: true });
});

// `bun test` puts no `node_modules/.bin` on PATH, as the gate runner does, so the installed CLI stands in for the bare name.
const wranglerCli = fileURLToPath(new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json")));

const installedWrangler: SpawnSync = (command, args, options) =>
  // TMPDIR is the fixture root, which the test removes, because wrangler leaves an `update-check` file in it.
  spawnSync(command === "wrangler" ? wranglerCli : command, args, { ...options, env: { ...options.env, TMPDIR: options.cwd }, encoding: "utf-8" });

const checkoutPath = join(import.meta.dir, "../../..");

function appSteps(options: CloudflareWorkerStepOptions = {}): StepTiers {
  return createCloudflareWorkerSteps({ root: checkoutPath, ...options });
}

function labelsOf(steps: readonly Step[]): string[] {
  return steps.map((step) => step.label);
}

function workerRows(options?: CloudflareWorkerStepOptions): readonly Step[] {
  return flattenStepTiers(appSteps(options));
}

function libraryRows(options: LibraryStepOptions): readonly Step[] {
  return flattenStepTiers(createLibrarySteps(options));
}

function entriesOf(entries: readonly (Step | TierRef)[] | undefined): (string | TierRef)[] {
  return (entries ?? []).map((entry) => ("label" in entry ? entry.label : entry));
}

function resolved(tiers: StepTiers): ResolvedTiers {
  const resolution = resolveTiers(tiers);
  if (!resolution.ok) throw new Error(resolution.error);
  return resolution.data;
}

function rampOf(tiers: StepTiers): boolean[] {
  const table = resolved(tiers);
  return GATE_TIERS.slice(1).map((tier, index) => {
    const below = labelsOf(table[GATE_TIERS[index] ?? "static"]?.steps ?? []);
    return (
      labelsOf(table[tier]?.steps ?? [])
        .slice(0, below.length)
        .join() === below.join()
    );
  });
}

function fixerOf(step: Step | undefined): readonly string[] | undefined {
  return step === undefined || isCheckStep(step) ? undefined : step.fix;
}

const DESIGN = { stylesheet: "src/assets/tailwind.css", cssDir: "src/assets" };

const EVERY_OPTION = {
  assetConfig: "src/assets/config.ts",
  workerConfig: "wrangler.jsonc",
  warden: true,
  jsx: {},
  markdown: {},
  design: DESIGN,
  ssrBoundary: { clientDirs: ["src/ui/client"], sources: ["src/"], entryPoints: ["mount.ts"], serverDirs: ["src/app"] },
  importBoundary: { guarded: ["src/showcase"], features: true },
  vendorDir: "src/vendor",
  contrast: { cssDir: "src/assets", tokenFiles: [], mappingFile: "src/assets/theme.css", pairs: [], criteria: {} },
  db: true,
  queryBudget: true,
  browser: true,
  workerd: true,
};

async function runRow(steps: readonly Step[], label: string): Promise<CheckResult> {
  const row = steps.find((step) => step.label === label);
  if (row === undefined || !isCheckStep(row)) throw new Error(`no ${label} row`);
  return row.run("static");
}

function crossingsOf(result: CheckResult): [string | undefined, string][] {
  return result.findings.map((finding) => [finding.file, finding.message]);
}

describe("createCloudflareWorkerSteps() — shape", () => {
  it("emits the fleet's order, minus the optional asset step", () => {
    expect(labelsOf(workerRows())).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("inserts types:assets, then the checks that judge what it wrote and the worker built beside it, before the type check", () => {
    expect(labelsOf(workerRows({ assetConfig: "src/assets/config.ts" }))).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "types:assets",
      "validate-asset-manifest",
      "validate-service-worker",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-consumer-css-sources",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("gives every step a unique label", () => {
    const labels = labelsOf(workerRows({ assetConfig: "src/assets/config.ts" }));

    expect(new Set(labels).size).toBe(labels.length);
  });

  it("gives every step a unique label with both boundary directions and the vendor row emitted", () => {
    const labels = labelsOf(
      workerRows({
        ssrBoundary: { clientDirs: ["src/ui/client"], sources: ["src/"], entryPoints: ["mount.ts"], serverDirs: ["src/app"] },
        importBoundary: { guarded: ["src/showcase"] },
        vendorDir: "src/vendor",
      }),
    );

    expect(new Set(labels).size).toBe(labels.length);
  });

  it("holds back only the test row, the red proofs and the bundle proof, so a static run is every other step of the default table", () => {
    const tiers = appSteps({ assetConfig: "src/assets/config.ts" });

    expect(Object.keys(tiers)).toEqual(["static", "unit", "runtime", "push"]);
    expect(entriesOf(tiers.static).every((entry) => typeof entry === "string")).toBe(true);
    expect(entriesOf(tiers.unit)).toEqual([{ tier: "static" }, "test", "red-proof"]);
    expect(entriesOf(tiers.runtime)).toEqual([{ tier: "unit" }]);
    expect(entriesOf(tiers.push)).toEqual([{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed"]);
  });

  it("adds test:browser to the push tier, not runtime, once the browser opt-in is taken", () => {
    const tiers = appSteps({ browser: true, design: DESIGN });

    expect([entriesOf(tiers.runtime), entriesOf(tiers.push)]).toEqual([
      [{ tier: "unit" }],
      [{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed", "test:browser"],
    ]);
  });

  it("resolves the default table and the table with every option taken", () => {
    expect(resolveTiers(appSteps()).ok).toBe(true);
    expect(resolveTiers(appSteps(EVERY_OPTION)).ok).toBe(true);
  });

  it("opens each tier above static with the whole tier below it, in its order", () => {
    expect(rampOf(appSteps())).toEqual([true, true, true]);
    expect(rampOf(appSteps(EVERY_OPTION))).toEqual([true, true, true]);
  });
});

describe("createCloudflareWorkerSteps() — the §6c property", () => {
  it("gates only the two red-proof rows of the default table, on an installed package", () => {
    const gated = workerRows({ assetConfig: "src/assets/config.ts", workerConfig: "wrangler.workers.jsonc" }).filter(
      (step) => step.requires !== undefined,
    );

    expect(gated.map((step) => [step.label, listRequirements(step).map(({ tool }) => tool)])).toEqual([
      ["red-proof", ["oxc-parser"]],
      ["red-proof:unpushed", ["oxc-parser"]],
    ]);
  });

  it("adds only the compiling design rows and the browser row once the opt-ins are taken", () => {
    const gated = workerRows({ browser: true, design: DESIGN, redProof: false }).filter((step) => step.requires !== undefined);

    expect(labelsOf(gated)).toEqual(["validate-class-tokens", "validate-css-coverage", "validate-css-tokens", "test:browser"]);
    expect(gated.slice(0, 3).map((step) => listRequirements(step)[0]?.tool)).toEqual(["tailwindcss", "tailwindcss", "tailwindcss"]);
    expect(gated.flatMap(listRequirements).at(-1)?.probe).toBeFunction();
  });
});

describe("createCloudflareWorkerSteps() — the exposure row", () => {
  it("emits validate-exposure from the worker config alone, with no assets half", () => {
    expect(labelsOf(workerRows({ workerConfig: "wrangler.workers.jsonc" }))).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-exposure",
      "validate-compatibility",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("orders it after validate-asset-root when both halves are configured", () => {
    const labels = labelsOf(workerRows({ assetConfig: "src/assets/config.ts", workerConfig: "wrangler.workers.jsonc" }));

    expect(labels.slice(-14)).toEqual([
      "validate-asset-root",
      "validate-exposure",
      "validate-compatibility",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("omits the row for an app naming no worker config", () => {
    expect(labelsOf(workerRows())).not.toContain("validate-exposure");
    expect(labelsOf(workerRows({ assetConfig: "src/assets/config.ts" }))).not.toContain("validate-exposure");
  });
});

describe("createCloudflareWorkerSteps() — the compatibility row", () => {
  it("omits the row for an app naming no worker config, since there is nothing to read the flags from", () => {
    expect(labelsOf(workerRows())).not.toContain("validate-compatibility");
    expect(labelsOf(workerRows({ assetConfig: "src/assets/config.ts" }))).not.toContain("validate-compatibility");
  });

  it("emits the row from the worker config alone, with no opt-in of its own", () => {
    expect(labelsOf(workerRows({ workerConfig: "wrangler.workers.jsonc" }))).toContain("validate-compatibility");
  });

  it("judges each extra worker config in the same row, watching every file", () => {
    const steps = workerRows({ workerConfig: "wrangler.jsonc", compatibility: { extraWorkerConfigs: ["sandbox/wrangler.jsonc"] } });
    const rows = steps.filter((step) => step.label === "validate-compatibility");
    expect(rows.map((step) => step.watches)).toEqual([["wrangler.jsonc", "sandbox/wrangler.jsonc"]]);
  });
});

const DEV_MODULE_APP = {
  "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts" }\n',
  "src/worker.ts": 'import { viewer } from "./controllers/logs.dev";\n\nexport default { fetch: () => new Response(viewer) };\n',
  "src/controllers/logs.dev.ts": 'export const viewer = "logs";\n',
};

describe("createCloudflareWorkerSteps() — the dev-boundary row", () => {
  it("emits validate-dev-boundary on the static tier for an app that configures nothing", () => {
    expect(entriesOf(appSteps().static).at(-7)).toBe("validate-dev-boundary");
  });

  it("emits validate-deploy-unarmed directly after it, with no option that removes it", () => {
    const labels = entriesOf(appSteps().static);
    expect(labels.indexOf("validate-deploy-unarmed")).toBe(labels.indexOf("validate-dev-boundary") + 1);
  });

  it("orders it after the two rows read from the worker config", () => {
    const labels = labelsOf(workerRows({ workerConfig: "wrangler.workers.jsonc" }));

    expect(labels.indexOf("validate-dev-boundary")).toBe(labels.indexOf("validate-compatibility") + 1);
    expect(labels.indexOf("validate-compatibility")).toBe(labels.indexOf("validate-exposure") + 1);
  });

  it("keeps the long rows last, so a sub-second boundary finding is not paid for with a browser", () => {
    const labels = labelsOf(workerRows({ browser: true, workerd: true, db: true }));

    expect(labels.indexOf("validate-dev-boundary")).toBeLessThan(labels.indexOf("db:schema:digests"));
    expect(labels.indexOf("validate-dev-boundary")).toBeLessThan(labels.indexOf("test:browser"));
  });

  it("fails a production import of a `*.dev.ts` helper with nothing configured", async () => {
    const root = gateFixtureRoot(DEV_MODULE_APP, "forge-presets-");
    try {
      const result = await runRow(workerRows({ root }), "validate-dev-boundary");

      expect(result.findings.map((finding) => [finding.file, finding.message])).toContainEqual([
        "src/worker.ts",
        "development module imported — `./controllers/logs.dev` resolves to `src/controllers/logs.dev.ts`",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const relaxApp = (key: string): Record<string, string> => ({
    "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts" }\n',
    "package.json": JSON.stringify({
      name: "app",
      imports: { [key]: { "forge-dev": "./src/app/relax.dev.ts", default: "./src/app/relax.strict.ts" } },
    }),
    "src/worker.ts": "export default {};\n",
  });

  it("fails an `imports` entry routing `forge-dev` through any alias but `#app/relax`, on the manifest", async () => {
    const root = gateFixtureRoot(relaxApp("#app/debug-banner"), "forge-presets-");
    try {
      const result = await runRow(workerRows({ root }), "validate-dev-boundary");

      expect(crossingsOf(result)).toContainEqual([
        "package.json",
        "`imports` entry `#app/debug-banner` routes `forge-dev` through a second relaxation alias",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes the same entry under `#app/relax`", async () => {
    const root = gateFixtureRoot(relaxApp("#app/relax"), "forge-presets-");
    try {
      const result = await runRow(workerRows({ root }), "validate-dev-boundary");

      expect(crossingsOf(result).filter(([file]) => file === "package.json")).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createCloudflareWorkerSteps() — a file entry in `sources`", () => {
  const sources = ["src/", "tests/", "playwright.config.ts"];

  it("passes it to the lint, format and lint:types rows", () => {
    const rows = workerRows({ sources });
    const commandOf = (label: string): readonly string[] => {
      const row = rows.find((step) => step.label === label);
      return row === undefined || isCheckStep(row) ? [] : row.cmd;
    };
    expect(["lint", "format", "lint:types"].map((label) => commandOf(label).slice(-sources.length))).toEqual([sources, sources, sources]);
  });

  it("is scanned, not refused, by the app-barrels row", async () => {
    const root = gateFixtureRoot(
      { "src/worker.ts": "export default {};\n", "tests/app.test.ts": "export {};\n", "playwright.config.ts": "export {};\n" },
      "forge-presets-",
    );
    try {
      const result = await runRow(workerRows({ root, sources, configFiles: false }), "validate-app-barrels");
      expect([result.ok, result.findings]).toEqual([true, []]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createCloudflareWorkerSteps() — the browser row", () => {
  it("puts test:browser last, on the push tier and behind the Playwright server", () => {
    const tiers = appSteps({ browser: true, assetConfig: "src/assets/config.ts", workerConfig: "wrangler.workers.jsonc" });
    const browser = flattenStepTiers(tiers).at(-1);

    expect(browser?.label).toBe("test:browser");
    expect(entriesOf(tiers.push)).toEqual([{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed", "test:browser"]);
    expect((browser === undefined ? [] : listRequirements(browser))[0]?.probe).toBeFunction();
    expect(browser !== undefined && !isCheckStep(browser) ? browser.cmd : undefined).toEqual(["playwright", "test", "--project=chromium"]);
  });

  it("omits the row for an app with no browser suite", () => {
    expect(labelsOf(workerRows())).not.toContain("test:browser");
    expect(labelsOf(workerRows({ browser: false }))).not.toContain("test:browser");
  });
});

describe("createCloudflareWorkerSteps() — the workerd row", () => {
  it("puts test:workerd last, on the push tier and behind the installed runtime", () => {
    const tiers = appSteps({ workerd: true, assetConfig: "src/assets/config.ts", workerConfig: "wrangler.workers.jsonc" });
    const workerd = flattenStepTiers(tiers).at(-1);

    expect(workerd?.label).toBe("test:workerd");
    expect(entriesOf(tiers.push)).toEqual([{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed", "test:workerd"]);
    expect((workerd === undefined ? [] : listRequirements(workerd))[0]?.tool).toBe("workerd");
  });

  it("declares no `widen`, so every run of the row is whole", () => {
    const workerd = workerRows({ workerd: true, assetConfig: "config/assets.ts", workerConfig: "wrangler.jsonc" }).at(-1);

    expect(workerd?.widen).toBeUndefined();
  });

  it("runs the consumer's workerd Playwright project", () => {
    const row = workerRows({ workerd: true }).at(-1);

    expect(row !== undefined && "cmd" in row ? row.cmd : undefined).toEqual(["playwright", "test", "--project=workerd"]);
  });

  it("orders the workerd row after the browser row when both opt-ins are taken", () => {
    expect(labelsOf(workerRows({ browser: true, workerd: true })).slice(-2)).toEqual(["test:browser", "test:workerd"]);
    expect(entriesOf(appSteps({ browser: true, workerd: true }).push)).toEqual([
      { tier: "runtime" },
      "validate-dev-bundle",
      "red-proof:unpushed",
      "test:browser",
      "test:workerd",
    ]);
  });

  it("omits the row for an app with no workerd suite", () => {
    expect(labelsOf(workerRows())).not.toContain("test:workerd");
    expect(labelsOf(workerRows({ workerd: false }))).not.toContain("test:workerd");
  });
});

describe("createCloudflareWorkerSteps() — the integration row", () => {
  it("puts test:integration on the push tier alone, after the workerd row", () => {
    const tiers = appSteps({ browser: true, workerd: true, integration: true });

    expect(entriesOf(tiers.push)).toEqual([
      { tier: "runtime" },
      "validate-dev-bundle",
      "red-proof:unpushed",
      "test:browser",
      "test:workerd",
      "test:integration",
    ]);
    for (const tier of ["static", "unit", "runtime"] as const) expect(entriesOf(tiers[tier])).not.toContain("test:integration");
  });

  it("runs the integration Playwright project behind the Playwright server under integration: true", () => {
    const row = workerRows({ integration: true }).at(-1);

    expect(row !== undefined && !isCheckStep(row) ? row.cmd : undefined).toEqual(["playwright", "test", "--project=integration"]);
    expect((row === undefined ? [] : listRequirements(row))[0]?.probe).toBeFunction();
  });

  it("honors the object form's project and label", () => {
    const row = workerRows({ integration: { project: "two-workers", label: "test:pair" } }).at(-1);

    expect(row?.label).toBe("test:pair");
    expect(row !== undefined && !isCheckStep(row) ? row.cmd : undefined).toEqual(["playwright", "test", "--project=two-workers"]);
  });

  it("defaults the object form to the integration project", () => {
    expect(workerRows({ integration: {} }).at(-1)?.label).toBe("test:integration");
  });

  const checkout = { tool: "auth-forge checkout", probe: () => false, hint: "clone auth-forge beside this repository" };
  const stub = { tool: "auth-forge stub", probe: () => true, hint: "run `bun run stub`" };

  it("probes the builder's own server requirement first, then the app's", () => {
    const row = workerRows({ integration: { requires: checkout } }).at(-1);
    const requirements = row === undefined ? [] : listRequirements(row);

    expect(requirements.map((required) => required.tool)).toEqual([createProjectServerRequirement().tool, "auth-forge checkout"]);
    expect(requirements[1]).toBe(checkout);
  });

  it("takes a list of the app's requirements in order, after the server", () => {
    const row = workerRows({ integration: { requires: [checkout, stub] } }).at(-1);

    expect((row === undefined ? [] : listRequirements(row)).slice(1)).toEqual([checkout, stub]);
  });

  it("keeps the server requirement alone when the app declares none", () => {
    const row = workerRows({ integration: { project: "two-workers" } }).at(-1);

    expect((row === undefined ? [] : listRequirements(row)).map((required) => required.tool)).toEqual([createProjectServerRequirement().tool]);
  });

  it("omits the row unless the opt-in is taken", () => {
    expect(labelsOf(workerRows())).not.toContain("test:integration");
    expect(labelsOf(workerRows({ integration: false }))).not.toContain("test:integration");
  });
});

describe("createCloudflareWorkerSteps() — the db rows", () => {
  it("emits the digests row on static, and the lint, replay and row-types rows on runtime, behind the installed runtime", () => {
    const tiers = appSteps({ db: true });
    const rows = flattenStepTiers(tiers).filter((step) => step.label.startsWith("db:"));

    expect(entriesOf(tiers.static).at(-1)).toBe("db:schema:digests");
    expect(entriesOf(tiers.runtime)).toEqual([{ tier: "unit" }, "db:lint", "db:schema", "db:types"]);
    expect(rows.map((step) => [step.label, listRequirements(step)[0]?.tool])).toEqual([
      ["db:schema:digests", undefined],
      ["db:lint", "workerd"],
      ["db:schema", "workerd"],
      ["db:types", "workerd"],
    ]);
  });

  it("runs forge db lint", () => {
    const step = workerRows({ db: true }).find((candidate) => candidate.label === "db:lint");
    expect(step !== undefined && "cmd" in step ? step.cmd : null).toEqual(["forge", "db", "lint", "--root", checkoutPath]);
  });

  it("emits no row that reads a local database's status", () => {
    expect(labelsOf(workerRows({ db: true })).filter((label) => label.includes("status"))).toEqual([]);
  });

  it("orders the db rows before the browser and workerd rows", () => {
    expect(labelsOf(workerRows({ db: true, browser: true, workerd: true })).slice(-10)).toEqual([
      "db:schema:digests",
      "test",
      "red-proof",
      "db:lint",
      "db:schema",
      "db:types",
      "validate-dev-bundle",
      "red-proof:unpushed",
      "test:browser",
      "test:workerd",
    ]);
  });

  it("omits every db row for an app with no database", () => {
    expect(labelsOf(workerRows()).filter((label) => label.startsWith("db:"))).toEqual([]);
    expect(labelsOf(workerRows({ db: false })).filter((label) => label.startsWith("db:"))).toEqual([]);
  });
});

describe("createCloudflareWorkerSteps() — the query-budget row", () => {
  const rowOf = (options: CloudflareWorkerStepOptions): Step | undefined => workerRows(options).find((step) => step.label === "db:queries");

  it("closes the runtime tier behind the installed runtime, after the `forge db` rows where the app has them", () => {
    const row = rowOf({ queryBudget: true });

    expect(entriesOf(appSteps({ db: true, queryBudget: true }).runtime)).toEqual([
      { tier: "unit" },
      "db:lint",
      "db:schema",
      "db:types",
      "db:queries",
    ]);
    expect(entriesOf(appSteps({ queryBudget: true }).runtime)).toEqual([{ tier: "unit" }, "db:queries"]);
    expect((row === undefined ? [] : listRequirements(row)).map(({ tool }) => tool)).toEqual(["workerd"]);
  });

  it("emits no row where the option is unset or declined", () => {
    expect([rowOf({ db: true }), rowOf({ db: true, queryBudget: false })]).toEqual([undefined, undefined]);
  });

  it.each([
    ["the default module", true, "tests/query-budget.ts"],
    ["the default module under an options object", {}, "tests/query-budget.ts"],
    ["the module the option names", { module: "scripts/budgets.ts" }, "scripts/budgets.ts"],
  ] as const)("judges %s, under the app's root", async (_label, queryBudget, module) => {
    const root = gateFixtureRoot({ [module]: "export const other = 1;\n" }, "forge-presets-");
    try {
      expect(crossingsOf(await runRow(workerRows({ root, queryBudget }), "db:queries"))).toEqual([
        [
          module,
          `\`${module}\` has no \`queryBudgets\` export — a query budget declaration module must export the value it holds as \`queryBudgets\`.`,
        ],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs whole for a change to the app's sources, its tests, its declaration or its migrations, and stays untouched for any other", () => {
    const files = [
      "app/worker.ts",
      "src/outside.ts",
      "tests/worker.test.ts",
      "scripts/budgets.ts",
      "scripts/other.ts",
      "config/db/migrations/0001_a.sql",
      "README.md",
    ];
    const tiers = resolved(appSteps({ sources: ["app/"], queryBudget: { module: "scripts/budgets.ts" } }));
    const reached = files.filter((path) => {
      const selection = selectStepRuns(tiers, { tier: "runtime", files, pending: [path] });
      if (!selection.ok) throw new Error(selection.error);
      return selection.data.reach["db:queries"] === "whole";
    });

    expect(reached).toEqual(["app/worker.ts", "tests/worker.test.ts", "scripts/budgets.ts", "config/db/migrations/0001_a.sql"]);
  });

  it("takes the watches the option names in place of the derived ones", () => {
    expect(rowOf({ queryBudget: { watches: ["db/**"] } })?.watches).toEqual(["db/**"]);
  });
});

describe("createCloudflareWorkerSteps() — the dev-bundle row", () => {
  it("emits validate-dev-bundle first on the push tier, right after the runtime ref, with no machine prerequisite", () => {
    const tiers = appSteps({ workerConfig: "wrangler.workers.jsonc" });
    const row = flattenStepTiers(tiers).find((step) => step.label === "validate-dev-bundle");

    expect(entriesOf(tiers.push)).toEqual([{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed"]);
    expect(row?.requires).toBeUndefined();
  });

  it("judges the worker config the app names", async () => {
    const root = gateFixtureRoot({ "wrangler.workers.jsonc": '{ "name": "app" }\n' }, "forge-presets-");
    try {
      const result = await runRow(workerRows({ root, workerConfig: "wrangler.workers.jsonc" }), "validate-dev-bundle");

      expect(result.findings.map((finding) => [finding.file, finding.message])).toContainEqual([
        "wrangler.workers.jsonc",
        "`main` is unstated in every deployment, so there is no deployed bundle to judge",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails a `*.dev.ts` helper that reaches main's bundle, with nothing configured", async () => {
    const root = gateFixtureRoot(DEV_MODULE_APP, "forge-presets-");
    try {
      const result = await runRow(workerRows({ root }), "validate-dev-bundle");

      expect(result.findings.filter((finding) => finding.message.startsWith("development code")).map((finding) => finding.file)).toEqual([
        "src/controllers/logs.dev.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createCloudflareWorkerSteps() — the service-worker row", () => {
  const ASSET_CONFIG = "assets.config.ts";

  async function builtApp(): Promise<string> {
    const root = gateFixtureRoot(
      {
        [ASSET_CONFIG]: `export const assetsConfig = { paths: { publicDir: "public/assets" }, js: { serviceWorker: { entry: "src/sw.ts" } } };\n`,
        "src/sw.ts": 'self.addEventListener("activate", () => {});\n',
      },
      "forge-preset-sw-",
    );
    await buildAll(await loadConfig({ root, configPath: ASSET_CONFIG }), { assetsPath: join(root, ".forge", "assets.ts") });
    return root;
  }

  function unitRun(root: string): readonly Step[] {
    const selection = selectStepRuns(resolved(appSteps({ root, assetConfig: ASSET_CONFIG })), { tier: "unit" });
    if (!selection.ok) throw new Error(selection.error);
    return selection.data.steps;
  }

  async function runUnitRow(root: string): Promise<CheckResult> {
    const row = unitRun(root).find((step) => step.label === "validate-service-worker");
    if (row === undefined || !isCheckStep(row)) throw new Error("no validate-service-worker row");
    return row.run("unit");
  }

  it("runs in the unit tier ahead of the test row that would read the built worker", () => {
    const labels = labelsOf(unitRun("/srv/apps/storefront"));

    expect(labels.indexOf("validate-service-worker")).toBeGreaterThan(labels.indexOf("validate-asset-manifest"));
    expect(labels.indexOf("validate-service-worker")).toBeLessThan(labels.indexOf("test"));
  });

  it("fails a unit run whose worker source changed after the last asset build, naming the source and the rebuild", async () => {
    const root = await builtApp();
    try {
      writeFileSync(join(root, "src", "sw.ts"), 'self.addEventListener("activate", () => caches.delete("old"));\n');

      const result = await runUnitRow(root);

      expect([result.ok, result.findings.map((f) => [f.message, f.detail])]).toEqual([
        false,
        [
          [
            "`src/sw.ts` changed since `public/sw.js` was built from `src/sw.ts`",
            ["run `forge assets build` (an app's `build:assets`) to rebuild the worker from its current sources"],
          ],
        ],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes a unit run straight after the asset build", async () => {
    const root = await builtApp();
    try {
      expect((await runUnitRow(root)).ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails a unit run whose built worker is missing", async () => {
    const root = await builtApp();
    try {
      rmSync(join(root, "public", "sw.js"));

      expect(crossingsOf(await runUnitRow(root))).toEqual([
        [".forge/sw.inputs.json", "`public/sw.js` is missing, though a build of `src/sw.ts` is recorded"],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createCloudflareWorkerSteps() — the test rows", () => {
  it("emits one row per set, in declared order, where the single test row stood", () => {
    const labels = labelsOf(
      workerRows({
        testSets: [
          { label: "test:unit", sources: ["tests/unit/"] },
          { label: "test:seam", sources: ["tests/seam/"] },
        ],
      }),
    );

    expect(labels).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test:unit",
      "test:seam",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("ignores tests when testSets is given, so one option cannot silently shadow the other's paths", () => {
    const steps = workerRows({ tests: ["tests/"], testSets: [{ label: "test:unit", sources: ["tests/unit/"] }] });

    expect(steps.find((step) => step.label === "test:unit")?.cmd).toEqual(["bun", "test", "--randomize", "tests/unit/"]);
    expect(labelsOf(steps)).not.toContain("test");
  });

  it("emits no test row at all for an empty testSets", () => {
    const tiers = appSteps({ testSets: [] });

    expect(labelsOf(flattenStepTiers(tiers)).filter((label) => label.startsWith("test"))).toEqual([]);
    expect(selectStepRuns(resolved(tiers), { tier: "static", only: ["test"] })).toMatchObject({ ok: false });
  });

  it("leaves a label colliding with another row to resolveTiers, which refuses the whole table", () => {
    const resolution = resolveTiers(appSteps({ testSets: [{ label: "lint", sources: ["tests/unit/"] }] }));

    expect(resolution.ok).toBe(false);
    expect(resolution.ok ? "" : resolution.error).toContain("Duplicate step label in the unit tier: lint");
  });
});

describe("createCloudflareWorkerSteps() — the opt-in check rows", () => {
  const SSR = { clientDirs: ["src/ui/client"], sources: ["src/"], entryPoints: ["mount.ts"] };
  const CONTRAST = { cssDir: "src/assets", tokenFiles: ["src/assets/tokens.css"], mappingFile: "src/assets/theme.css", pairs: [], criteria: {} };
  const IMPORT = { guarded: ["src/showcase"] };
  const SSR_SERVER = { ...SSR, serverDirs: ["src/app"] };
  const VENDOR = "src/vendor";

  it("puts validate-jsx after format, where a file-granular row runs before the slow lint", () => {
    const labels = labelsOf(workerRows({ jsx: {} }));

    expect(labels.indexOf("validate-jsx")).toBe(labels.indexOf("format") + 1);
    expect(labels.indexOf("validate-jsx")).toBeLessThan(labels.indexOf("lint:types"));
  });

  it("puts the ssr, client, import, vendor and contrast rows after lint:types, in that order", () => {
    const labels = labelsOf(workerRows({ ssrBoundary: SSR_SERVER, importBoundary: IMPORT, vendorDir: VENDOR, contrast: CONTRAST }));

    expect(labels).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-ssr-boundary",
      "validate-client-boundary",
      "validate-import-boundary",
      "validate-vendor-boundary",
      "validate-contrast",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("emits validate-import-boundary without validate-ssr-boundary, since neither implies the other", () => {
    const labels = labelsOf(workerRows({ importBoundary: IMPORT }));

    expect(labels).toContain("validate-import-boundary");
    expect(labels).not.toContain("validate-ssr-boundary");
  });

  it("emits validate-ssr-boundary without validate-import-boundary, the other direction of the same independence", () => {
    const labels = labelsOf(workerRows({ ssrBoundary: SSR }));

    expect(labels).toContain("validate-ssr-boundary");
    expect(labels).not.toContain("validate-import-boundary");
  });

  it("hands the row the preset's root and the app's crossings", async () => {
    const root = gateFixtureRoot({
      "src/showcase/mod.ts": "export const registerShowcase = () => 1;\n",
      "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n',
    });
    const rowOf = (crossings: ReadonlyMap<string, string>) =>
      workerRows({ root, importBoundary: { ...IMPORT, crossings } }).find((step) => step.label === "validate-import-boundary");
    const crossed = rowOf(new Map([["src/router.tsx", "the composition root"]]));
    const uncrossed = rowOf(new Map());
    if (crossed === undefined || !isCheckStep(crossed) || uncrossed === undefined || !isCheckStep(uncrossed))
      throw new Error("no import-boundary row");

    expect((await crossed.run("static")).ok).toBe(true);
    expect((await uncrossed.run("static")).ok).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("checks no features when the row opts into features on a root with no manifest, as a curation that dropped every feature leaves", async () => {
    const root = gateFixtureRoot({ "src/showcase/mod.ts": "export const registerShowcase = () => 1;\n", "src/app.ts": "export const app = 1;\n" });
    const row = workerRows({ root, importBoundary: { ...IMPORT, features: true } }).find((step) => step.label === "validate-import-boundary");
    if (row === undefined || !isCheckStep(row)) throw new Error("no import-boundary row");
    const result = await row.run("static");
    rmSync(root, { recursive: true, force: true });

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("fails the features row naming the field when the manifest is malformed", async () => {
    const root = gateFixtureRoot({
      "src/showcase/mod.ts": "export const registerShowcase = () => 1;\n",
      "config/features.config.ts": "export const features = { features: {} };\n",
    });
    const row = workerRows({ root, importBoundary: { ...IMPORT, features: true } }).find((step) => step.label === "validate-import-boundary");
    if (row === undefined || !isCheckStep(row)) throw new Error("no import-boundary row");
    const result = await row.run("static");
    rmSync(root, { recursive: true, force: true });

    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([
      false,
      ["config/features.config.ts: features: a manifest must name a feature"],
    ]);
  });

  it("guards the feature manifest's directories when the row opts into features", async () => {
    const root = curateFixtureRepo(CURATE_FIXTURE_MANIFEST);
    const row = workerRows({ root, importBoundary: { guarded: [], features: true } }).find((step) => step.label === "validate-import-boundary");
    if (row === undefined || !isCheckStep(row)) throw new Error("no import-boundary row");
    const result = await row.run("static");
    rmSync(root, { recursive: true, force: true });

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/app.ts", "import boundary crossed — `./showcase/demo` resolves to `src/showcase/demo.ts`"],
      ["src/app.ts", "import boundary crossed — `./contact/form` resolves to `src/contact/form.ts`"],
    ]);
  });

  it("reads no feature manifest when features are not opted into", async () => {
    const root = gateFixtureRoot({ "src/showcase/mod.ts": "export const registerShowcase = () => 1;\n", "src/app.ts": "export const app = 1;\n" });
    const row = workerRows({ root, importBoundary: IMPORT }).find((step) => step.label === "validate-import-boundary");
    if (row === undefined || !isCheckStep(row)) throw new Error("no import-boundary row");
    const result = await row.run("static");
    rmSync(root, { recursive: true, force: true });

    expect(result.ok).toBe(true);
  });

  it("omits every such row for an app that configures none of them", () => {
    const labels = labelsOf(workerRows());

    expect(labels).not.toContain("validate-jsx");
    expect(labels).not.toContain("validate-ssr-boundary");
    expect(labels).not.toContain("validate-import-boundary");
    expect(labels).not.toContain("validate-contrast");
  });
});

describe("createCloudflareWorkerSteps() — the client-boundary row", () => {
  const SSR = { clientDirs: ["src/ui/client"], sources: ["src/"], entryPoints: ["mount.ts"] };
  const SSR_SERVER = { ...SSR, serverDirs: ["src/app"] };
  const CLIENT_TREE = { "src/app/config.ts": "export const SECRET = 1;\n", "src/ui/client/util.ts": "export const util = 1;\n" };

  it("emits validate-client-boundary only when ssrBoundary names serverDirs", () => {
    expect(labelsOf(workerRows({ ssrBoundary: SSR }))).not.toContain("validate-client-boundary");
    expect(labelsOf(workerRows({ ssrBoundary: SSR_SERVER }))).toContain("validate-client-boundary");
  });

  it("fails a client module importing a server directory at value, naming the client file", async () => {
    const root = gateFixtureRoot({
      ...CLIENT_TREE,
      "src/ui/client/main.ts": 'import { SECRET } from "../../app/config";\nexport const main = SECRET;\n',
    });
    const result = await runRow(workerRows({ root, ssrBoundary: SSR_SERVER }), "validate-client-boundary");
    rmSync(root, { recursive: true, force: true });

    expect(result.ok).toBe(false);
    expect(crossingsOf(result)).toEqual([
      ["src/ui/client/main.ts", "import boundary crossed — `../../app/config` resolves to `src/app/config.ts`"],
    ]);
  });

  it("passes a client tree importing only within itself", async () => {
    const root = gateFixtureRoot({ ...CLIENT_TREE, "src/ui/client/main.ts": 'import { util } from "./util";\nexport const main = util;\n' });
    const result = await runRow(workerRows({ root, ssrBoundary: SSR_SERVER }), "validate-client-boundary");
    rmSync(root, { recursive: true, force: true });

    expect(result.ok).toBe(true);
  });

  it("still fails a server module importing the client tree on the ssr row once serverDirs is set", async () => {
    const root = gateFixtureRoot({
      ...CLIENT_TREE,
      "src/ui/client/main.ts": 'import { util } from "./util";\nexport const main = util;\n',
      "src/app/router.ts": 'import { util } from "../ui/client/util";\nexport const router = util;\n',
    });
    const crossed = await runRow(workerRows({ root, ssrBoundary: SSR_SERVER }), "validate-ssr-boundary");
    rmSync(join(root, "src/app/router.ts"));
    const clean = await runRow(workerRows({ root, ssrBoundary: SSR_SERVER }), "validate-ssr-boundary");
    rmSync(root, { recursive: true, force: true });

    expect(crossingsOf(crossed)).toEqual([["src/app/router.ts", "SSR boundary crossed"]]);
    expect(clean.ok).toBe(true);
  });
});

describe("createCloudflareWorkerSteps() — the vendor-boundary row", () => {
  const VENDOR = "src/vendor";
  const VENDOR_TREE = {
    "src/app/x.ts": "export const x = 1;\n",
    "src/router.ts": "export const router = 1;\n",
    "src/vendor/sibling/mod.ts": "export const sibling = 1;\n",
  };

  async function vendorResult(files: Record<string, string>, vendorDir = VENDOR): Promise<CheckResult> {
    const root = gateFixtureRoot(files);
    const result = await runRow(workerRows({ root, vendorDir }), "validate-vendor-boundary");
    rmSync(root, { recursive: true, force: true });
    return result;
  }

  it("emits no validate-vendor-boundary without vendorDir, and only that row beyond the default with it", () => {
    const plain = labelsOf(workerRows());
    const vendored = labelsOf(workerRows({ vendorDir: VENDOR }));

    expect(plain).not.toContain("validate-vendor-boundary");
    expect(vendored.filter((label) => !plain.includes(label))).toEqual(["validate-vendor-boundary"]);
  });

  it("fails a vendor module importing a directory beside the vendor tree", async () => {
    const result = await vendorResult({ ...VENDOR_TREE, "src/vendor/lib/mod.ts": 'import { x } from "../../app/x";\nexport const lib = x;\n' });

    expect(result.ok).toBe(false);
    expect(crossingsOf(result)).toEqual([["src/vendor/lib/mod.ts", "import boundary crossed — `../../app/x` resolves to `src/app/x.ts`"]]);
  });

  it("fails a vendor module importing a source file beside the vendor tree", async () => {
    const result = await vendorResult({
      ...VENDOR_TREE,
      "src/vendor/lib/mod.ts": 'import { router } from "../../router";\nexport const lib = router;\n',
    });

    expect(result.ok).toBe(false);
    expect(crossingsOf(result)).toEqual([["src/vendor/lib/mod.ts", "import boundary crossed — `../../router` resolves to `src/router.ts`"]]);
  });

  it("passes a vendor module importing only the vendor tree and a bare package", async () => {
    const result = await vendorResult({
      ...VENDOR_TREE,
      "src/vendor/lib/mod.ts":
        'import { sibling } from "../sibling/mod";\nimport { object } from "valibot";\nexport const lib = [sibling, object];\n',
    });

    expect(result.ok).toBe(true);
  });

  it("leaves a spec beside the vendor tree unguarded, so it cannot misconfigure the row", async () => {
    const result = await vendorResult({
      ...VENDOR_TREE,
      "src/router.test.ts": "export const spec = 1;\n",
      "src/vendor/lib/mod.ts": 'import { sibling } from "../sibling/mod";\nexport const lib = sibling;\n',
    });

    expect(result.ok).toBe(true);
  });

  it("lists what sits beside the vendor tree when the row runs, not when the table is built", async () => {
    const root = gateFixtureRoot({ ...VENDOR_TREE, "src/vendor/lib/mod.ts": "export const lib = 1;\n" });
    const steps = workerRows({ root, vendorDir: VENDOR });
    mkdirSync(join(root, "src/late"));
    writeFileSync(join(root, "src/late/mod.ts"), "export const late = 1;\n");
    writeFileSync(join(root, "src/vendor/lib/late.ts"), 'import { late } from "../../late/mod";\nexport const lib = late;\n');
    const result = await runRow(steps, "validate-vendor-boundary");
    rmSync(root, { recursive: true, force: true });

    expect(crossingsOf(result)).toEqual([["src/vendor/lib/late.ts", "import boundary crossed — `../../late/mod` resolves to `src/late/mod.ts`"]]);
  });

  it("builds the table under a missing root without throwing, and fails the row when it runs", async () => {
    const steps = workerRows({ root: "/nowhere", vendorDir: VENDOR });
    const result = await runRow(steps, "validate-vendor-boundary");

    expect(result.ok).toBe(false);
    expect(crossingsOf(result)).toEqual([
      [undefined, "`src/vendor` matched no source — refusing to report a green import-boundary gate that scanned nothing"],
    ]);
  });

  it("still guards the vendor tree's neighbors when vendorDir ends in a slash", async () => {
    const result = await vendorResult(
      { ...VENDOR_TREE, "src/vendor/lib/mod.ts": 'import { x } from "../../app/x";\nexport const lib = x;\n' },
      "src/vendor/",
    );

    expect(crossingsOf(result)).toEqual([["src/vendor/lib/mod.ts", "import boundary crossed — `../../app/x` resolves to `src/app/x.ts`"]]);
  });

  it("guards the root's other entries when the vendor tree sits directly under the root", async () => {
    const result = await vendorResult(
      { "lib/x.ts": "export const x = 1;\n", "vendor/a/mod.ts": 'import { x } from "../../lib/x";\nexport const a = x;\n' },
      "vendor",
    );

    expect(crossingsOf(result)).toEqual([["vendor/a/mod.ts", "import boundary crossed — `../../lib/x` resolves to `lib/x.ts`"]]);
  });
});

describe("createCloudflareWorkerSteps() — the design rows", () => {
  it("emits four rows before test when no cssDir is given", () => {
    const labels = labelsOf(workerRows({ design: { stylesheet: "src/assets/tailwind.css" } }));

    expect(labels).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-modern-css",
      "validate-class-order",
      "validate-class-tokens",
      "validate-css-coverage",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
    expect(labels).not.toContain("validate-css-tokens");
  });

  it("adds validate-css-tokens after the coverage row when a cssDir is given", () => {
    expect(labelsOf(workerRows({ design: DESIGN }))).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-modern-css",
      "validate-class-order",
      "validate-class-tokens",
      "validate-css-coverage",
      "validate-css-tokens",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("omits every design row for an app that does not use ui/*", () => {
    const labels = labelsOf(workerRows({ assetConfig: "src/assets/config.ts" }));

    expect(labels).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "types:assets",
      "validate-asset-manifest",
      "validate-service-worker",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "validate-consumer-css-sources",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("defaults design.sources to src/ only, so class-order never reads a spec's fixture literal", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-preset-"));
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "tests"));
    writeFileSync(join(root, "src", "view.tsx"), 'export const view = <div class="flex p-4" />;\n');
    const conflicting = ["p-2", "p-4"].join(" ");
    writeFileSync(join(root, "tests", "cn.test.tsx"), `export const fixture = <div class="${conflicting}" />;\n`);

    expect(await classOrderResult({ root, design: { stylesheet: "x.css" } })).toBe(true);
    expect(await classOrderResult({ root, design: { stylesheet: "x.css", sources: ["src/", "tests/"] } })).toBe(false);

    rmSync(root, { recursive: true, force: true });
  });
});

describe("createCloudflareWorkerSteps() — design.sources against the table's own sources", () => {
  it("keeps the design rows on src/ when the table's top-level sources also name tests/, never falling back to them", () => {
    const steps = workerRows({ sources: ["src/", "tests/"], design: DESIGN });
    const watched = Object.fromEntries(
      steps
        .filter((step) => ["lint", "validate-modern-css", "validate-class-order"].includes(step.label))
        .map((step) => [step.label, step.watches]),
    );

    expect(watched).toEqual({
      lint: ["src", "src/**", "tests", "tests/**", ".oxlintrc*", ".eslintignore", ".gitignore"],
      "validate-modern-css": ["src", "src/**"],
      "validate-class-order": ["src", "src/**"],
    });
  });
});

async function classOrderResult(options: Parameters<typeof appSteps>[0]): Promise<boolean> {
  const step = workerRows(options).find((s) => s.label === "validate-class-order");
  if (step === undefined || !isCheckStep(step)) throw new Error("validate-class-order missing");
  return (await step.run("static")).ok;
}

describe("createCloudflareWorkerSteps() — the generated-type commands", () => {
  it("runs the rows that write or judge a gitignored build every time, and no other", () => {
    const rows = workerRows(EVERY_OPTION).filter((step) => step.everyRun === true);

    expect(rows.map((step) => step.label).sort()).toEqual([
      "types:assets",
      "types:cf-runtime",
      "validate-asset-manifest",
      "validate-service-worker",
    ]);
  });

  it("stamps validate-generated-types by its verdict, so a stray file in the gitignored `.types/` changes the stamp", async () => {
    const root = gateFixtureRoot();
    try {
      const row = workerRows({ root }).find((step) => step.label === "validate-generated-types");
      const before = await row?.stamp?.(root);
      mkdirSync(join(root, ".types"), { recursive: true });
      writeFileSync(join(root, ".types/worker-configuration.d.ts"), "// Generated by Wrangler by running `wrangler types`\n");
      const after = await row?.stamp?.(root);

      expect([before === undefined, after === undefined, before === after]).toEqual([false, false, false]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("creates `.types/` in a root that has none, as a fresh clone does, and writes the runtime types there", () => {
    const root = gateFixtureRoot({ "wrangler.jsonc": '{ "name": "fixture", "compatibility_date": "2026-01-01" }\n' }, "forge-presets-");
    try {
      const result = generateRuntimeTypes(root, undefined, installedWrangler);
      expect([result.ok, result.findings, readFileSync(join(root, ".types/cloudflare.d.ts"), "utf-8").length > 0]).toEqual([true, [], true]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("runs `wrangler types` for runtime types only, pointed at the worker config when one is set", () => {
    const root = gateFixtureRoot({}, "forge-presets-");
    try {
      const calls: string[][] = [];
      const spawn: SpawnSync = (command, args) => {
        calls.push([command, ...args]);
        return { status: 0, stdout: "", stderr: "" };
      };
      generateRuntimeTypes(root, undefined, spawn);
      generateRuntimeTypes(root, "wrangler.workers.jsonc", spawn);
      expect(calls).toEqual([
        ["wrangler", "types", "./.types/cloudflare.d.ts", "--no-include-env"],
        ["wrangler", "types", "./.types/cloudflare.d.ts", "--no-include-env", "--config", "wrangler.workers.jsonc"],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails a wrangler that exits non-zero, carrying the last 20 lines of its output", () => {
    const root = gateFixtureRoot({}, "forge-presets-");
    try {
      const lines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
      const spawn: SpawnSync = () => ({ status: 1, stdout: lines.slice(0, 10).join("\n"), stderr: `\n${lines.slice(10).join("\n")}\n` });
      const result = generateRuntimeTypes(root, undefined, spawn);
      expect([result.ok, result.findings.map((finding) => [finding.message, finding.detail])]).toEqual([
        false,
        [["`wrangler types ./.types/cloudflare.d.ts --no-include-env` failed (exit 1)", lines.slice(5)]],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the Env interface to `forge cf gen env`: types:cf-runtime is the one row that runs `wrangler types`", () => {
    const rows = workerRows(EVERY_OPTION);
    const wranglerTypes = rows.filter((s): s is CommandStep => !isCheckStep(s) && s.cmd[0] === "wrangler" && s.cmd[1] === "types");

    expect([wranglerTypes, rows.filter((s) => s.label === "types:cf-runtime").map(isCheckStep)]).toEqual([[], [true]]);
  });

  it("drops the types:cf-runtime row and the check of what it writes under wranglerTypes: false, for an app that supplies its runtime types itself", () => {
    const on = labelsOf(workerRows(EVERY_OPTION));
    const off = labelsOf(workerRows({ ...EVERY_OPTION, wranglerTypes: false }));

    expect({ dropped: on.filter((label) => !off.includes(label)), added: off.filter((label) => !on.includes(label)) }).toEqual({
      dropped: ["types:cf-runtime", "validate-generated-types"],
      added: [],
    });
  });

  it("accepts the table for a project whose `.types/` holds only gitignored output, running validate-generated-types on every change", () => {
    const tiers = appSteps();
    const step = flattenStepTiers(tiers).find((row) => row.label === "validate-generated-types");

    expect(step?.watches).toBeUndefined();
    expect(
      selectStepRuns(resolved(tiers), {
        tier: "unit",
        files: ["src/worker.ts", "tests/worker.test.ts", "config/steps.config.ts", "wrangler.jsonc", ".gitignore"],
      }),
    ).toMatchObject({ ok: true });
  });

  it("fails a `.types/` file no row writes, such as worker-configuration.d.ts, naming the file", async () => {
    const retired =
      "/* eslint-disable */\n// Generated by Wrangler by running `wrangler types ./.types/worker-configuration.d.ts`\ninterface Env {}\n";
    const root = gateFixtureRoot({ ".types/cloudflare.d.ts": "", ".types/worker-configuration.d.ts": retired }, "forge-presets-");
    try {
      const result = await runRow(workerRows({ root }), "validate-generated-types");
      expect([result.ok, crossingsOf(result)]).toEqual([
        false,
        [[".types/worker-configuration.d.ts", "`.types/worker-configuration.d.ts` is written by no row of this table, so nothing regenerates it"]],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes the runtime types, a stub written by hand beside them, and a project with no `.types/` yet", async () => {
    for (const files of [
      { ".types/cloudflare.d.ts": "", ".types/bun-test.d.ts": "declare module 'bun:test' {}\n" },
      { "wrangler.jsonc": "{}\n" },
    ]) {
      const root = gateFixtureRoot(files, "forge-presets-");
      try {
        const result = await runRow(workerRows({ root }), "validate-generated-types");
        expect([result.ok, result.findings]).toEqual([true, []]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("emits the asset step with --out, since the emitter writes nothing useful without one", () => {
    const assets = workerRows({ assetConfig: "src/assets/config.ts" }).find((s) => s.label === "types:assets");

    expect(assets?.cmd).toEqual([
      "forge",
      "assets",
      "gen",
      "types",
      "--config",
      "src/assets/config.ts",
      "--out",
      ".forge/assets.ts",
      "--root",
      checkoutPath,
    ]);
  });

  it("lets an app place the emitted module somewhere other than .forge/assets.ts", () => {
    const assets = workerRows({ assetConfig: "src/assets/config.ts", assetOut: "generated/assets.ts" }).find((s) => s.label === "types:assets");

    expect(assets?.cmd).toEqual([
      "forge",
      "assets",
      "gen",
      "types",
      "--config",
      "src/assets/config.ts",
      "--out",
      "generated/assets.ts",
      "--root",
      checkoutPath,
    ]);
  });

  it("runs the asset emitter in the preset's root rather than letting the CLI derive one from forge's install path", () => {
    const assets = workerRows({ root: "/srv/apps/storefront", assetConfig: "src/assets/config.ts" }).find((s) => s.label === "types:assets");

    expect(assets?.cmd).toEqual([
      "forge",
      "assets",
      "gen",
      "types",
      "--config",
      "src/assets/config.ts",
      "--out",
      ".forge/assets.ts",
      "--root",
      "/srv/apps/storefront",
    ]);
  });

  it("passes types:assets only flags that `forge assets gen types` declares", () => {
    const step = workerRows({ root: "/srv/apps/storefront", assetConfig: "src/assets/config.ts" }).find((s) => s.label === "types:assets");
    const cmd = step !== undefined && "cmd" in step ? step.cmd : [];
    const gen = createAssetsCommands().commands.find((c) => c.name === "gen");
    const declared = Object.keys(gen?.commands.find((c) => c.name === "types")?.flags ?? {});
    const passed = cmd.filter((token) => token.startsWith("--")).map((token) => token.slice(2));

    expect([cmd.slice(0, 4), passed.filter((flag) => !declared.includes(flag))]).toEqual([["forge", "assets", "gen", "types"], []]);
  });

  it("omits types:assets entirely when no asset config is given", () => {
    expect(labelsOf(workerRows())).not.toContain("types:assets");
  });

  it("judges the app's stylesheet entries against the sources.css exports of the installed @y-core/forge", async () => {
    const root = gateFixtureRoot(
      {
        "node_modules/@y-core/forge/package.json": JSON.stringify({
          exports: { "./app": "./src/app/mod.ts", "./app/sources.css": "./src/app/sources.css" },
        }),
        "node_modules/@y-core/forge/src/app/mod.ts": 'export const createApp = () => ({ class: "flex gap-4" });\n',
        "src/worker.ts": 'import { createApp } from "@y-core/forge/app";\n\nexport default createApp();\n',
        "src/assets/main.css": '@import "tailwindcss";\n',
        "src/assets/config.ts":
          'export const assetsConfig = { css: [{ tool: "tailwindcss", input: "src/assets/main.css", output: "css/main.css" }] };\n',
      },
      "forge-presets-",
    );
    try {
      const result = await runRow(workerRows({ root, assetConfig: "src/assets/config.ts" }), "validate-consumer-css-sources");

      expect([result.ok, result.findings.map((finding) => [finding.file, finding.detail?.[0]])]).toEqual([
        false,
        [["src/assets/main.css", 'add: @import "@y-core/forge/app/sources.css";']],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads the asset config path it is given and passes once the stylesheet imports the namespace's sources.css", async () => {
    const root = gateFixtureRoot(
      {
        "node_modules/@y-core/forge/package.json": JSON.stringify({
          exports: { "./app": "./src/app/mod.ts", "./app/sources.css": "./src/app/sources.css" },
        }),
        "node_modules/@y-core/forge/src/app/mod.ts": 'export const createApp = () => ({ class: "flex gap-4" });\n',
        "src/worker.ts": 'import { createApp } from "@y-core/forge/app";\n\nexport default createApp();\n',
        "src/assets/main.css": '@import "tailwindcss";\n',
        "src/assets/admin.css": '@import "tailwindcss";\n@import "@y-core/forge/app/sources.css";\n',
        "src/assets/config.ts":
          'export const assetsConfig = { css: [{ tool: "tailwindcss", input: "src/assets/main.css", output: "css/main.css" }] };\n',
        "config/web-assets.ts":
          'export const assetsConfig = { css: [{ tool: "tailwindcss", input: "src/assets/admin.css", output: "css/admin.css" }] };\n',
      },
      "forge-presets-",
    );
    try {
      const result = await runRow(workerRows({ root, assetConfig: "config/web-assets.ts" }), "validate-consumer-css-sources");

      expect([result.ok, result.findings]).toEqual([true, []]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("omits validate-consumer-css-sources when no asset config is given", () => {
    expect(labelsOf(workerRows())).not.toContain("validate-consumer-css-sources");
  });
});

describe("createCloudflareWorkerSteps() — options", () => {
  it("refuses to build a table with no root stated and none to derive, rather than defaulting to the working directory", () => {
    expect(() => createCloudflareWorkerSteps()).toThrow("Cannot determine the application root");
  });

  it("emits validate-config-files by default and drops it under configFiles: false, for an app keeping no `config/`", () => {
    expect([
      labelsOf(workerRows()).includes("validate-config-files"),
      labelsOf(workerRows({ configFiles: false })).includes("validate-config-files"),
    ]).toEqual([true, false]);
  });

  it("defaults the linted and tested paths to src/ and tests/", () => {
    const steps = workerRows();

    expect(steps.find((step) => step.label === "lint")?.cmd).toEqual([
      "bun",
      "lint",
      "--no-script",
      "-c",
      ".oxlintrc.json",
      "--max-warnings=0",
      "src/",
      "tests/",
    ]);
    expect(steps.find((step) => step.label === "format")?.cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/", "tests/"]);
    expect(steps.find((step) => step.label === "test")?.cmd).toEqual(["bun", "test", "--randomize", "tests/"]);
  });

  it("typechecks the node program by its own tsconfig, so tests/ compiles apart from the Worker program", () => {
    expect(workerRows().find((step) => step.label === "typecheck:node")?.cmd).toEqual([
      "bun",
      "check",
      "--no-script",
      "--no-pretty",
      "-p",
      "tsconfig.node.json",
    ]);
  });

  it("typechecks the build-time program by its own tsconfig right after the node program, tailing 20 lines", () => {
    const rows = workerRows();
    const labels = labelsOf(rows);

    expect(rows.find((step) => step.label === "typecheck:config")).toEqual({
      label: "typecheck:config",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tsconfig.config.json"],
    });
    expect(labels.indexOf("typecheck:config") - labels.indexOf("typecheck:node")).toBe(1);
  });

  it("threads sources through both the lint command and its fixer", () => {
    const lint = workerRows({ sources: ["src/", "tests/", "scripts/"] }).find((step) => step.label === "lint");

    expect(lint?.cmd).toEqual(["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--max-warnings=0", "src/", "tests/", "scripts/"]);
    expect(fixerOf(lint)).toEqual(["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--fix", "src/", "tests/", "scripts/"]);
  });

  it("threads sources through both the format command and its fixer", () => {
    const format = workerRows({ sources: ["src/", "tests/", "scripts/"] }).find((step) => step.label === "format");

    expect(format?.cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/", "tests/", "scripts/"]);
    expect(fixerOf(format)).toEqual(["bun", "fmt", "--no-script", "src/", "tests/", "scripts/"]);
  });

  it("passes every test path to one bun test invocation", () => {
    const test = workerRows({ tests: ["tests/unit/", "tests/seam/"] }).find((step) => step.label === "test");

    expect(test?.cmd).toEqual(["bun", "test", "--randomize", "tests/unit/", "tests/seam/"]);
  });
});

describe("createCloudflareWorkerSteps() — the type-aware lint row", () => {
  it("emits lint:types on the static tier, immediately after format", () => {
    const steps = workerRows({ sources: ["src/", "tests/"] });
    const row = steps.find((step) => step.label === "lint:types");

    expect(entriesOf(appSteps({ sources: ["src/", "tests/"] }).static)).toContain("lint:types");
    expect(row?.cmd).toEqual([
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
      "tests/",
    ]);
    expect(labelsOf(steps).indexOf("lint:types")).toBe(labelsOf(steps).indexOf("format") + 1);
  });

  it("threads sources through, so an app that lints scripts/ type-checks them too", () => {
    const row = workerRows({ sources: ["src/", "scripts/"] }).find((step) => step.label === "lint:types");

    expect(row?.cmd?.slice(-2)).toEqual(["src/", "scripts/"]);
  });

  it("orders lint:types ahead of the browser and workerd rows", () => {
    const labels = labelsOf(workerRows({ browser: true, workerd: true }));

    expect(labels.indexOf("lint:types")).toBeLessThan(labels.indexOf("test:browser"));
    expect(labels.indexOf("lint:types")).toBeLessThan(labels.indexOf("test:workerd"));
  });
});

describe("createCloudflareWorkerSteps() — the markdown row", () => {
  it("emits validate-markdown on the static tier, between format and lint:types", () => {
    const steps = workerRows({ markdown: { sources: ["docs"] } });

    expect(entriesOf(appSteps({ markdown: { sources: ["docs"] } }).static)).toContain("validate-markdown");
    expect(labelsOf(steps)).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "validate-markdown",
      "lint:types",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("gives the row a fixer, so `--fix` normalizes prose the formatter is told to ignore", () => {
    const steps = workerRows({ markdown: { sources: ["docs"] } });
    const row = steps.find((step) => step.label === "validate-markdown");

    expect(row !== undefined && isCheckStep(row) && row.fix !== undefined).toBe(true);
  });

  it("omits the row for an app that does not opt in", () => {
    expect(labelsOf(workerRows())).not.toContain("validate-markdown");
  });
});

describe("createCloudflareWorkerSteps() — the warden step", () => {
  it("emits `warden sync --check` after format, with the sync itself as its fixer", () => {
    const steps = workerRows({ warden: true });
    const warden = steps.find((step) => step.label === "warden");

    expect(warden?.cmd).toEqual(["warden", "sync", "--check"]);
    expect(fixerOf(warden)).toEqual(["warden", "sync"]);
    expect(labelsOf(steps)).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint",
      "format",
      "lint:types",
      "warden",
      "validate-dev-boundary",
      "validate-deploy-unarmed",
      "validate-declared-imports",
      "validate-app-barrels",
      "validate-constant-casing",
      "validate-fake-names",
      "validate-config-files",
      "test",
      "red-proof",
      "validate-dev-bundle",
      "red-proof:unpushed",
    ]);
  });

  it("omits the step entirely for an app that does not clone the corpus", () => {
    expect(labelsOf(workerRows())).not.toContain("warden");
    expect(labelsOf(workerRows({ warden: false }))).not.toContain("warden");
  });
});

const SECRETS_WRANGLER = `{ "name": "app", "vars": { "BASE_URL": "https://example.com" }, "secrets": { "required": ["API_KEY"] } }`;

const envRoots: string[] = [];

afterAll(() => {
  for (const root of envRoots) rmSync(root, { recursive: true, force: true });
});

function envRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot({ "src/app/.keep": "", ...files }, "forge-env-schema-");
  envRoots.push(root);
  return root;
}

function envSchemaRow(options: CloudflareWorkerStepOptions): CheckStep {
  const row = workerRows(options).find((step) => step.label === "validate-env-schema");
  if (row === undefined || !isCheckStep(row) || row.everyRun === true || row.fix === undefined)
    throw new Error("no fixable validate-env-schema row");
  return row;
}

function fileAndCommand(result: CheckResult): [boolean, (string | undefined)[][]] {
  return [result.ok, result.findings.map((finding) => [finding.file, finding.detail?.at(-1)])];
}

describe("createCloudflareWorkerSteps() — the env-schema row", () => {
  it("fails a var renamed in wrangler.jsonc, naming the schema file and the regenerate command, and passes after its fix", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
    const row = envSchemaRow({ root });
    await row.fix?.();
    writeFileSync(join(root, "wrangler.jsonc"), SECRETS_WRANGLER.replace("BASE_URL", "SITE_URL"));

    expect(fileAndCommand(await row.run())).toEqual([false, [["src/app/env.schema.ts", "run `forge cf gen env`"]]]);
    await row.fix?.();
    expect(fileAndCommand(await row.run())).toEqual([true, []]);
  });

  it("fails a ratelimits period changed in wrangler.jsonc without regenerating, naming the schema file, and passes after its fix", async () => {
    const limited = (period: number) =>
      SECRETS_WRANGLER.replace(
        /}$/,
        `, "ratelimits": [{ "name": "LOGIN_LIMITER", "namespace_id": "1001", "simple": { "limit": 5, "period": ${period} } }] }`,
      );
    const root = envRoot({ "wrangler.jsonc": limited(60) });
    const row = envSchemaRow({ root });
    await row.fix?.();
    writeFileSync(join(root, "wrangler.jsonc"), limited(10));

    expect(fileAndCommand(await row.run())).toEqual([false, [["src/app/env.schema.ts", "run `forge cf gen env`"]]]);
    await row.fix?.();
    expect(fileAndCommand(await row.run())).toEqual([true, []]);
  });

  const LIMITER = `{ "name": "LOGIN_LIMITER", "namespace_id": "1001", "simple": { "limit": 5, "period": 60 } }`;
  const unrenderable = [
    {
      name: "a ratelimits period wrangler does not accept",
      wrangler: SECRETS_WRANGLER.replace(/}$/, `, "ratelimits": [${LIMITER.replace('"period": 60', '"period": 30')}] }`),
      names: ["LOGIN_LIMITER", "30"],
    },
    {
      name: "an env.* ratelimits period that differs from the top level",
      wrangler: SECRETS_WRANGLER.replace(
        /}$/,
        `, "ratelimits": [${LIMITER}], "env": { "staging": { "ratelimits": [${LIMITER.replace('"period": 60', '"period": 10')}] } } }`,
      ),
      names: ["LOGIN_LIMITER", "env.staging"],
    },
  ];
  for (const { name, wrangler, names } of unrenderable) {
    it(`reports ${name} as a finding on the wrangler file naming the binding, rather than throwing`, async () => {
      const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
      const row = envSchemaRow({ root });
      await row.fix?.();
      writeFileSync(join(root, "wrangler.jsonc"), wrangler);
      const result = await row.run();

      expect(fileAndCommand(result)).toEqual([false, [["wrangler.jsonc", "run `forge cf gen env`"]]]);
      expect(names.filter((fragment) => !result.findings[0]?.message.includes(fragment))).toEqual([]);
    });
  }

  it("passes a committed schema unchanged when an env.* sets its own ratelimits limit", async () => {
    const limited = (env: string) => SECRETS_WRANGLER.replace(/}$/, `, "ratelimits": [${LIMITER}]${env} }`);
    const root = envRoot({ "wrangler.jsonc": limited("") });
    const row = envSchemaRow({ root });
    await row.fix?.();
    writeFileSync(
      join(root, "wrangler.jsonc"),
      limited(`, "env": { "dev": { "ratelimits": [${LIMITER.replace('"limit": 5', '"limit": 500')}] } }`),
    );

    expect(fileAndCommand(await row.run())).toEqual([true, []]);
  });

  it("passes on the schema its own fix writes", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
    const row = envSchemaRow({ root });
    await row.fix?.();

    expect((await row.run()).ok).toBe(true);
  });

  it("passes on the schema the command's renderer produces, so the row and `forge cf gen env` agree", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
    writeFileSync(join(root, "src/app/env.schema.ts"), (await renderEnvSchema(root, defaultEnvFlags())).text);

    expect((await envSchemaRow({ root }).run()).ok).toBe(true);
  });

  it("names the first line that differs, as committed and as freshly rendered", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
    const row = envSchemaRow({ root });
    await row.fix?.();
    writeFileSync(join(root, "wrangler.jsonc"), SECRETS_WRANGLER.replace("BASE_URL", "SITE_URL"));

    expect((await row.run()).findings[0]?.detail?.[0]).toBe("line 10: committed `  BASE_URL: v.string(),`, fresh `  SITE_URL: v.string(),`");
  });

  it("fails a missing schema file, naming the file and the regenerate command", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });

    expect(fileAndCommand(await envSchemaRow({ root }).run())).toEqual([false, [["src/app/env.schema.ts", "run `forge cf gen env`"]]]);
  });

  const unloadable = [
    { name: "a missing worker config", files: {} },
    // Names no Worker, so the config loader refuses it.
    { name: "a malformed worker config", files: { "wrangler.jsonc": `{ "secrets": { "required": ["API_KEY"] } }` } },
    { name: "a worker config that does not parse", files: { "wrangler.jsonc": `{ "name": ` } },
  ];
  for (const { name, files } of unloadable) {
    it(`reports ${name} as a finding on the wrangler file rather than throwing`, async () => {
      const root = envRoot(files);

      expect(fileAndCommand(await envSchemaRow({ root }).run())).toEqual([false, [["wrangler.jsonc", "run `forge cf gen env`"]]]);
    });
  }

  it("omits the row under `envSchema: false`", () => {
    expect(labelsOf(workerRows({ envSchema: false }))).not.toContain("validate-env-schema");
  });

  it("names a moved `envSchema.out` in the regenerate command", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });

    expect(fileAndCommand(await envSchemaRow({ root, envSchema: { out: "src/app/env-schema.ts" } }).run())).toEqual([
      false,
      [["src/app/env-schema.ts", "run `forge cf gen env --out src/app/env-schema.ts`"]],
    ]);
  });

  it("writes and compares the schema at a moved `envSchema.out`, with its header naming that path", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });
    const row = envSchemaRow({ root, envSchema: { out: "src/app/env-schema.ts" } });
    await row.fix?.();
    const header = readFileSync(join(root, "src/app/env-schema.ts"), "utf-8").split("\n")[0];
    const passed = (await row.run()).ok;
    writeFileSync(join(root, "src/app/env-schema.ts"), "export {};\n");

    expect([header, passed, existsSync(join(root, "src/app/env.schema.ts"))]).toEqual([
      "// GENERATED — do not edit; run `forge cf gen env --out src/app/env-schema.ts`.",
      true,
      false,
    ]);
    expect(fileAndCommand(await row.run())[1].map(([file]) => file)).toEqual(["src/app/env-schema.ts"]);
  });

  it("names a moved `envSchema.config` in the regenerate command", async () => {
    const root = envRoot({ "wrangler.jsonc": SECRETS_WRANGLER });

    expect(fileAndCommand(await envSchemaRow({ root, envSchema: { config: "config/app.env.ts" } }).run())[1]).toEqual([
      ["src/app/env.schema.ts", "run `forge cf gen env --config config/app.env.ts`"],
    ]);
  });

  it("reads the policy module a moved `envSchema.config` names", async () => {
    const root = envRoot({
      "wrangler.jsonc": `{ "name": "app", "secrets": { "required": ["API_KEY"] } }`,
      "config/app.env.ts": `export const envConfig = { optional: new Set(["SITE_ORIGIN"]) };\n`,
    });
    const row = envSchemaRow({ root, envSchema: { config: "config/app.env.ts" } });
    await row.fix?.();

    expect(readFileSync(join(root, "src/app/env.schema.ts"), "utf-8")).toContain("SITE_ORIGIN: v.optional(v.string()),");
  });

  it("reads the worker config `workerConfig` names, and passes it as `--wrangler`", async () => {
    const root = envRoot({ "wrangler.workers.jsonc": SECRETS_WRANGLER });
    const row = envSchemaRow({ root, workerConfig: "wrangler.workers.jsonc" });
    const before = fileAndCommand(await row.run());
    await row.fix?.();

    expect(before).toEqual([false, [["src/app/env.schema.ts", "run `forge cf gen env --wrangler wrangler.workers.jsonc`"]]]);
    expect((await row.run()).ok).toBe(true);
  });

  it("declares no watches", () => {
    expect(envSchemaRow({}).watches).toBeUndefined();
  });

  const placements = [
    { name: "the generated-types check", options: {}, expected: ["validate-generated-types", "validate-secrets-config"] },
    { name: "the asset rows", options: { assetConfig: "src/assets/config.ts" }, expected: ["validate-service-worker", "validate-secrets-config"] },
    { name: "the options row", options: { wranglerTypes: false }, expected: ["validate-preset-options", "validate-secrets-config"] },
  ];
  for (const { name, options, expected } of placements) {
    it(`sits after ${name} and immediately before the secrets rows`, () => {
      const labels = labelsOf(workerRows(options));
      const at = labels.indexOf("validate-env-schema");

      expect([labels[at - 1], labels[at + 1]]).toEqual(expected);
    });
  }
});

describe("createCloudflareWorkerSteps() — fixers", () => {
  it("gives the env-schema row the only fixer that rewrites a generated file, so --fix never rewrites generated types", () => {
    const fixable = workerRows({ assetConfig: "src/assets/config.ts" }).filter((step) => step.fix !== undefined);

    expect(labelsOf(fixable)).toEqual(["validate-env-schema", "lint", "format"]);
  });
});

describe("createCloudflareWorkerSteps() — watches", () => {
  const watchesOf = (steps: readonly Step[]): Record<string, readonly string[] | undefined> =>
    Object.fromEntries(steps.map((step) => [step.label, step.watches]));

  it("declares the warden row's synced trees, and derives the path-bounded rows", () => {
    const watches = watchesOf(workerRows(EVERY_OPTION));

    expect(watches["warden"]).toEqual([".claude/**", "CLAUDE.md", "AGENTS.md"]);
    expect(watches["lint"]).toEqual(["src", "src/**", "tests", "tests/**", ".oxlintrc*", ".eslintignore", ".gitignore"]);
    expect(watches["format"]).toEqual(["src", "src/**", "tests", "tests/**", ".oxfmtrc*", ".prettierignore", ".gitignore"]);
    expect(watches["validate-jsx"]).toEqual(["src", "src/**"]);
    expect(watches["validate-markdown"]).toEqual(["src/**/*.md"]);
    expect(watches["validate-modern-css"]).toEqual(["src", "src/**"]);
    expect(watches["validate-class-order"]).toEqual(["src", "src/**"]);
    expect(watches["validate-class-tokens"]).toEqual(["src", "src/**", "**/*.css"]);
    expect(watches["validate-css-coverage"]).toEqual(["src", "src/**", "**/*.css"]);
    expect(watches["validate-css-tokens"]).toEqual(["**/*.css"]);
    expect(watches["validate-exposure"]).toEqual(["wrangler.jsonc"]);
    expect(watches["validate-compatibility"]).toEqual(["wrangler.jsonc"]);
    expect(watches["validate-dev-boundary"]).toEqual(["src", "src/**", "wrangler.jsonc", "package.json"]);
  });

  it("leaves undeclared every row whose inputs no path list bounds", () => {
    const steps = workerRows(EVERY_OPTION);
    const undeclared = steps.filter((step) => step.watches === undefined).map((step) => step.label);

    expect(undeclared).toEqual([
      "validate-preset-options",
      "types:cf-runtime",
      "validate-generated-types",
      "types:assets",
      "validate-asset-manifest",
      "validate-service-worker",
      "validate-env-schema",
      "validate-secrets-config",
      "validate-stray-secret-files",
      "validate-secrets-boundary",
      "typecheck",
      "typecheck:node",
      "typecheck:config",
      "lint:types",
      "validate-ssr-boundary",
      "validate-client-boundary",
      "validate-import-boundary",
      "validate-vendor-boundary",
      "validate-contrast",
      "validate-consumer-css-sources",
      "validate-asset-root",
      "validate-deploy-unarmed",
      "validate-config-files",
      "db:schema:digests",
      "test",
      "db:lint",
      "db:schema",
      "db:types",
      "validate-dev-bundle",
      "test:browser",
      "test:workerd",
    ]);
  });

  it("watches the declared-imports row's sources and `config/`, and drops `config/` under configFiles: false", () => {
    expect(watchesOf(workerRows())["validate-declared-imports"]).toEqual([
      "src",
      "src/**",
      "tests",
      "tests/**",
      "config",
      "config/**",
      "package.json",
      "tsconfig*.json",
    ]);
    expect(watchesOf(workerRows({ configFiles: false }))["validate-declared-imports"]).toEqual([
      "src",
      "src/**",
      "tests",
      "tests/**",
      "package.json",
      "tsconfig*.json",
    ]);
  });

  it("watches `playwright.config.ts` in the declared-imports row under browser: true", () => {
    expect(watchesOf(workerRows({ browser: true }))["validate-declared-imports"]).toEqual([
      "src",
      "src/**",
      "tests",
      "tests/**",
      "config",
      "config/**",
      "playwright.config.ts",
      "playwright.config.ts/**",
      "package.json",
      "tsconfig*.json",
    ]);
  });

  it("watches `playwright.config.ts` in the declared-imports row under integration, once beside browser: true", () => {
    const underBrowser = watchesOf(workerRows({ browser: true }))["validate-declared-imports"];

    expect(watchesOf(workerRows({ integration: true }))["validate-declared-imports"]).toEqual(underBrowser);
    expect(watchesOf(workerRows({ browser: true, integration: true }))["validate-declared-imports"]).toEqual(underBrowser);
  });

  it("leaves the vendor row undeclared for a vendor tree directly under the root too, since it reads the tsconfig extends chain", () => {
    expect(workerRows({ vendorDir: "vendor" }).find((step) => step.label === "validate-vendor-boundary")?.watches).toBeUndefined();
  });

  it("gives the features import-boundary row the watches the plain row derives for the same config", () => {
    const featured = workerRows({ importBoundary: { guarded: ["src/showcase"], features: true } });
    const plain = createImportBoundaryStep({ root: "/nowhere", guarded: ["src/showcase"] });

    expect(featured.find((step) => step.label === "validate-import-boundary")?.watches).toEqual(plain.watches);
    expect(watchesOf(workerRows({ importBoundary: { guarded: ["src/showcase"] } }))["validate-import-boundary"]).toEqual(plain.watches);
  });
});

const PKG = { name: "@scope/pkg", version: "1.2.3", exports: { ".": "./src/mod.ts" }, files: ["src"] };

describe("createLibrarySteps() — shape", () => {
  it("emits the library order, generation-free and typecheck-first", () => {
    expect(labelsOf(libraryRows({ root: "/nowhere", pkg: PKG }))).toEqual([
      "typecheck",
      "lint",
      "format",
      "validate-exports",
      "validate-jsx",
      "validate-class-order",
      "validate-config-files",
      "test",
    ]);
  });

  it("holds back only the test row, so every check it emits is a static-run assurance", () => {
    const tiers = createLibrarySteps({ root: "/nowhere", pkg: PKG });

    expect(entriesOf(tiers.static)).toEqual([
      "typecheck",
      "lint",
      "format",
      "validate-exports",
      "validate-jsx",
      "validate-class-order",
      "validate-config-files",
    ]);
    expect(entriesOf(tiers.unit)).toEqual([{ tier: "static" }, "test"]);
  });

  it("declares no runtime or push tier, so both run as unit", () => {
    const table = resolved(createLibrarySteps({ root: "/nowhere", pkg: PKG }));

    expect([table.runtime?.from, table.push?.from]).toEqual(["unit", "unit"]);
  });

  it("opens each tier above static with the whole tier below it, in its order", () => {
    expect(rampOf(createLibrarySteps({ root: "/nowhere", pkg: PKG }))).toEqual([true, true, true]);
  });

  it("omits the checks carrying project-specific policy, which a table must name explicitly", () => {
    const labels = labelsOf(libraryRows({ root: "/nowhere", pkg: PKG }));

    expect(labels).not.toContain("validate-design");
    expect(labels).not.toContain("validate-contrast");
    expect(labels).not.toContain("validate-namespace-graph");
    expect(labels).not.toContain("validate-css-sources");
  });

  it("emits no node or build-time program typecheck, since a library compiles its own trees in one program", () => {
    const labels = labelsOf(libraryRows({ root: "/nowhere", pkg: PKG, sources: ["src/", "scripts/"], tests: ["tests/"] }));

    expect(labels.filter((label) => label.startsWith("typecheck"))).toEqual(["typecheck"]);
  });

  it("carries no machine prerequisite, so the whole preset is legal in a static run", () => {
    expect(libraryRows({ root: "/nowhere", pkg: PKG }).filter((step) => step.requires !== undefined)).toEqual([]);
  });
});

describe("createLibrarySteps() — watches", () => {
  it("derives the path-bounded rows and leaves typecheck, test and exports undeclared", () => {
    const steps = libraryRows({ root: "/nowhere", pkg: PKG });

    expect(steps.filter((step) => step.watches === undefined).map((step) => step.label)).toEqual(["typecheck", "validate-exports", "test"]);
    expect(steps.find((step) => step.label === "validate-class-order")?.watches).toEqual(["src", "src/**"]);
  });
});

describe("createLibrarySteps() — options", () => {
  it("emits validate-config-files by default and drops it under configFiles: false, for a library keeping no `config/`", () => {
    const has = (configFiles?: boolean) =>
      labelsOf(libraryRows({ root: "/nowhere", pkg: PKG, ...(configFiles === undefined ? {} : { configFiles }) })).includes(
        "validate-config-files",
      );

    expect([has(), has(false)]).toEqual([true, false]);
  });

  it("defaults lint to src/ and tests the whole project", () => {
    const steps = libraryRows({ root: "/nowhere", pkg: PKG });

    expect(steps.find((step) => step.label === "lint")?.cmd).toEqual([
      "bun",
      "lint",
      "--no-script",
      "-c",
      ".oxlintrc.json",
      "--max-warnings=0",
      "src/",
    ]);
    expect(steps.find((step) => step.label === "format")?.cmd).toEqual(["bun", "fmt", "--no-script", "--check", "src/"]);
    expect(steps.find((step) => step.label === "test")?.cmd).toEqual(["bun", "test", "--randomize"]);
  });

  it("threads sources and tests to the two steps that take them", () => {
    const steps = libraryRows({ root: "/nowhere", pkg: PKG, sources: ["src/", "scripts/"], tests: ["tests/"] });

    expect(steps.find((step) => step.label === "lint")?.cmd).toEqual([
      "bun",
      "lint",
      "--no-script",
      "-c",
      ".oxlintrc.json",
      "--max-warnings=0",
      "src/",
      "scripts/",
    ]);
    expect(steps.find((step) => step.label === "test")?.cmd).toEqual(["bun", "test", "--randomize", "tests/"]);
  });

  it("emits no documentation or changelog row — warden owns both, and `src` may not import it", () => {
    const labels = labelsOf(libraryRows({ root: "/nowhere", pkg: PKG }));

    expect(labels).not.toContain("validate-docs");
    expect(labels).not.toContain("validate-changelog");
  });
});

describe("createAppContrastConfig()", () => {
  const FORGE_CSS = "src/ui/assets/css";
  const ROOT = join(import.meta.dir, "../../..");

  it("cascades forge's three token files before the application's, and maps through forge's base", () => {
    const contrast = createAppContrastConfig({ root: ROOT, cssDir: "src/assets/css", tokenFiles: ["src/assets/css/custom.css"] });

    expect(contrast.cssDir).toBe("src/assets/css");
    expect(contrast.tokenFiles).toEqual([
      `${FORGE_CSS}/theme-neutral.css`,
      `${FORGE_CSS}/theme-colors.css`,
      `${FORGE_CSS}/theme-base.css`,
      "src/assets/css/custom.css",
    ]);
    expect(contrast.mappingFile).toBe(`${FORGE_CSS}/theme-base.css`);
    for (const file of [...contrast.tokenFiles.slice(0, 3), contrast.mappingFile]) expect(existsSync(join(ROOT, file))).toBe(true);
  });

  it("measures forge's pairs and floors, then the application's own pairs after them", () => {
    const own = { ...(CONTRAST_PAIRS[0] as (typeof CONTRAST_PAIRS)[number]), token: "--section" };
    const contrast = createAppContrastConfig({ root: ROOT, cssDir: "src/assets/css", tokenFiles: [], pairs: [own] });

    expect(contrast.pairs).toEqual([...CONTRAST_PAIRS, own]);
    expect(contrast.criteria).toBe(CRITERION);
  });

  it("addresses forge's files from the application root, wherever forge is installed", () => {
    const contrast = createAppContrastConfig({ root: join(ROOT, "src/app"), cssDir: "x", tokenFiles: [] });

    expect(contrast.mappingFile).toBe("../ui/assets/css/theme-base.css");
  });

  it("resolves Tailwind's palette only when asked, and carries `accepted` only when given", () => {
    const contrast = createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [] });

    expect(existsSync(contrast.palettePath?.() ?? "")).toBe(true);
    expect(contrast).not.toHaveProperty("accepted");
    expect(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [], accepted: [] }).accepted).toEqual([]);
  });

  it("keeps every default when no mapping, criteria or pair replacement is stated", () => {
    const { palettePath, ...contrast } = createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: ["y.css"], pairs: [] });

    expect(contrast).toEqual({
      cssDir: "x",
      tokenFiles: [`${FORGE_CSS}/theme-neutral.css`, `${FORGE_CSS}/theme-colors.css`, `${FORGE_CSS}/theme-base.css`, "y.css"],
      mappingFile: `${FORGE_CSS}/theme-base.css`,
      pairs: [...CONTRAST_PAIRS],
      criteria: CRITERION,
    });
    expect(palettePath).toBeFunction();
  });

  it("maps through the application's own file when `mappingFile` is given, leaving the token cascade alone", () => {
    const contrast = createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: ["y.css"], mappingFile: "src/assets/tailwind.css" });

    expect(contrast.mappingFile).toBe("src/assets/tailwind.css");
    expect(contrast.tokenFiles).toEqual(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: ["y.css"] }).tokenFiles);
  });

  it("measures against the application's floors alone when `criteria` is given", () => {
    const criteria = { "1.4.3": { floor: 7, name: "Contrast (Enhanced)" } };

    expect(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [], criteria }).criteria).toBe(criteria);
  });

  it("measures only the application's pairs under `replacePairs`, and forge's alone when it states none", () => {
    const own = { ...(CONTRAST_PAIRS[0] as (typeof CONTRAST_PAIRS)[number]), token: "--section" };

    expect(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [], pairs: [own], replacePairs: true }).pairs).toEqual([own]);
    expect(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [], replacePairs: true }).pairs).toEqual([]);
    expect(createAppContrastConfig({ root: ROOT, cssDir: "x", tokenFiles: [], pairs: [own], replacePairs: false }).pairs).toEqual([
      ...CONTRAST_PAIRS,
      own,
    ]);
  });

  it("expresses an application's own mapping layer, pairs and floors as the raw row it replaces", () => {
    const pairs = [
      { token: "--color-foreground", criterion: "text", foreground: { token: "--color-foreground" }, background: { token: "--color-background" } },
      { token: "--color-muted", criterion: "text", foreground: { token: "--color-muted-foreground" }, background: { token: "--color-muted" } },
      { token: "--color-ring", criterion: "ui", foreground: { token: "--color-ring", alpha: 0.5 }, background: { token: "--color-background" } },
    ];
    const criteria = { text: { floor: 4.5, name: "Body text" }, ui: { floor: 3, name: "Focus ring" } };
    const accepted = [
      {
        token: "--color-placeholder",
        step: "--slate-400",
        value: { light: "#94a3b8", dark: "#64748b" },
        measured: { light: { "--color-background": 2.6 }, dark: { "--color-background": 2.6 } },
        reason: "placeholder text is an inactive hint, which WCAG 1.4.3 exempts",
      },
    ];
    const raw: Omit<ContrastCheckOptions, "root"> = {
      cssDir: "src/assets",
      tokenFiles: [`${FORGE_CSS}/theme-neutral.css`, `${FORGE_CSS}/theme-colors.css`, `${FORGE_CSS}/theme-base.css`, "src/assets/tailwind.css"],
      mappingFile: "src/assets/tailwind.css",
      pairs,
      criteria,
      accepted,
    };

    const { palettePath, ...built } = createAppContrastConfig({
      root: ROOT,
      cssDir: "src/assets",
      tokenFiles: ["src/assets/tailwind.css"],
      mappingFile: "src/assets/tailwind.css",
      pairs,
      replacePairs: true,
      criteria,
      accepted,
    });

    expect(built).toEqual(raw);
    expect(palettePath).toBeFunction();
  });
});

describe("createCloudflareWorkerSteps() — the declared-imports row and the Playwright config", () => {
  const PLAYWRIGHT_CONFIG = 'import { defineConfig } from "@playwright/test";\n\nexport default defineConfig({});\n';
  const UNDECLARED = "`@playwright/test` is imported but `package.json` does not declare it, so it resolves only as another package's dependency";

  const app = (files: Record<string, string>): Record<string, string> => ({
    "package.json": JSON.stringify({ name: "app" }),
    "src/worker.ts": "export default {};\n",
    "tests/worker.test.ts": "export {};\n",
    "config/x.config.ts": "export const x = {};\n",
    ...files,
  });

  async function declaredImports(files: Record<string, string>, options: CloudflareWorkerStepOptions): Promise<CheckResult> {
    const root = gateFixtureRoot(app(files), "forge-presets-");
    try {
      return await runRow(workerRows({ root, ...options }), "validate-declared-imports");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("fails an undeclared `@playwright/test` at its import in `playwright.config.ts` under browser: true", async () => {
    const result = await declaredImports({ "playwright.config.ts": PLAYWRIGHT_CONFIG }, { browser: true });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([["playwright.config.ts", 1, UNDECLARED]]);
  });

  it("passes the config once `@playwright/test` is declared", async () => {
    const manifest = JSON.stringify({ name: "app", devDependencies: { "@playwright/test": "1.0.0" } });
    const result = await declaredImports({ "package.json": manifest, "playwright.config.ts": PLAYWRIGHT_CONFIG }, { browser: true });

    expect(result.findings).toEqual([]);
  });

  it("does not scan `playwright.config.ts` without browser: true", async () => {
    const result = await declaredImports({ "playwright.config.ts": PLAYWRIGHT_CONFIG }, {});

    expect(result.findings).toEqual([]);
  });

  it("refuses a missing `playwright.config.ts` under browser: true, as a source that names nothing", async () => {
    const result = await declaredImports({}, { browser: true });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`sources` entry `playwright.config.ts` names no file or directory under the root",
    ]);
  });
});

describe("createCloudflareWorkerSteps() — the secrets rows", () => {
  const SECRETS_LABELS = ["validate-secrets-config", "validate-stray-secret-files", "validate-secrets-boundary"];
  const DEFINE_SECRETS = join(import.meta.dir, "../../config/secrets.ts");
  const DECLARATION = `import { defineSecrets } from ${JSON.stringify(DEFINE_SECRETS)};
export const secrets = defineSecrets({ APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } });
`;

  function secretsRoot(files: Record<string, string>): string {
    const root = gateFixtureRoot(files, "forge-secrets-rows-");
    envRoots.push(root);
    return root;
  }

  it("emits none of them under secrets: false", () => {
    expect(labelsOf(workerRows({ secrets: false })).filter((label) => SECRETS_LABELS.includes(label))).toEqual([]);
  });

  it("holds the worker config it is pointed at to the declaration module it is pointed at", async () => {
    const root = secretsRoot({
      "config/secrets.ts": DECLARATION,
      "deploy/wrangler.jsonc": '{ "name": "app", "secrets": { "required": ["APP_KEY_A", "APP_KEY_B"] } }',
    });
    const result = await runRow(
      workerRows({ root, workerConfig: "deploy/wrangler.jsonc", secrets: { module: "config/secrets.ts" } }),
      "validate-secrets-config",
    );

    expect(result.findings.map((finding) => [finding.file, finding.rule])).toEqual([["deploy/wrangler.jsonc", "forge-secrets-selector-var"]]);
  });

  it("seeks stray files beside the worker config it is pointed at", async () => {
    const root = secretsRoot({ "deploy/wrangler.jsonc": '{ "name": "app" }', "deploy/.dev.vars": "K=v\n" });
    const result = await runRow(workerRows({ root, workerConfig: "deploy/wrangler.jsonc" }), "validate-stray-secret-files");

    expect(result.findings.map((finding) => [finding.file, finding.rule])).toEqual([["deploy/.dev.vars", "forge-secrets-no-stray-file"]]);
  });

  it("scans the app's own source for a fixtures import", async () => {
    const root = secretsRoot({
      "src/app/secrets.fixtures.ts": "export const fixtures = {};\n",
      "src/worker.ts": 'import { fixtures as f } from "./app/secrets.fixtures";\n',
    });
    const result = await runRow(workerRows({ root }), "validate-secrets-boundary");

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.rule])).toEqual([
      ["src/worker.ts", 1, "forge-secrets-dev-boundary"],
    ]);
  });
});

describe("createCloudflareWorkerSteps() — the app-barrels row", () => {
  const app = (files: Record<string, string>): Record<string, string> => ({
    "src/worker.ts": "export default {};\n",
    "tests/worker.test.ts": "export {};\n",
    "config/x.config.ts": "export const x = {};\n",
    ...files,
  });

  async function appBarrels(files: Record<string, string>, options: CloudflareWorkerStepOptions = {}): Promise<CheckResult> {
    const root = gateFixtureRoot(app(files), "forge-presets-");
    try {
      return await runRow(workerRows({ root, ...options }), "validate-app-barrels");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("walks the table's sources and `config/`, failing a barrel in each", async () => {
    const result = await appBarrels({ "src/views/mod.ts": "export {};\n", "tests/index.ts": "export {};\n", "config/mod.ts": "export {};\n" });

    expect(result.findings.map((finding) => finding.file)).toEqual(["config/mod.ts", "src/views/mod.ts", "tests/index.ts"]);
  });

  it("leaves `config/` unwalked under configFiles: false", async () => {
    const result = await appBarrels({ "config/mod.ts": "export {};\n" }, { configFiles: false });

    expect(result).toMatchObject({ ok: true, summary: "2 files under `src/`, `tests/` hold no `mod` or `index` module" });
  });
});

describe("createCloudflareWorkerSteps() — the naming rows", () => {
  const WORKER = {
    "src/worker.ts": "export default {};\n",
    "tests/worker.test.ts": "export {};\n",
    "config/x.config.ts": "export const x = {};\n",
  };

  async function flaggedBy(
    label: string,
    files: Record<string, string>,
    options: CloudflareWorkerStepOptions = {},
  ): Promise<(string | undefined)[]> {
    const root = gateFixtureRoot({ ...WORKER, ...files }, "forge-presets-");
    try {
      const result = await runRow(workerRows({ root, ...options }), label);
      return result.findings.flatMap((finding) => (finding.file === undefined ? [] : [finding.file]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const MISCASED = "export const STORE = createStore();\n";
  const MISNAMED = "const makeFakeStore = () => ({});\n";

  it("judges constant casing over the table's sources and `config/`", async () => {
    const files = { "src/a.ts": MISCASED, "tests/b.ts": MISCASED, "config/c.ts": MISCASED };

    expect(await flaggedBy("validate-constant-casing", files)).toEqual(["config/c.ts", "src/a.ts", "tests/b.ts"]);
    expect(await flaggedBy("validate-constant-casing", files, { configFiles: false })).toEqual(["src/a.ts", "tests/b.ts"]);
  });

  it("judges fake names in specs beside their source and under `tests/`", async () => {
    const files = { "src/a.test.ts": MISNAMED, "tests/b.browser.ts": MISNAMED };

    expect(await flaggedBy("validate-fake-names", files)).toEqual(["src/a.test.ts", "tests/b.browser.ts"]);
  });

  it("judges fake names in a test set the sources leave out", async () => {
    const testSets = [{ label: "test:unit", sources: ["specs/"] }];

    expect(await flaggedBy("validate-fake-names", { "specs/a.test.ts": MISNAMED }, { sources: ["src/"], testSets })).toEqual(["specs/a.test.ts"]);
  });
});

describe("createCloudflareWorkerSteps() — the dead-code rows", () => {
  const DEAD_CODE = ["validate-unused-exports", "validate-reachable-files"];
  const deadCodeRows = (options: CloudflareWorkerStepOptions): Step[] => workerRows(options).filter((step) => DEAD_CODE.includes(step.label));

  it("emits neither until its option is given", () => {
    expect(labelsOf(deadCodeRows({}))).toEqual([]);
    expect(labelsOf(deadCodeRows({ unusedExports: {} }))).toEqual(["validate-unused-exports"]);
    expect(labelsOf(deadCodeRows({ reachableFiles: {} }))).toEqual(["validate-reachable-files"]);
  });

  it("scans the table's sources and `config/` unless the option names its own", () => {
    const watched = (options: CloudflareWorkerStepOptions): (string | undefined)[] =>
      deadCodeRows(options).map((step) => step.watches?.slice(0, 6).join(" "));

    expect(watched({ unusedExports: {}, reachableFiles: {} })).toEqual([
      "src src/** tests tests/** config config/**",
      "src src/** tests tests/** config config/**",
    ]);
    expect(
      deadCodeRows({ unusedExports: { sources: ["lib"] }, reachableFiles: { sources: ["lib"] } }).map((step) => step.watches?.slice(0, 3)),
    ).toEqual([
      ["lib", "lib/**", ".oxlintrc.json"],
      ["lib", "lib/**", "package.json"],
    ]);
  });
});

describe("createCloudflareWorkerSteps() — the red-proof rows", () => {
  it("puts one after the tests in unit and one for the unpushed commits in push, and `redProof: false` drops both", () => {
    const tiers = appSteps({ redProof: false });
    expect([entriesOf(appSteps().unit), entriesOf(appSteps().push)]).toEqual([
      [{ tier: "static" }, "test", "red-proof"],
      [{ tier: "runtime" }, "validate-dev-bundle", "red-proof:unpushed"],
    ]);
    expect([entriesOf(tiers.unit), entriesOf(tiers.push)]).toEqual([
      [{ tier: "static" }, "test"],
      [{ tier: "runtime" }, "validate-dev-bundle"],
    ]);
  });

  it("fails a committed guard no test notices in the push row, on the preset's own sources and test sets", async () => {
    const root = worktreeFixture({ "package.json": '{ "name": "app", "type": "module" }\n', "src/guard.ts": "export const other = 1;\n" });
    try {
      gitIn(root, ["tag", "v1.0.0"]);
      mkdirSync(join(root, "spec"));
      writeFileSync(join(root, "src/guard.ts"), GUARD);
      writeFileSync(join(root, "spec/guard.test.ts"), guardTest(1, "ok").replace("./guard", "../src/guard"));
      gitIn(root, ["add", "-A"]);
      gitIn(root, ["commit", "-qm", "guard"]);
      const steps = workerRows({ root, sources: ["src/"], testSets: [{ label: "test:unit", sources: ["spec/"] }], redProof: { workers: 1 } });

      expect((await runRow(steps, "red-proof")).ok).toBe(true);
      expect(crossingsOf(await runRow(steps, "red-proof:unpushed"))).toContainEqual(["src/guard.ts", "no test fails with `n < 0` forced to false"]);
      const since = workerRows({ root, sources: ["src/"], tests: ["spec/"], redProof: { workers: 1, since: "HEAD" } });
      expect((await runRow(since, "red-proof:unpushed")).ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createCloudflareWorkerSteps() — the rows an omitted option leaves out", () => {
  const SSR = { clientDirs: ["src/ui/client"], sources: ["src/"], entryPoints: ["mount.ts"] };
  const EVERY: CloudflareWorkerStepOptions = { ...EVERY_OPTION, integration: true, unusedExports: {}, reachableFiles: {} };
  const DECLINED: CloudflareWorkerStepOptions = {
    assetConfig: false,
    workerConfig: false,
    warden: false,
    jsx: false,
    markdown: false,
    design: false,
    ssrBoundary: false,
    importBoundary: false,
    vendorDir: false,
    contrast: false,
    unusedExports: false,
    reachableFiles: false,
    db: false,
    queryBudget: false,
    browser: false,
    workerd: false,
    integration: false,
  };

  async function omitted(options?: CloudflareWorkerStepOptions): Promise<string[]> {
    const result = await runRow(workerRows(options), "validate-preset-options");
    expect([result.ok, result.findings.every(({ level }) => level === "warn")]).toEqual([true, true]);
    return result.findings.map(({ message }) => message);
  }

  const quoted = (messages: readonly string[]): string[][] =>
    messages.map((message) => [...message.matchAll(/`([^`]+)`/g)].map(([, name]) => name ?? ""));

  it("names every option an app left out, each with the rows a table that sets it gains", async () => {
    const named = quoted(await omitted());
    const every = labelsOf(workerRows(EVERY));
    const absent = every.filter((label) => !labelsOf(workerRows()).includes(label));

    expect(named.map(([option]) => option).sort()).toEqual(Object.keys(DECLINED).sort());
    expect([...new Set(named.flatMap(([, ...rows]) => rows))].sort()).toEqual([...absent].sort());
  });

  it("names under each option exactly the rows it adds to a table that sets every other", async () => {
    const every = labelsOf(workerRows(EVERY));
    for (const option of Object.keys(DECLINED)) {
      const without = { ...EVERY, [option]: undefined };
      const lost = every.filter((label) => !labelsOf(workerRows(without)).includes(label));
      expect((await omitted(without).then(quoted)).map(([name, ...rows]) => [name, rows.sort()])).toEqual([[option, lost.sort()]]);
    }
  });

  it("leaves out a row that needs two options where the other is declined", async () => {
    const named = async (option: string, options: CloudflareWorkerStepOptions) =>
      quoted(await omitted({ ...EVERY, ...options, [option]: undefined })).flat();
    expect(await named("assetConfig", { workerConfig: false })).not.toContain("validate-asset-root");
    expect(await named("workerConfig", { assetConfig: false })).toEqual(["workerConfig", "validate-exposure", "validate-compatibility"]);
  });

  it("says nothing of an option that is set, or declined with `false`, which emits no row either", async () => {
    expect([await omitted(EVERY), await omitted(DECLINED)]).toEqual([[], []]);
    expect(labelsOf(workerRows(DECLINED))).toEqual(labelsOf(workerRows()));
  });

  it("names the rows a nested option leaves out, until that is `false`", async () => {
    const bare = { ...EVERY, ssrBoundary: SSR, design: { stylesheet: DESIGN.stylesheet } };
    expect(quoted(await omitted(bare))).toEqual([
      ["design.cssDir", "validate-css-tokens"],
      ["ssrBoundary.serverDirs", "validate-client-boundary"],
    ]);
    const declined = { ...EVERY, ssrBoundary: { ...SSR, serverDirs: false as const }, design: { ...DESIGN, cssDir: false as const } };
    expect(await omitted(declined)).toEqual([]);
    expect(labelsOf(workerRows(declined))).toEqual(labelsOf(workerRows(bare)));
  });
});
