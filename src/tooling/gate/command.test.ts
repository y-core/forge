import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

import { version } from "bun";

import { parseArgs } from "../cli/parse";
import type { CliContext } from "../cli/types";
import { worktreeGitEnv, worktreeHash, worktreeHead } from "../cli/worktree";
import { cloneWorktree, gitIn, gitWorkTree, worktreeFixture } from "../cli/worktree.fixture";
import { stylePlain } from "../term/color";
import { createBrowserRequirement, COMPAT_SERVER, createStraySecretFilesStep, PRIMARY_SERVER } from "./builders";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { createGateBinCommand, createGateCommand, DEFAULT_STEPS_CONFIG } from "./command";
import { createCheckResult, createFailure } from "./finding";
import { PLAYWRIGHT_RESULTS } from "./playwright-results";
import { createCloudflareWorkerSteps } from "./presets";
import { installedForgeDigest, readReceipt, readStamps, recordRun, stepTableDigest } from "./receipt";
import { listRequirements } from "./steps";
import { createTierRef, resolveTiers } from "./tiers";
import type { CommandStep, GateReceipt, GateRunReport, ReceiptKey, Step, StepPass, StepResults, StepTiers, TestFailure } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

function worktreeRoot(...args: Parameters<typeof worktreeFixture>): string {
  const root = worktreeFixture(...args);
  roots.push(root);
  return root;
}

class Exited extends Error {
  code: number;

  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

const ABSENT = { tool: "tailwindcss", probe: () => false, hint: "run `bun add -d tailwindcss`" };
const PRESENT = { tool: "tailwindcss", probe: () => true, hint: "run `bun add -d tailwindcss`" };

const passing = (label: string, requires?: Step["requires"]): Step => ({
  label,
  run: () => createCheckResult([], ""),
  ...(requires === undefined ? {} : { requires }),
});

const failing = (label: string): Step => ({ label, run: () => createCheckResult([createFailure("no good")], "") });

function context(): { ctx: CliContext; logs: string[] } {
  const logs: string[] = [];
  return {
    logs,
    ctx: {
      io: {
        stdout: (msg: string) => logs.push(msg),
        stderr: (msg: string) => logs.push(msg),
        exit: (code: number): never => {
          throw new Exited(code);
        },
      },
      out: stylePlain,
      err: stylePlain,
      width: 80,
    },
  };
}

function isStepRows(table: readonly Step[] | StepTiers): table is readonly Step[] {
  return Array.isArray(table);
}

function ladder(statics: readonly Step[], runtime: readonly Step[] = []): StepTiers {
  return { static: statics, unit: [createTierRef("static")], runtime: [createTierRef("unit"), ...runtime], push: [createTierRef("runtime")] };
}

const forgeDigest = installedForgeDigest();

function keyOf(table: readonly Step[] | StepTiers, cwd: string): ReceiptKey {
  const resolved = resolveTiers(isStepRows(table) ? ladder(table) : table);
  if (!resolved.ok) throw new Error(resolved.error);
  return { tree: worktreeHash(cwd) ?? "", root: cwd, table: stepTableDigest(resolved.data), forge: forgeDigest, bun: version };
}

const receiptOf = (table: readonly Step[] | StepTiers, cwd: string): GateReceipt | undefined => readReceipt(cwd, keyOf(table, cwd));

const RECEIPT_PATH = ".git/forge-verify-receipt.json";

const recordText = (root: string): string | undefined =>
  existsSync(join(root, RECEIPT_PATH)) ? readFileSync(join(root, RECEIPT_PATH), "utf-8") : undefined;

const untimed = (line: string | undefined): string | undefined => line?.replace(/<?\d+\.\ds\)/, "t)");

async function run(
  table: readonly Step[] | StepTiers,
  flags: Record<string, unknown> = {},
  opts: { cwd?: string; gateInputs?: readonly string[]; receipt?: boolean } = {},
): Promise<{ logs: string[]; code: number | undefined }> {
  const { ctx, logs } = context();
  const command = createGateCommand({
    cwd: opts.cwd ?? fixtureRoot(),
    tiers: isStepRows(table) ? ladder(table) : table,
    ...(opts.gateInputs === undefined ? {} : { gateInputs: opts.gateInputs }),
    ...(opts.receipt === undefined ? {} : { receipt: opts.receipt }),
  });
  const original = console.log;
  const originalError = console.error;
  console.log = (msg: string) => logs.push(msg);
  console.error = (msg: string) => logs.push(msg);
  let code: number | undefined;
  try {
    await command.run?.([], { list: false, fix: false, only: [], ...flags } as never, ctx);
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = error.code;
  } finally {
    console.log = original;
    console.error = originalError;
  }
  return { logs, code };
}

function counting(): { calls: string[]; step: (label: string, watches?: readonly string[]) => Step } {
  const calls: string[] = [];
  return {
    calls,
    step: (label, watches) => ({
      label,
      run: () => {
        calls.push(label);
        return createCheckResult([], "");
      },
      ...(watches === undefined ? {} : { watches }),
    }),
  };
}

function worldOf() {
  const calls: string[] = [];
  const world = { red: "", stamp: "1", throws: false, present: true };
  const step = (label: string, options: Partial<Step> = {}): Step =>
    ({
      label,
      run: () => {
        calls.push(label);
        return createCheckResult(world.red === label ? [createFailure("no good")] : [], "");
      },
      ...options,
    }) as Step;
  const stamp = (): string => {
    if (world.throws) throw new Error("no manifest");
    return world.stamp;
  };
  const requires = { tool: "tailwindcss", probe: () => world.present, hint: "install it" };
  return { world, step, stamp, requires, take: (): string[] => calls.splice(0) };
}

describe("createGateCommand() — the tier reaches a check", () => {
  const given: [string, unknown[]][] = [];
  const recording = (label: string) => ({
    label,
    run: (...args: unknown[]) => {
      given.push([label, args]);
      return createCheckResult([], "");
    },
  });
  const table: readonly Step[] = [{ ...recording("tiered"), everyRun: true }, recording("plain")];

  it("hands an `everyRun` check the tier of the run, and any other check nothing", async () => {
    given.length = 0;
    for (const runTier of ["static", "unit", "runtime", "push"]) await run(table, { tier: runTier });

    expect(given).toEqual(
      ["static", "unit", "runtime", "push"].flatMap((runTier): [string, unknown[]][] => [
        ["tiered", [runTier]],
        ["plain", []],
      ]),
    );
  });

  it("resolves a bare run to runtime, so `verify` is the run a task closes on", async () => {
    given.length = 0;
    await run(table.slice(0, 1));

    expect(given).toEqual([["tiered", ["runtime"]]]);
  });
});

describe("createGateCommand() — the tool directory", () => {
  it("puts the project's node_modules/.bin first on PATH when no binDir is given", async () => {
    const root = fixtureRoot();
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    const saved = process.env.PATH;
    let first: string | undefined;
    try {
      await run([passing("lint")], { tier: "static" }, { cwd: root, receipt: false });
      first = process.env.PATH?.split(delimiter)[0];
    } finally {
      process.env.PATH = saved;
    }

    expect(first).toBe(`${root}/node_modules/.bin`);
  });
});

describe("createGateCommand() — resolving the tier", () => {
  const trivial: Step = { label: "alpha", run: () => createCheckResult([], "") };
  const flags = createGateCommand({ cwd: "/nowhere", tiers: { static: [trivial] } }).flags;

  it("refuses an unrecognized --tier such as `deploy`, naming the four it knows and running nothing", async () => {
    const called: string[] = [];
    const recording: Step = { label: "alpha", run: () => (called.push("alpha"), createCheckResult([], "")) };
    const { logs, code } = await run([recording], { tier: "deploy" });

    expect({ logs, code, called }).toEqual({ logs: ['Unknown --tier: "deploy". Known tiers: static, unit, runtime, push.'], code: 1, called: [] });
  });

  it("refuses `--tier release` as an unknown tier, aliasing it to no other", async () => {
    const { logs, code } = await run([trivial], { tier: "release" });

    expect({ logs, code }).toEqual({ logs: ['Unknown --tier: "release". Known tiers: static, unit, runtime, push.'], code: 1 });
  });

  it("refuses `--tier scheduled`, naming `push` as what it is now called and running nothing", async () => {
    const called: string[] = [];
    const recording: Step = { label: "alpha", run: () => (called.push("alpha"), createCheckResult([], "")) };
    const { logs, code } = await run([recording], { tier: "scheduled" });

    expect({ logs, code, called }).toEqual({
      logs: ['Unknown --tier: "scheduled". Known tiers: static, unit, runtime, push. `scheduled` is now `push` — rename it.'],
      code: 1,
      called: [],
    });
  });

  it("refuses a run tier neither the table nor any tier below it declares, naming the key to add", async () => {
    const { logs, code } = await run({ runtime: [trivial] }, { tier: "unit" });

    expect({ logs, code }).toEqual({
      logs: ["The step table declares neither the unit tier nor any tier below it — add a `unit` key under `tiers`."],
      code: 1,
    });
  });

  it("runs an undeclared tier as the nearest declared one below it, and says so in the verdict", async () => {
    const { logs, code } = await run({ static: [trivial], unit: [createTierRef("static")] }, { list: true });

    expect({ logs, code }).toEqual({ logs: ["verify (as unit) — 1 step\n  alpha"], code: undefined });
  });

  it("refuses a label the resolved table holds twice, in any tier, before any step runs", async () => {
    const called: string[] = [];
    const recording: Step = { label: "alpha", run: () => (called.push("alpha"), createCheckResult([], "")) };
    const { logs, code } = await run({ static: [recording], push: [createTierRef("static"), passing("alpha")] }, { tier: "static" });

    expect({ logs, code, called }).toEqual({
      logs: [
        "Duplicate step label in the push tier: alpha. A label is the `--only` token and the name reported on failure, so it must name exactly one step.",
      ],
      code: 1,
      called: [],
    });
  });

  it("refuses --mode, --full and --reuse as unknown flags, and takes --fresh", () => {
    expect(() => parseArgs(["--mode", "full"], flags)).toThrow("Unknown flag: --mode");
    expect(() => parseArgs(["--full"], flags)).toThrow("Unknown flag: --full");
    expect(() => parseArgs(["--reuse"], flags)).toThrow("Unknown flag: --reuse");
    expect(parseArgs(["--fresh"], flags).flags).toMatchObject({ fresh: true });
  });

  it("names a tier other than runtime in the banner, and a bare run as plain `verify`", async () => {
    expect((await run([trivial], { tier: "static", list: true })).logs).toEqual(["verify --tier static — 1 step\n  alpha"]);
    expect((await run([trivial], { list: true })).logs).toEqual(["verify — 1 step\n  alpha"]);
    expect((await run([trivial], { tier: "runtime", list: true })).logs).toEqual(["verify — 1 step\n  alpha"]);
    expect((await run([trivial], { tier: "push", list: true })).logs).toEqual(["verify --tier push — 1 step\n  alpha"]);
  });
});

describe("createGateCommand() — a check whose run throws", () => {
  it("fails that step with the thrown message and exits 1, rather than unwinding the run", async () => {
    const throwing: Step = {
      label: "validate-thing",
      run: () => {
        throw new Error("cannot read the table");
      },
    };
    const { logs, code } = await run([throwing, passing("after")], { tier: "static" }, { receipt: false });

    expect({
      logs: logs.map((line) => line.replace(/\(<?[\d.]+s\)|, <?[\d.]+s\)/g, (time) => (time.startsWith(",") ? ")" : "(t)"))),
      code,
    }).toEqual({
      logs: ["✗ validate-thing (t)", "    cannot read the table", "✗ verify --tier static — failed at `validate-thing` (step 1 of 2)"],
      code: 1,
    });
  });
});

describe("createGateCommand() — a step whose dependency is absent", () => {
  it("skips it below the runtime tier but refuses to call the run green, and exits non-zero", async () => {
    for (const runTier of ["static", "unit"]) {
      const { logs, code } = await run([passing("alpha"), passing("delta", ABSENT)], { tier: runTier });

      expect(logs).toContain("○ delta — skipped (tailwindcss not found; run `bun add -d tailwindcss`)");
      expect(logs.at(-1)?.startsWith(`○ verify --tier ${runTier} — 1 step passed, 1 step skipped`)).toBe(true);
      expect(code).toBe(1);
    }
  });

  it("fails it from the runtime tier up, which promise that a runtime ran", async () => {
    for (const runTier of ["runtime", "push"]) {
      const { logs, code } = await run([passing("alpha"), passing("delta", ABSENT)], { tier: runTier });

      expect(logs).toContain("✗ delta — tailwindcss not found; run `bun add -d tailwindcss`");
      expect(logs.at(-1)).toContain("failed at `delta` (step 2 of 2");
      expect(code).toBe(1);
    }
  });

  it("names the skip in the closing line", async () => {
    const { logs, code } = await run([passing("alpha"), passing("delta", ABSENT)], { tier: "unit" });

    expect(logs.at(-1)).toContain("not green: 1 step never ran");
    expect(code).toBe(1);
  });

  it("probes one tool once however many steps name it, since the probe shells out", async () => {
    let probes = 0;
    const counted = { tool: "tailwindcss", probe: () => ((probes += 1), false), hint: "run `bun add -d tailwindcss`" };
    await run([passing("alpha", counted), passing("beta", counted), passing("gamma", counted)], { tier: "unit" });

    expect(probes).toBe(1);
  });

  it("awaits a probe that answers asynchronously, reporting the step missing when it settles false", async () => {
    const remote = { tool: "Playwright server", probe: () => Promise.resolve(false), hint: "start the sidecar" };
    const { logs, code } = await run([passing("delta", remote)]);

    expect(logs).toContain("✗ delta — Playwright server not found; start the sidecar");
    expect(code).toBe(1);
  });

  it("gives every browser step under one Playwright server the hint its one probe earned", async () => {
    const probes = {
      env: { PW_TEST_CONNECT_WS_ENDPOINT: "ws://shared.test:3000/" },
      serverStatus: () => Promise.resolve({ state: "mismatch" as const, server: "1.64" }),
    };
    const { logs } = await run(
      [passing("journey", createBrowserRequirement(PRIMARY_SERVER, probes)), passing("layout", createBrowserRequirement(PRIMARY_SERVER, probes))],
      { tier: "unit" },
    );
    const skips = logs.filter((line) => line.startsWith("○ journey") || line.startsWith("○ layout"));

    expect(skips).toHaveLength(2);
    expect(skips.every((line) => line.includes("the server runs Playwright 1.64"))).toBe(true);
  });

  it("gives every cross-engine row under the compat server the hint its one probe earned", async () => {
    const probes = {
      env: { PLAYWRIGHT_COMPAT_WS_ENDPOINT: "ws://compat.test:3000/" },
      serverStatus: () => Promise.resolve({ state: "mismatch" as const, server: "1.64" }),
    };
    const { logs } = await run(
      [passing("firefox", createBrowserRequirement(COMPAT_SERVER, probes)), passing("webkit", createBrowserRequirement(COMPAT_SERVER, probes))],
      { tier: "unit" },
    );
    const skips = logs.filter((line) => line.startsWith("○ firefox") || line.startsWith("○ webkit"));

    expect(skips).toHaveLength(2);
    expect(skips.every((line) => line.includes("the server runs Playwright 1.64"))).toBe(true);
  });

  it("runs it when the probe finds the dependency, in a static run as much as a push one", async () => {
    const { logs, code } = await run([passing("delta", PRESENT)]);

    expect(logs.some((line) => line.startsWith("✓ delta"))).toBe(true);
    expect(logs.at(-1)?.startsWith("✓ verify — 1 step passed (")).toBe(true);
    expect(code).toBeUndefined();
  });

  it("fails the push gate rather than skipping, since `--tier push` is what a publish is checked by", async () => {
    const { logs, code } = await run([passing("alpha"), passing("delta", ABSENT)], { tier: "push" });

    expect(logs.at(-1)?.startsWith("✗ verify --tier push — failed at `delta` (step 2 of 2")).toBe(true);
    expect(code).toBe(1);
  });

  it("refuses a run that selects no step, rather than exiting 0 with nothing judged", async () => {
    const { logs, code } = await run([], { tier: "static" });

    expect({ logs, code }).toEqual({ logs: ["No steps selected for a static run — refusing to report a green gate that ran nothing."], code: 1 });
  });

  it("refuses a green when every selected step was skipped", async () => {
    const { logs, code } = await run([passing("alpha", ABSENT), passing("beta", ABSENT), passing("gamma", ABSENT)], { tier: "unit" });

    expect(logs.at(-1)).toMatch(
      /^✗ verify --tier unit — every step skipped \(0 of 3 ran, .+\) — refusing to report a green gate that ran nothing$/,
    );
    expect(code).toBe(1);
  });

  describe("a step requiring a list of tools", () => {
    const SERVER = { tool: "Playwright server", probe: () => false, hint: "start the sidecar" };
    const CARGO = { tool: "cargo", probe: () => true, hint: "install rustup" };

    it("reports the first absent tool's hint when an earlier one is present", async () => {
      const { logs } = await run([passing("delta", [CARGO, SERVER])], { tier: "unit" });

      expect(logs).toContain("○ delta — skipped (Playwright server not found; start the sidecar)");
    });

    it("reports the first tool's hint when every tool is absent", async () => {
      const { logs } = await run([passing("delta", [ABSENT, SERVER])], { tier: "unit" });

      expect(logs).toContain("○ delta — skipped (tailwindcss not found; run `bun add -d tailwindcss`)");
    });

    it("skips below the runtime tier and fails from it up", async () => {
      for (const runTier of ["static", "unit"]) {
        const { logs, code } = await run([passing("alpha"), passing("delta", [CARGO, SERVER])], { tier: runTier });

        expect(logs.at(-1)?.startsWith(`○ verify --tier ${runTier} — 1 step passed, 1 step skipped`)).toBe(true);
        expect(code).toBe(1);
      }
      for (const runTier of ["runtime", "push"]) {
        const { logs, code } = await run([passing("alpha"), passing("delta", [CARGO, SERVER])], { tier: runTier });

        expect(logs).toContain("✗ delta — Playwright server not found; start the sidecar");
        expect(logs.at(-1)).toContain("failed at `delta` (step 2 of 2");
        expect(code).toBe(1);
      }
    });

    it("runs it when every tool is present", async () => {
      const { logs, code } = await run([passing("delta", [CARGO, PRESENT])]);

      expect(logs.some((line) => line.startsWith("✓ delta"))).toBe(true);
      expect(code).toBeUndefined();
    });

    it("fails the preset's integration row on push, naming the app's absent dependency, once the server answers", async () => {
      const checkout = { tool: "auth-forge checkout", probe: () => false, hint: "clone auth-forge beside this repository" };
      const row = createCloudflareWorkerSteps({ root: fixtureRoot(), integration: { requires: checkout } }).push?.at(-1);
      const [, ...own] = row === undefined || "tier" in row ? [] : listRequirements(row);
      const { logs, code } = await run([passing("test:integration", [{ ...SERVER, probe: () => true }, ...own])], { tier: "push" });

      expect(logs).toContain("✗ test:integration — auth-forge checkout not found; clone auth-forge beside this repository");
      expect(code).toBe(1);
    });

    it("probes a tool once when one step requires it alone and another in a list", async () => {
      let probes = 0;
      const counted = { tool: "cargo", probe: () => ((probes += 1), true), hint: "install rustup" };
      await run([passing("alpha", counted), passing("beta", [counted, PRESENT])], { tier: "unit" });

      expect(probes).toBe(1);
    });
  });

  it("counts a skip in the failure line, and states the failing step's position rather than a run count", async () => {
    const { logs, code } = await run([passing("alpha"), passing("skipped", ABSENT), failing("beta"), passing("gamma")], { tier: "unit" });

    expect(logs.at(-1)?.startsWith("✗ verify --tier unit — failed at `beta` (step 3 of 4, 1 skipped")).toBe(true);
    expect(code).toBe(1);
  });
});

describe("createGateCommand() — --fix", () => {
  const fixable = (label: string, requires?: Step["requires"]): Step => ({
    label,
    tail: 5,
    cmd: ["bun", "--version"],
    fix: ["bun", "--version"],
    ...(requires === undefined ? {} : { requires }),
  });

  it("spawns no fixer for a step whose dependency is absent", async () => {
    const { logs, code } = await run([fixable("alpha"), fixable("delta", ABSENT)], { fix: true, tier: "unit" });

    expect(logs.some((line) => line.startsWith("✓ fix:alpha"))).toBe(true);
    expect(logs.some((line) => line.startsWith("✓ fix:delta") || line.startsWith("✗ fix:delta"))).toBe(false);
    expect(logs.at(-1)).toBe(
      "1 fixed, 1 step skipped — that step was not fixed; install what each skip line above names, then re-run `bun run verify --tier unit`.",
    );
    expect(code).toBe(1);
  });

  it("asks the fixer question before the dependency question, even at the push tier", async () => {
    const probed: string[] = [];
    const check: Step = {
      label: "validate-thing",
      run: () => createCheckResult([], ""),
      requires: {
        tool: "tailwindcss",
        probe: () => {
          probed.push("validate-thing");
          return false;
        },
        hint: "run `bun add -d tailwindcss`",
      },
    };
    const { logs, code } = await run([check], { fix: true, tier: "push" });

    expect(probed).toEqual([]);
    expect(logs.at(-1)).toBe("0 fixed, 1 without a fixer — re-run `bun run verify --tier push` to confirm.");
    expect(code).toBeUndefined();
  });

  it("runs the formatter's fixer last, though the table lists a fixer after it", async () => {
    const { logs } = await run([fixable("format"), fixable("lint:types")], { fix: true });

    expect(logs.filter((line) => line.includes("fix:")).map((line) => /fix:(\S+)/.exec(line)?.[1])).toEqual(["lint:types", "format"]);
  });

  it("runs every fixer the selection holds rather than stopping at the first", async () => {
    const { logs } = await run([fixable("beta"), fixable("alpha")], { fix: true });

    expect(logs.filter((line) => line.includes("fix:")).length).toBe(2);
  });

  it("calls a check's fixer in-process, and its `run` not at all", async () => {
    const called: string[] = [];
    const step: Step = {
      label: "validate-markdown",
      run: () => {
        called.push("run");
        return createCheckResult([], "");
      },
      fix: () => {
        called.push("fix");
      },
    };
    const { logs, code } = await run([step], { fix: true });

    expect(called).toEqual(["fix"]);
    expect(logs.some((line) => line.startsWith("✓ fix:validate-markdown"))).toBe(true);
    expect(logs.at(-1)).toBe("1 fixed — re-run `bun run verify` to confirm.");
    expect(code).toBeUndefined();
  });

  it("names a runnable command in the closing line when the tier is inherited", async () => {
    const { logs } = await run({ static: [passing("validate-thing")], unit: [createTierRef("static")] }, { fix: true });

    expect(logs.at(-1)).toBe("0 fixed, 1 without a fixer — re-run `bun run verify` to confirm.");
  });

  it("counts a check without a fixer unfixable", async () => {
    const { logs } = await run([passing("validate-thing")], { fix: true });

    expect(logs.some((line) => line.includes("fix:validate-thing"))).toBe(false);
    expect(logs.at(-1)).toBe("0 fixed, 1 without a fixer — re-run `bun run verify` to confirm.");
  });

  it("fails the run when a fixer throws, naming the step and printing what it said", async () => {
    const step: Step = {
      label: "validate-markdown",
      run: () => createCheckResult([], ""),
      fix: () => {
        throw new Error("EACCES: docs/a.md");
      },
    };
    const { logs, code } = await run([step], { fix: true });

    expect(logs.some((line) => line.startsWith("✗ fix:validate-markdown"))).toBe(true);
    expect(logs).toContain("    EACCES: docs/a.md");
    expect(code).toBe(1);
  });

  it("never invokes a fixer on a run that is not --fix, whichever steps were selected", async () => {
    const called: string[] = [];
    const step: Step = {
      label: "validate-markdown",
      run: () => createCheckResult([], ""),
      fix: () => {
        called.push("fix");
      },
    };
    await run([step], { only: ["validate-markdown"] });

    expect(called).toEqual([]);
  });
});

describe("createGateCommand() — --list", () => {
  const exploding: Step = {
    label: "validate-class-groups",
    run: () => {
      throw new Error("--list must run nothing at all");
    },
    requires: { tool: "tailwindcss", probe: () => false, hint: "run `bun add -d tailwindcss`" },
  };

  it("marks a step with a dependency conditional below the runtime tier, executing none of them", async () => {
    const { logs, code } = await run([passing("alpha"), exploding], { list: true, tier: "unit" });

    expect(logs).toEqual(["verify --tier unit — 2 steps\n  alpha\n  validate-class-groups (conditional — tailwindcss required)"]);
    expect(code).toBeUndefined();
  });

  it("lists the service-worker check for an app with an asset config, between the manifest check and the tests that read the worker", async () => {
    const root = fixtureRoot();
    const { logs } = await run(createCloudflareWorkerSteps({ root, assetConfig: "assets.config.ts" }), { list: true, tier: "unit" }, { cwd: root });
    const rows = (logs[0] ?? "").split("\n").map((line) => line.trim());
    const at = (label: string) => rows.indexOf(label);

    expect([at("validate-asset-manifest") + 1 === at("validate-service-worker"), at("validate-service-worker") < at("test")]).toEqual([true, true]);
  });

  it("states the dependency as required at the push tier, where its absence is a failure", async () => {
    const { logs } = await run([exploding], { list: true, tier: "push" });

    expect(logs).toEqual(["verify --tier push — 1 step\n  validate-class-groups (requires tailwindcss)"]);
  });
});

describe("createGateCommand() — a step that passed on these exact bytes is not run again", () => {
  const TEMPLATE = worktreeRoot({ ".gitignore": "ignored.log\n", "a.txt": "alpha\n", "b.txt": "beta\n", "docs/A.md": "a\n" });

  function worktreeClone(): string {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    return root;
  }

  async function passedOnce() {
    const root = worktreeClone();
    const fixture = worldOf();
    const steps = [fixture.step("alpha"), fixture.step("beta"), fixture.step("gamma")];
    await run(steps, {}, { cwd: root });
    fixture.take();
    return { ...fixture, root, steps, again: (flags: Record<string, unknown> = {}) => run(steps, flags, { cwd: root }) };
  }

  const ALL = ["alpha", "beta", "gamma"];

  it("runs at each tier only the steps no lower tier passed", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "a.txt"), "edited\n");
    const { step, take } = worldOf();
    const table: StepTiers = {
      static: [step("lint")],
      unit: [createTierRef("static"), step("test")],
      runtime: [createTierRef("unit"), step("db")],
      push: [createTierRef("runtime"), step("browser")],
    };
    const ran: string[][] = [];
    const verdicts: (string | undefined)[] = [];
    for (const tier of ["unit", "runtime", "push", "push", "static"]) {
      const { logs } = await run(table, { tier }, { cwd: root });
      ran.push(take());
      verdicts.push(untimed(logs.find((line) => line.startsWith("✓ verify"))));
    }
    const tree = worktreeHash(root) ?? "";

    expect(ran).toEqual([["lint", "test"], ["db"], ["browser"], [], []]);
    expect(verdicts).toEqual([
      `✓ verify --tier unit — 2 steps passed (t) — tree ${tree}`,
      `✓ verify — 1 step passed, 2 reused (t) — tree ${tree}`,
      `✓ verify --tier push — 1 step passed, 3 reused (t) — tree ${tree}`,
      `✓ verify --tier push — no step ran, 4 reused (t) — tree ${tree}`,
      `✓ verify --tier static — no step ran, 1 reused (t) — tree ${tree}`,
    ]);
  });

  it("prints the verdict alone when every step is reused, and an empty array under --json", async () => {
    const { root, take, again } = await passedOnce();
    const { logs, code } = await again();
    const json = await again({ json: true });

    expect({ ran: take(), code, logs: logs.map(untimed), json: json.logs }).toEqual({
      ran: [],
      code: undefined,
      logs: [`✓ verify — no step ran, 3 reused (t) — tree ${worktreeHash(root) ?? ""}`],
      json: ["[]"],
    });
  });

  it("records each pass under the key of the run, and the tier it ended green at", async () => {
    const { root, steps } = await passedOnce();

    expect(receiptOf(steps, root)).toEqual({ ...keyOf(steps, root), tier: "runtime", steps: { alpha: {}, beta: {}, gamma: {} } });
  });

  const edits: { name: string; edit: (root: string) => void; ran: string[] }[] = [
    { name: "runs every step once a tracked file is edited", edit: (root) => writeFileSync(join(root, "a.txt"), "edited\n"), ran: ALL },
    { name: "runs every step once an untracked file is added", edit: (root) => writeFileSync(join(root, "new.txt"), "new\n"), ran: ALL },
    { name: "runs every step once a tracked file is deleted", edit: (root) => rmSync(join(root, "b.txt")), ran: ALL },
    { name: "runs no step once an ignored file is added", edit: (root) => writeFileSync(join(root, "ignored.log"), "noise\n"), ran: [] },
  ];
  it.each(edits)("$name", async ({ edit, ran }) => {
    const { root, take, again } = await passedOnce();
    const unchanged = (await again(), take());
    edit(root);
    await again();

    expect([unchanged, take()]).toEqual([[], ran]);
  });

  const keys: { name: string; part: Partial<ReceiptKey>; ran: string[] }[] = [
    { name: "runs no step when the passes on record are for this very key", part: {}, ran: [] },
    { name: "runs every step when the passes on record are for another gate root", part: { root: "/elsewhere" }, ran: ALL },
    { name: "runs every step when the passes on record are for another step table", part: { table: "0".repeat(64) }, ran: ALL },
    { name: "runs every step when the passes on record are for another forge", part: { forge: "0".repeat(64) }, ran: ALL },
    { name: "runs every step when the passes on record are for another Bun", part: { bun: "0.0.1" }, ran: ALL },
  ];
  it.each(keys)("$name", async ({ part, ran }) => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const steps = ALL.map((label) => step(label));
    recordRun(root, { ...keyOf(steps, root), ...part }, { passed: { alpha: {}, beta: {}, gamma: {} }, tier: "push" });
    await run(steps, {}, { cwd: root });

    expect(take()).toEqual(ran);
  });

  it("runs a second app of the same repository, and an edited table, whole", async () => {
    const root = worktreeClone();
    const [first, second] = [join(root, "apps", "a"), join(root, "apps", "b")];
    for (const app of [first, second]) mkdirSync(app, { recursive: true });
    const { step, take } = worldOf();
    const steps = [step("alpha"), step("beta")];
    const ran: string[][] = [];
    for (const [table, cwd] of [
      [steps, first],
      [steps, second],
      [steps, first],
      [[...steps, step("gamma")], first],
    ] as const) {
      await run(table, {}, { cwd });
      ran.push(take());
    }

    expect(worktreeHash(second)).toBe(worktreeHash(first));
    expect(ran).toEqual([["alpha", "beta"], ["alpha", "beta"], [], ALL]);
  });

  it("runs a step that judges the change again under another base only while there is a change to judge", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const steps = [step("judging", { judgesChange: true }), step("beta")];
    const passUnderAnotherBase = (): boolean =>
      recordRun(root, keyOf(steps, root), { passed: { judging: { base: "0".repeat(40) }, beta: {} }, tier: "runtime" });
    const ran: string[][] = [];
    const gate = async (): Promise<void> => {
      await run(steps, {}, { cwd: root });
      ran.push(take());
    };

    passUnderAnotherBase();
    await gate();
    writeFileSync(join(root, "a.txt"), "edited\n");
    passUnderAnotherBase();
    await gate();
    await gate();

    expect(ran).toEqual([[], ["judging"], []]);
    expect(receiptOf(steps, root)?.steps).toEqual({ judging: { base: worktreeHead(root) ?? "" }, beta: {} });
  });

  it("runs only the step whose stamp changed or throws, on the same tree", async () => {
    const root = worktreeClone();
    const { step, stamp, world, take } = worldOf();
    const steps = [step("alpha"), step("stamped", { stamp }), step("fixed", { stamp: () => "1" })];
    const ran: string[][] = [];
    const gate = async (change: Partial<typeof world>): Promise<void> => {
      Object.assign(world, change);
      await run(steps, {}, { cwd: root });
      ran.push(take());
    };
    await gate({});
    await gate({});
    await gate({ stamp: "2" });
    await gate({});
    await gate({ throws: true });
    await gate({});
    await gate({ throws: false });

    expect(ran.slice(0, 6)).toEqual([["alpha", "stamped", "fixed"], [], ["stamped"], [], ["stamped"], ["stamped"]]);
    expect(ran[6]?.filter((label) => label !== "stamped")).toEqual([]);
  });

  function generatingRow(root: string, stamped: Step): { steps: Step[]; generate: (text: string) => void } {
    let made = "made";
    const writes: Step = {
      label: "writes",
      everyRun: true,
      run: () => {
        writeFileSync(join(root, "ignored.log"), made);
        return createCheckResult([], "");
      },
    };
    const stamp = (): string => (existsSync(join(root, "ignored.log")) ? readFileSync(join(root, "ignored.log"), "utf-8") : "absent");
    return { steps: [writes, { ...stamped, stamp } as Step], generate: (text) => void (made = text) };
  }

  it("records the stamp of the file an earlier step just wrote, so the next tier reuses the pass", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const { steps } = generatingRow(root, step("reads"));
    const ran: string[][] = [];
    for (const tier of ["static", "unit"]) {
      await run(steps, { tier }, { cwd: root });
      ran.push(take());
    }

    expect(ran).toEqual([["reads"], []]);
    expect(receiptOf(steps, root)?.steps).toEqual({ reads: { stamp: "made" } });
  });

  it("runs a step whose pass held at the start when an earlier step of the run changes its stamp", async () => {
    const root = worktreeClone();
    const { step, take, world } = worldOf();
    const { steps, generate } = generatingRow(root, step("reads"));
    await run(steps, {}, { cwd: root });
    take();
    generate("made otherwise");
    world.red = "reads";
    const { code } = await run(steps, {}, { cwd: root });

    expect([code, take(), receiptOf(steps, root)?.steps]).toEqual([1, ["reads"], {}]);
  });

  it("runs a step whose stamp named nothing when it passed and throws now", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    let throws = false;
    const stamp = (): undefined => {
      if (throws) throw new Error("no manifest");
      return undefined;
    };
    const steps = [step("stamped", { stamp })];
    const ran: string[][] = [];
    for (const now of [false, false, true]) {
      throws = now;
      await run(steps, {}, { cwd: root });
      ran.push(take());
    }

    expect(ran).toEqual([["stamped"], [], ["stamped"]]);
  });

  it.each([true, "restamped"] as const)(
    "runs a `releaseCarries: %p` step too when an earlier step of the run changes its stamp",
    async (releaseCarries) => {
      const root = worktreeClone();
      const { step, take } = worldOf();
      const { steps, generate } = generatingRow(root, step("reads", { releaseCarries }));
      await run(steps, {}, { cwd: root });
      generate("made otherwise");
      await run(steps, {}, { cwd: root });

      expect(take()).toEqual(["reads", "reads"]);
    },
  );

  it("takes a red command's earlier pass away", async () => {
    const root = worktreeClone();
    const command: CommandStep = { label: "suite", tail: 5, cmd: ["sh", "-c", "! test -e ignored.log"] };
    await run([command], {}, { cwd: root });
    const passed = receiptOf([command], root)?.steps;
    writeFileSync(join(root, "ignored.log"), "noise\n");
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = fixtureRoot();
    await run([command], { fresh: true }, { cwd: root }).finally(() => {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    });

    expect([passed, receiptOf([command], root)?.steps]).toEqual([{ suite: {} }, {}]);
  });

  it("records no pass under a stamp that threw, so one that later names nothing does not answer for it", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    let throws = true;
    const stamp = (): undefined => {
      if (throws) throw new Error("no manifest");
      return undefined;
    };
    const steps = [step("stamped", { stamp })];
    await run(steps, {}, { cwd: root });
    const recorded = receiptOf(steps, root)?.steps;
    throws = false;
    await run(steps, {}, { cwd: root });

    expect([recorded, take()]).toEqual([{}, ["stamped", "stamped"]]);
  });

  it("names the HEAD a step judged against, though a commit moved it after the run began", async () => {
    const root = worktreeClone();
    const { step } = worldOf();
    writeFileSync(join(root, "a.txt"), "edited\n");
    const before = worktreeHead(root);
    const commits: Step = {
      label: "commits",
      run: () => {
        gitIn(root, ["commit", "-q", "-am", "next"]);
        return createCheckResult([], "");
      },
    };
    const steps = [commits, step("judging", { judgesChange: true })];
    await run(steps, {}, { cwd: root });

    expect(worktreeHead(root)).not.toBe(before);
    expect(receiptOf(steps, root)?.steps.judging).toEqual({ base: worktreeHead(root) ?? "" });
  });

  it("runs a step labeled as a member every object has, on a tree with no pass on record", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    await run([step("constructor")], {}, { cwd: root });

    expect(take()).toEqual(["constructor"]);
  });

  it("runs an `everyRun` step every time and records no pass for it", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const command: CommandStep = { label: "writes", tail: 5, cmd: ["sh", "-c", "echo ran >> ignored.log"], everyRun: true };
    const steps = [step("tiered", { everyRun: true }), step("alpha"), command];
    const ran: string[][] = [];
    for (const tier of ["static", "static", "push"]) {
      await run(steps, { tier }, { cwd: root });
      ran.push(take());
    }

    expect(ran).toEqual([["tiered", "alpha"], ["tiered"], ["tiered"]]);
    expect(readFileSync(join(root, "ignored.log"), "utf-8")).toBe("ran\nran\nran\n");
    expect(receiptOf(steps, root)?.steps).toEqual({ alpha: {} });
  });

  it("runs a skipped step once its tool appears, and the steps that passed beside it not again", async () => {
    const root = worktreeClone();
    const { step, requires, world, take } = worldOf();
    const steps = [step("alpha"), step("needs", { requires }), step("gamma")];
    world.present = false;
    const skipped = await run(steps, { tier: "unit" }, { cwd: root });
    const recorded = receiptOf(steps, root);
    const first = take();
    world.present = true;
    const green = await run(steps, { tier: "unit" }, { cwd: root });

    expect([skipped.code, first, green.code, take()]).toEqual([1, ["alpha", "gamma"], undefined, ["needs"]]);
    expect(recorded).toEqual({ ...keyOf(steps, root), steps: { alpha: {}, gamma: {} } });
    expect(receiptOf(steps, root)?.tier).toBe("unit");
  });

  it("never records an untouched step, so `push` runs it, and `runtime` then reuses it", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const table = ladder([step("lint")], [step("db", { watches: ["docs/**"] })]);
    const narrowed = await run(table, {}, { cwd: root });
    const recorded = receiptOf(table, root)?.steps;
    const ran = [take()];
    for (const tier of ["push", "runtime"]) {
      await run(table, { tier }, { cwd: root });
      ran.push(take());
    }

    expect(narrowed.logs).toContain("○ db — untouched by 0 changes");
    expect([ran, recorded]).toEqual([[["lint"], ["db"], []], { lint: {} }]);
  });

  it("starts at the failing step after a red run", async () => {
    const root = worktreeClone();
    const { step, world, take } = worldOf();
    const steps = ALL.map((label) => step(label));
    world.red = "beta";
    const codes = [(await run(steps, {}, { cwd: root })).code];
    const ran = [take()];
    const recorded = receiptOf(steps, root);
    codes.push((await run(steps, {}, { cwd: root })).code);
    ran.push(take());
    world.red = "";
    codes.push((await run(steps, {}, { cwd: root })).code);
    ran.push(take());

    expect({ codes, ran }).toEqual({ codes: [1, 1, undefined], ran: [["alpha", "beta"], ["beta"], ["beta", "gamma"]] });
    expect(recorded).toEqual({ ...keyOf(steps, root), steps: { alpha: {} }, red: ["beta"] });
  });

  it("takes the failing step's earlier pass and the tier away, and no other pass", async () => {
    const { root, steps, world, take, again } = await passedOnce();
    world.red = "beta";
    const { code } = await again({ fresh: true });
    const recorded = receiptOf(steps, root);
    take();
    world.red = "";
    await again();

    expect([code, recorded, take()]).toEqual([1, { ...keyOf(steps, root), steps: { alpha: {}, gamma: {} }, red: ["beta"] }, ["beta"]]);
  });

  it("neither uses nor gives a pass in a green scoped run", async () => {
    for (const { flags, ran } of [
      { flags: { only: ["alpha"] }, ran: ["alpha"] },
      { flags: { affected: true }, ran: ALL },
    ]) {
      const { root, steps, take, again } = await passedOnce();
      writeFileSync(join(root, "a.txt"), "edited\n");
      await again();
      take();
      const record = recordText(root);
      await again(flags);
      const unrecorded = worktreeClone();
      writeFileSync(join(unrecorded, "a.txt"), "edited\n");
      const scoped = take();
      await run(steps, flags, { cwd: unrecorded });

      expect([scoped, typeof record, recordText(root), recordText(unrecorded)]).toEqual([ran, "string", record, undefined]);
    }
  });

  it("records nothing for a --fix run or a --list run", async () => {
    for (const flags of [{ fix: true }, { list: true }]) {
      const { root, again } = await passedOnce();
      const before = recordText(root);
      writeFileSync(join(root, "a.txt"), "edited\n");
      await again(flags);

      expect([typeof before, recordText(root)]).toEqual(["string", before]);
    }
  });

  it("runs every step under --fresh, untouched ones included, and records their passes", async () => {
    const root = worktreeClone();
    const { step, take } = worldOf();
    const table = ladder([step("lint")], [step("db", { watches: ["docs/**"] })]);
    const ran: string[][] = [];
    for (const flags of [{}, { fresh: true }, { fresh: true }, {}]) {
      await run(table, flags, { cwd: root });
      ran.push(take());
    }

    expect(ran).toEqual([["lint"], ["lint", "db"], ["lint", "db"], []]);
    expect(receiptOf(table, root)?.steps).toEqual({ lint: {}, db: {} });
  });

  it.each(["only", "affected", "list", "fix"])("refuses --fresh beside --%s, and runs nothing", async (flag) => {
    const { take, again } = await passedOnce();
    const { logs, code } = await again({ fresh: true, [flag]: flag === "only" ? ["alpha"] : true });

    expect([logs, code, take()]).toEqual([[`--fresh asks for a whole run, so it takes no --${flag}.`], 1, []]);
  });

  it("runs every selected step under --report, which captures each one's log", async () => {
    const { root, take, again } = await passedOnce();
    const report = fixtureRoot();
    const { logs } = await again({ report });
    const written = JSON.parse(readFileSync(join(report, "report.json"), "utf-8")) as GateRunReport;
    const ran = take();
    await again();

    expect([ran, written.steps.map((step) => step.status), take()]).toEqual([ALL, ["passed", "passed", "passed"], []]);
    expect(untimed(logs.at(-1))).toBe(`✓ verify — 3 steps passed (t) — tree ${worktreeHash(root) ?? ""}`);
  });

  it("neither uses, records nor withdraws a pass for a table that is not the gate's", async () => {
    const { root, steps, world, take } = await passedOnce();
    const standing = recordText(root);
    await run(steps, {}, { cwd: root, receipt: false });
    world.red = "beta";
    await run(steps, {}, { cwd: root, receipt: false });

    expect([take(), typeof standing, recordText(root)]).toEqual([[...ALL, "alpha", "beta"], "string", standing]);
  });

  it("runs every step each time outside a git work tree, where nothing can be recorded", async () => {
    const root = fixtureRoot();
    const { step, take } = worldOf();
    const codes = [];
    for (let index = 0; index < 2; index++) codes.push((await run([step("alpha")], {}, { cwd: root })).code);

    expect([codes, take(), existsSync(join(root, ".git"))]).toEqual([[undefined, undefined], ["alpha", "alpha"], false]);
  });

  function movingTree(root: string) {
    const fixture = worldOf();
    const moving = { on: true };
    const writes: Step = {
      label: "writes",
      run: () => {
        if (moving.on) writeFileSync(join(root, "generated.txt"), "made\n");
        return createCheckResult([], "");
      },
    };
    return { ...fixture, moving, steps: [writes, fixture.step("beta")] };
  }

  it("records no pass when a step changes the tree during the run, and says so", async () => {
    const root = worktreeClone();
    const { steps } = movingTree(root);
    const { logs, code } = await run(steps, {}, { cwd: root });

    expect([code, recordText(root)]).toEqual([undefined, undefined]);
    expect(logs.filter((line) => line.includes("the tree changed during the run"))).toHaveLength(1);
  });

  it("still takes the red step's earlier pass away when the tree changed during the run", async () => {
    const root = worktreeClone();
    const { steps, moving, world } = movingTree(root);
    moving.on = false;
    await run(steps, {}, { cwd: root });
    const key = keyOf(steps, root);
    moving.on = true;
    world.red = "beta";
    await run(steps, { fresh: true }, { cwd: root });

    expect(readReceipt(root, key)).toEqual({ ...key, steps: { writes: {} }, red: ["beta"] });
  });

  it("records no new pass beside a red step when the tree changed during the run", async () => {
    const root = worktreeClone();
    const { steps, world } = movingTree(root);
    const key = keyOf(steps, root);
    world.red = "beta";
    await run(steps, {}, { cwd: root });

    expect([readReceipt(root, key)?.steps ?? {}, receiptOf(steps, root)?.steps ?? {}]).toEqual([{}, {}]);
  });

  it("names the tree in a green verdict only when the run can vouch for it", async () => {
    const vouched = worktreeClone();
    const moved = worktreeClone();
    const { step } = worldOf();
    const steps = [step("alpha"), step("beta")];
    const verdictOf = async (...args: Parameters<typeof run>): Promise<string | undefined> =>
      untimed((await run(...args)).logs.find((line) => line.startsWith("✓ verify")));

    expect([
      await verdictOf(steps, {}, { cwd: vouched }),
      await verdictOf(steps, { only: ["alpha"] }, { cwd: vouched }),
      await verdictOf(steps, {}, { cwd: vouched, receipt: false }),
      await verdictOf(steps),
      await verdictOf(movingTree(moved).steps, {}, { cwd: moved }),
    ]).toEqual([
      `✓ verify — 2 steps passed (t) — tree ${worktreeHash(vouched) ?? ""}`,
      "✓ verify — 1 step passed (t) ⚠ scoped run (1 of 2 steps) — not the gate",
      "✓ verify — 2 steps passed (t)",
      "✓ verify — 2 steps passed (t)",
      "✓ verify — 2 steps passed (t)",
    ]);
  });
});

describe("createGateCommand() — the commit a pass at `push` clears", () => {
  const TEMPLATE = worktreeRoot({ ".gitignore": "ignored.log\n", "a.txt": "alpha\n", "app/b.txt": "beta\n" });
  const PUSH = { tier: "push" };
  const DIRTY = "○ this run judged uncommitted changes, so it cleared no commit for a push";

  function repo(): { root: string; head: string; cleared: () => string[] } {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    const dir = join(root, ".git/forge-verified");
    return { root, head: worktreeHead(root) ?? "", cleared: () => (existsSync(dir) ? readdirSync(dir) : []) };
  }

  function commitAll(root: string): void {
    const identity = ["-c", "user.name=gate", "-c", "user.email=gate@fixture.invalid", "-c", "commit.gpgsign=false"];
    const ran = spawnSync("git", [...identity, "commit", "-q", "-am", "next"], { cwd: root, env: worktreeGitEnv() });
    if (ran.status !== 0) throw new Error(String(ran.stderr));
  }

  it("records HEAD with its tree, the forge that judged it and when, and says it may be pushed", async () => {
    const { root, head, cleared } = repo();
    writeFileSync(join(root, "ignored.log"), "noise\n");
    const { logs, code } = await run([passing("alpha")], PUSH, { cwd: root });

    expect([code, cleared(), logs.at(-1)]).toEqual([undefined, [head], `✓ ${head} may be pushed`]);
    const record = JSON.parse(readFileSync(join(root, ".git/forge-verified", head), "utf-8"));
    expect(record).toEqual({ tree: worktreeHash(root), forge: forgeDigest, passedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  });

  it("records nothing over uncommitted changes, tracked or untracked, and says why", async () => {
    for (const file of ["a.txt", "new.txt"]) {
      const { root, cleared } = repo();
      writeFileSync(join(root, file), "edited\n");
      const { logs, code } = await run([passing("alpha")], PUSH, { cwd: root });

      expect([code, cleared(), logs.at(-1)]).toEqual([undefined, [], DIRTY]);
    }
  });

  it("records nothing, and says nothing of a push, below the push tier, scoped, over another table or under a subdirectory", async () => {
    const runs: [Record<string, unknown>, { receipt?: boolean; below?: string }][] = [
      [{ tier: "static" }, {}],
      [{ tier: "unit" }, {}],
      [{ tier: "runtime" }, {}],
      [{ ...PUSH, only: ["alpha"] }, {}],
      [{ ...PUSH, affected: true }, {}],
      [PUSH, { receipt: false }],
      [PUSH, { below: "app" }],
    ];
    for (const [flags, { receipt, below = "" }] of runs) {
      const { root, cleared } = repo();
      const { logs } = await run([passing("alpha")], flags, { cwd: join(root, below), ...(receipt === undefined ? {} : { receipt }) });

      expect([cleared(), logs.filter((line) => /pushed|a push|push it/.test(line))]).toEqual([[], []]);
    }
  });

  it("records nothing when the tree changed while the gate ran", async () => {
    const { root, cleared } = repo();
    const writing: Step = {
      label: "writes",
      run: () => {
        writeFileSync(join(root, "a.txt"), "moved\n");
        return createCheckResult([], "");
      },
    };
    await run([writing], PUSH, { cwd: root });

    expect(cleared()).toEqual([]);
  });

  it("records nothing when a step was red or never ran", async () => {
    for (const step of [failing("alpha"), passing("alpha", ABSENT)]) {
      const { root, cleared } = repo();
      const { code } = await run([step], PUSH, { cwd: root });

      expect([code, cleared()]).toEqual([1, []]);
    }
  });

  it("clears the commit without running a step once the tree the gate passed is committed", async () => {
    const { root, cleared } = repo();
    const { step, take } = worldOf();
    const steps = [step("alpha"), step("judging", { judgesChange: true })];
    writeFileSync(join(root, "a.txt"), "edited\n");
    await run(steps, PUSH, { cwd: root });
    const dirty = await run(steps, PUSH, { cwd: root });
    expect([take(), cleared(), dirty.logs.at(-1)]).toEqual([["alpha", "judging"], [], DIRTY]);

    commitAll(root);
    const head = worktreeHead(root) ?? "";
    await run(steps, {}, { cwd: root });
    expect(cleared()).toEqual([]);
    const { logs } = await run(steps, PUSH, { cwd: root });

    expect(logs.map(untimed)).toEqual([
      `✓ verify --tier push — no step ran, 2 reused (t) — tree ${worktreeHash(root) ?? ""}`,
      `✓ ${head} may be pushed`,
    ]);
    expect([take(), cleared()]).toEqual([[], [head]]);
  });

  it("clears the commit from the passes of lower tiers and its own", async () => {
    const { root, head, cleared } = repo();
    const { step, take } = worldOf();
    const table: StepTiers = {
      static: [step("lint")],
      unit: [createTierRef("static"), step("test")],
      runtime: [createTierRef("unit"), step("db", { watches: ["app/**"] })],
      push: [createTierRef("runtime"), step("browser")],
    };
    const seen: [string[], string[]][] = [];
    for (const tier of ["unit", "runtime", "push"]) {
      await run(table, { tier }, { cwd: root });
      seen.push([take(), cleared()]);
    }

    expect(seen).toEqual([
      [["lint", "test"], []],
      [[], []],
      [["db", "browser"], [head]],
    ]);
  });

  it("withdraws HEAD's record on a red unscoped run at any tier, keeping an earlier commit's", async () => {
    for (const tier of ["static", "push"]) {
      const { root, head, cleared } = repo();
      await run([passing("alpha")], PUSH, { cwd: root });
      writeFileSync(join(root, "a.txt"), "next\n");
      commitAll(root);
      await run([passing("alpha")], PUSH, { cwd: root });
      expect(cleared()).toHaveLength(2);

      await run([failing("alpha")], { tier }, { cwd: root });
      expect(cleared()).toEqual([head]);
    }
  });

  it("withdraws HEAD's record and the step's pass on a red scoped run", async () => {
    for (const flags of [{ only: ["beta"] }, { ...PUSH, only: ["beta"] }]) {
      const { root, head, cleared } = repo();
      const { step, world, take } = worldOf();
      const steps = [step("alpha"), step("beta")];
      await run(steps, PUSH, { cwd: root });
      expect(cleared()).toEqual([head]);
      world.red = "beta";
      await run(steps, flags, { cwd: root });
      const after = [cleared(), receiptOf(steps, root)];
      take();
      world.red = "";
      await run(steps, PUSH, { cwd: root });

      expect(after).toEqual([[], { ...keyOf(steps, root), steps: { alpha: {} }, red: ["beta"] }]);
      expect([take(), cleared()]).toEqual([["beta"], [head]]);
    }
  });

  it("keeps HEAD's record when a red run judged uncommitted changes or only skipped a step", async () => {
    const { root, head, cleared } = repo();
    await run([passing("alpha")], PUSH, { cwd: root });

    await run([passing("alpha"), passing("beta", ABSENT)], { tier: "static" }, { cwd: root });
    writeFileSync(join(root, "a.txt"), "edited\n");
    await run([failing("alpha")], PUSH, { cwd: root });
    await run([failing("alpha")], { ...PUSH, only: ["alpha"] }, { cwd: root });

    expect(cleared()).toEqual([head]);
  });

  it("keeps HEAD's record when the red run is over a table that is not the gate's", async () => {
    const { root, head, cleared } = repo();
    await run([passing("alpha")], PUSH, { cwd: root });
    await run([failing("alpha")], PUSH, { cwd: root, receipt: false });

    expect(cleared()).toEqual([head]);
  });

  it("says nothing of a push in a repository with no commit", async () => {
    const root = fixtureRoot({ "a.txt": "alpha\n" });
    gitWorkTree(root);
    const { logs, code } = await run([passing("alpha")], PUSH, { cwd: root });

    expect([code, logs.filter((line) => /pushed|a push|push it/.test(line))]).toEqual([undefined, []]);
  });

  it("withdraws nothing when a tool is absent at `push`, since no step was red", async () => {
    for (const flags of [
      { ...PUSH, fresh: true },
      { ...PUSH, only: ["beta"] },
    ]) {
      const { root, head, cleared } = repo();
      const { step, world, requires } = worldOf();
      const steps = [step("alpha"), step("beta", { requires })];
      await run(steps, PUSH, { cwd: root });
      world.present = false;
      const { code } = await run(steps, flags, { cwd: root });

      expect([code, cleared()]).toEqual([1, [head]]);
      expect(receiptOf(steps, root)).toEqual({ ...keyOf(steps, root), tier: "push", steps: { alpha: {}, beta: {} } });
    }
  });

  it("says so when the record can be neither written nor withdrawn", async () => {
    const { root, head } = repo();
    mkdirSync(join(root, ".git/forge-verified", head, "held"), { recursive: true });
    const green = await run([passing("alpha")], PUSH, { cwd: root });
    const red = await run([failing("alpha")], PUSH, { cwd: root });

    expect(green.logs.at(-1)).toBe(`✗ ${head} passed, but its record could not be written, so a push of it is refused`);
    expect(red.logs).toContain(`✗ ${head} failed, but its record could not be removed — do not push it`);
  });
});

describe("createGateCommand() — `push` over a release cut from a commit the push gate passed", () => {
  const SECTIONS = "config/changelog-sections.json";
  const manifest = (release: string, files = "src"): string => `{\n  "name": "app",\n  "version": "${release}",\n  "files": ["${files}"]\n}\n`;
  const TEMPLATE = worktreeRoot({
    "package.json": manifest("1.0.0"),
    "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- a thing\n",
    [SECTIONS]: "{}\n",
    "src/a.ts": "export const a = 1;\n",
  });
  const PUSH = { tier: "push" };
  const LABELS = ["types", "suite", "reader", "source", "stamped"];
  const READING = ["types", "reader"];

  function writeRelease(root: string): void {
    writeFileSync(join(root, "package.json"), manifest("1.0.1"));
    writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.1] — 2026-01-01\n\n- a thing\n");
    writeFileSync(join(root, SECTIONS), '{ "1.0.1": "0" }\n');
  }

  async function passedHead() {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    const { calls, step } = counting();
    const world = { suiteStamp: "1", stamp: "1", present: true, red: "", probes: 0 };
    const judged = (label: string): Step => ({
      label,
      run: () => {
        calls.push(label);
        return createCheckResult(world.red === label ? [createFailure("no good")] : [], "");
      },
    });
    const probe = (): boolean => {
      world.probes++;
      return world.present;
    };
    const steps: readonly Step[] = [
      judged("types"),
      { ...step("suite"), releaseCarries: "restamped", stamp: () => world.suiteStamp, requires: { tool: "browser", probe, hint: "start it" } },
      { ...judged("reader"), watches: ["CHANGELOG.md"] },
      { ...step("source"), watches: ["src/**"] },
      { ...judged("stamped"), watches: ["src/**"], stamp: () => world.stamp },
    ];
    const first = await run(steps, PUSH, { cwd: root });
    const passed = { code: first.code, calls: [...calls] };
    calls.length = 0;
    world.probes = 0;
    const verified = join(root, ".git/forge-verified");
    return {
      root,
      steps,
      calls,
      world,
      passed,
      tree: worktreeHash(root) ?? "",
      head: worktreeHead(root) ?? "",
      standing: receiptOf(steps, root),
      cleared: (): string[] => (existsSync(verified) ? readdirSync(verified) : []),
      gate: () => run(steps, PUSH, { cwd: root }),
    };
  }

  const carriedLines = (logs: readonly string[], tree: string): string[] =>
    logs.filter((line) => !line.startsWith("✓") && line.includes(tree)).map((line) => /\b\d+ steps?\b/.exec(line)?.[0] ?? line);

  it("runs only the steps that read what the release changed, and says once how many it carried and from which tree", async () => {
    const { root, passed, calls, tree, gate } = await passedHead();
    writeRelease(root);
    const { logs, code } = await gate();

    expect(passed).toEqual({ code: undefined, calls: LABELS });
    expect({ code, calls }).toEqual({ code: undefined, calls: READING });
    expect(carriedLines(logs, tree)).toEqual(["3 steps"]);
    expect(logs.filter((line) => /untouched|— suite|— source/.test(line))).toEqual([]);
    expect(untimed(logs.find((line) => line.startsWith("✓ verify")))).toBe(
      `✓ verify --tier push — 2 steps passed, 3 reused (t) — tree ${worktreeHash(root) ?? ""}`,
    );
  });

  it("records the release's passes beside HEAD's, each carried one naming the tree it ran on and its old stamp", async () => {
    const { root, steps, tree, standing, gate } = await passedHead();
    writeRelease(root);
    await gate();

    expect(receiptOf(steps, root)).toEqual({
      ...keyOf(steps, root),
      tier: "push",
      steps: {
        types: {},
        reader: {},
        suite: { stamp: "1", carriedFrom: tree },
        source: { carriedFrom: tree },
        stamped: { stamp: "1", carriedFrom: tree },
      },
    });
    expect(standing?.tier).toBe("push");
    expect(readReceipt(root, { ...keyOf(steps, root), tree })).toEqual(standing);
  });

  it("carries nothing, and says nothing of it, when every step reads the release", async () => {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    const steps = [counting().step("types")];
    await run(steps, PUSH, { cwd: root });
    const tree = worktreeHash(root) ?? "";
    writeRelease(root);
    const { logs } = await run(steps, PUSH, { cwd: root });

    expect([carriedLines(logs, tree), receiptOf(steps, root)?.steps]).toEqual([[], { types: {} }]);
  });

  it("clears the release commit in the next run, running nothing", async () => {
    const { root, calls, cleared, head, gate } = await passedHead();
    writeRelease(root);
    await gate();
    expect(cleared()).toEqual([head]);
    gitIn(root, ["commit", "-q", "-am", "chore: release 1.0.1"]);
    const released = worktreeHead(root) ?? "";
    calls.length = 0;
    const { logs } = await gate();

    expect(calls).toEqual([]);
    expect(logs.at(-1)).toBe(`✓ ${released} may be pushed`);
    expect(cleared().sort()).toEqual([head, released].sort());
  });

  it("keeps the first tree a step ran on through a second release", async () => {
    const { root, steps, tree, gate } = await passedHead();
    writeRelease(root);
    await gate();
    gitIn(root, ["commit", "-q", "-am", "chore: release 1.0.1"]);
    writeFileSync(join(root, "package.json"), manifest("1.0.2"));
    await gate();

    expect(receiptOf(steps, root)?.steps.source).toEqual({ carriedFrom: tree });
  });

  it("never probes what a carried step requires, so a browser gone since the push run fails nothing", async () => {
    const { root, calls, world, gate } = await passedHead();
    writeRelease(root);
    world.present = false;
    const { code } = await gate();

    expect({ code, calls, probes: world.probes }).toEqual({ code: undefined, calls: READING, probes: 0 });
  });

  it('reruns an unmarked step whose stamp is stale and not a `releaseCarries: "restamped"` one, whose old stamp stays on record', async () => {
    const { root, steps, tree, calls, world, gate } = await passedHead();
    writeRelease(root);
    world.stamp = "2";
    world.suiteStamp = "2";
    await gate();

    expect(calls).toEqual([...READING, "stamped"]);
    expect(receiptOf(steps, root)?.steps).toMatchObject({ suite: { stamp: "1", carriedFrom: tree }, stamped: { stamp: "2" } });
    expect(readStamps(root, root)).toEqual({ suite: "1", stamped: "2" });
  });

  it('is green over an unchanged commit when only a `releaseCarries: "restamped"` stamp is stale, running nothing and clearing the commit', async () => {
    const { root, steps, calls, world, tree, head, cleared, standing, gate } = await passedHead();
    world.suiteStamp = "2";
    rmSync(join(root, ".git/forge-verified"), { recursive: true });
    const { logs, code } = await gate();

    expect({ code, calls, cleared: cleared() }).toEqual({ code: undefined, calls: [], cleared: [head] });
    expect(receiptOf(steps, root)).toEqual({
      ...keyOf(steps, root),
      tier: "push",
      steps: { ...standing?.steps, suite: { stamp: "1", carriedFrom: tree } },
    });
    expect(logs.filter((line) => line.includes("skipped"))).toEqual([]);
  });

  it("runs only the unmarked step whose stamp is stale over an unchanged commit", async () => {
    const { calls, world, gate } = await passedHead();
    world.stamp = "2";
    await gate();

    expect(calls).toEqual(["stamped"]);
  });

  it("runs a carried step again when an earlier step of the release changes its stamp, and keeps no pass where its tool is gone", async () => {
    for (const present of [true, false]) {
      const root = cloneWorktree(TEMPLATE);
      roots.push(root);
      const { step, stamp, requires, world, take } = worldOf();
      const moves: Step = {
        label: "moves",
        run: () => {
          if (existsSync(join(root, "released"))) world.stamp = "2";
          return createCheckResult([], "");
        },
      };
      const steps = [moves, step("stamped", { stamp, requires, watches: ["src/**"] })];
      await run(steps, PUSH, { cwd: root });
      take();
      writeRelease(root);
      gitIn(root, ["config", "core.excludesFile", join(root, ".git/ignored")]);
      writeFileSync(join(root, ".git/ignored"), "released\n");
      writeFileSync(join(root, "released"), "");
      world.present = present;
      await run(steps, PUSH, { cwd: root });

      expect([take(), receiptOf(steps, root)?.steps]).toEqual(
        present ? [["stamped"], { moves: {}, stamped: { stamp: "2" } }] : [[], { moves: {} }],
      );
    }
  });

  it("carries what passed on a HEAD no `push` run was green on", async () => {
    const { root, steps, calls, gate } = await passedHead();
    rmSync(join(root, RECEIPT_PATH));
    await run(steps, { tier: "runtime" }, { cwd: root });
    calls.length = 0;
    writeRelease(root);
    await gate();

    expect(calls).toEqual(READING);
  });

  it("runs a step that was red on HEAD since it passed there, and carries the rest", async () => {
    const { root, steps, calls, world, gate } = await passedHead();
    world.red = "stamped";
    await run(steps, { ...PUSH, only: ["stamped"] }, { cwd: root });
    world.red = "";
    calls.length = 0;
    writeRelease(root);
    await gate();

    expect(calls).toEqual([...READING, "stamped"]);
  });

  it("keeps HEAD's passes and clearance when a carrying run is red, and starts at the red step once fixed", async () => {
    const { root, steps, calls, world, tree, standing, head, cleared, gate } = await passedHead();
    writeRelease(root);
    world.red = "reader";
    const red = await gate();
    const afterRed = {
      code: red.code,
      calls: [...calls],
      atHead: readReceipt(root, { ...keyOf(steps, root), tree }),
      released: Object.keys(receiptOf(steps, root)?.steps ?? {}).sort(),
      cleared: cleared(),
    };
    world.red = "";
    calls.length = 0;
    const green = await gate();

    expect(standing?.tier).toBe("push");
    expect(afterRed).toEqual({ code: 1, calls: READING, atHead: standing, released: ["source", "stamped", "suite", "types"], cleared: [head] });
    expect({ code: green.code, calls }).toEqual({ code: undefined, calls: ["reader"] });
  });

  it("withdraws the red step's pass and HEAD's clearance when a run over an unchanged commit is red", async () => {
    const { root, steps, calls, world, standing, cleared, gate } = await passedHead();
    world.stamp = "2";
    world.red = "stamped";
    const { code } = await gate();
    const { stamped: _stamped, ...kept } = standing?.steps ?? {};

    expect(Object.keys(kept)).toHaveLength(4);
    expect({ code, calls, receipt: receiptOf(steps, root), cleared: cleared() }).toEqual({
      code: 1,
      calls: ["stamped"],
      receipt: { ...keyOf(steps, root), steps: kept, red: ["stamped"] },
      cleared: [],
    });
  });

  const reds: { name: string; flags: Record<string, unknown> }[] = [
    { name: "`--fresh`", flags: { ...PUSH, fresh: true } },
    { name: "`--only`", flags: { ...PUSH, only: ["source"] } },
    { name: "a lower tier", flags: { tier: "runtime" } },
  ];
  it.each(reds)(
    "never carries HEAD's pass of a step red on the release's own bytes under $name, and carries it once it passes there",
    async ({ flags }) => {
      const { root, calls, world, step } = await passedSuite();
      const steps = [step];
      writeRelease(root);
      world.red = true;
      const red = await run(steps, flags, { cwd: root });
      const after = await run(steps, PUSH, { cwd: root });
      world.red = false;
      calls.length = 0;
      const green = await run(steps, PUSH, { cwd: root });

      expect([red.code, after.code, green.code, calls]).toEqual([1, 1, undefined, ["source"]]);
    },
  );

  async function passedSuite() {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    const calls: string[] = [];
    const world = { red: false, stamp: "1" };
    const step: Step = {
      label: "source",
      releaseCarries: true,
      stamp: () => world.stamp,
      run: () => {
        calls.push("source");
        return createCheckResult(world.red ? [createFailure("no good")] : [], "");
      },
    };
    await run([step], PUSH, { cwd: root });
    calls.length = 0;
    return { root, calls, world, step };
  }

  it("runs a `releaseCarries` step again when its stamp changes, over an unchanged commit and over a release", async () => {
    const { root, calls, world, step } = await passedSuite();
    world.stamp = "2";
    await run([step], PUSH, { cwd: root });
    writeRelease(root);
    world.stamp = "3";
    await run([step], PUSH, { cwd: root });

    expect(calls).toEqual(["source", "source"]);
  });

  type Passed = Awaited<ReturnType<typeof passedHead>>;
  const recordAtHead = ({ root, steps, tree }: Passed, part: Partial<ReceiptKey>): void => {
    rmSync(join(root, RECEIPT_PATH));
    const passed: Record<string, StepPass> = { types: {}, reader: {}, source: {}, suite: { stamp: "1" }, stamped: { stamp: "1" } };
    recordRun(root, { ...keyOf(steps, root), tree, ...part }, { passed, tier: "push" });
  };
  const whole: { name: string; change: (passed: Passed) => unknown; flags?: Record<string, unknown> }[] = [
    { name: "a source file changed too", change: ({ root }) => writeFileSync(join(root, "src/a.ts"), "export const a = 2;\n") },
    { name: "package.json changed beyond its version", change: ({ root }) => writeFileSync(join(root, "package.json"), manifest("1.0.1", "lib")) },
    { name: "the changelog changed and the version did not", change: ({ root }) => writeFileSync(join(root, "package.json"), manifest("1.0.0")) },
    { name: "another step table passed", change: (passed) => recordAtHead(passed, { table: "0".repeat(64) }) },
    { name: "another forge passed it", change: (passed) => recordAtHead(passed, { forge: "0".repeat(64) }) },
    { name: "another Bun passed it", change: (passed) => recordAtHead(passed, { bun: "0.0.1" }) },
    { name: "the run takes --fresh", change: () => {}, flags: { ...PUSH, fresh: true } },
    { name: "the run takes --report", change: () => {}, flags: { ...PUSH, report: fixtureRoot() } },
    { name: "the run is at `runtime`", change: () => {}, flags: { tier: "runtime" } },
    { name: "the run is at `unit`", change: () => {}, flags: { tier: "unit" } },
  ];
  it.each(whole)("runs the whole gate over a release when $name", async ({ change, flags = PUSH }) => {
    const passed = await passedHead();
    const { root, steps, calls, tree } = passed;
    writeRelease(root);
    await change(passed);
    calls.length = 0;
    const { logs } = await run(steps, flags, { cwd: root });

    expect(calls).toEqual(LABELS);
    expect(carriedLines(logs, tree)).toEqual([]);
    expect(Object.values(receiptOf(steps, root)?.steps ?? {}).map((pass) => pass.carriedFrom)).toEqual(LABELS.map(() => undefined));
  });
});

describe("createGateCommand() — --affected", () => {
  const FILES = { "package.json": "{}\n", "src/ui/a.tsx": "a\n", "docs/A.md": "a\n" };
  const TEMPLATE = worktreeRoot(FILES);

  function worktreeClone(): string {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    return root;
  }

  function table(): { calls: string[]; steps: Step[] } {
    const { calls, step } = counting();
    return { calls, steps: [step("ui", ["src/ui/**"]), step("docs", ["docs/**"]), step("always")] };
  }

  it("runs only the step whose watches match the edit, and an undeclared step too", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.tsx"), "edited\n");
    const { calls, steps } = table();
    const { code } = await run(steps, { affected: true }, { cwd: root });

    expect(calls).toEqual(["ui", "always"]);
    expect(code).toBeUndefined();
  });

  it("runs every step when a gate-wide input changes", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "package.json"), '{"name":"x"}\n');
    const { calls, steps } = table();
    await run(steps, { affected: true }, { cwd: root });

    expect(calls).toEqual(["ui", "docs", "always"]);
  });

  it("runs every step when a changed path matches a gateInputs glob", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "gen.ts"), "gen\n");
    const { calls, steps } = table();
    await run(steps, { affected: true }, { cwd: root, gateInputs: ["gen.ts"] });

    expect(calls).toEqual(["ui", "docs", "always"]);
  });

  it("calls no step on a clean tree, says so under the scoped banner, and exits normally", async () => {
    const root = worktreeClone();
    const { calls, steps } = table();
    const { logs, code } = await run(steps, { affected: true }, { cwd: root });

    expect(calls).toEqual([]);
    expect(code).toBeUndefined();
    expect(logs).toEqual(["○ verify --affected — no change against HEAD; nothing ran ⚠ scoped run (0 of 3 steps) — not the gate"]);
  });

  it("says how many changed paths touch no step, calls none, and exits normally", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "notes.txt"), "notes\n");
    const { calls, steps } = table();
    const declared = steps.filter((step) => step.watches !== undefined);
    const { logs, code } = await run(declared, { affected: true }, { cwd: root });

    expect(calls).toEqual([]);
    expect(code).toBeUndefined();
    expect(logs).toEqual(["○ verify --affected — 1 changed path touches no step; nothing ran ⚠ scoped run (0 of 2 steps) — not the gate"]);
  });

  it("runs only the affected steps' fixers under --fix", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "docs/A.md"), "edited\n");
    const fixed: string[] = [];
    const fixable = (label: string, watches: readonly string[]): Step => ({
      label,
      run: () => createCheckResult([], ""),
      fix: () => {
        fixed.push(label);
      },
      watches,
    });
    const { code } = await run([fixable("ui", ["src/ui/**"]), fixable("docs", ["docs/**"])], { affected: true, fix: true }, { cwd: root });

    expect(fixed).toEqual(["docs"]);
    expect(code).toBeUndefined();
  });

  it("names the flag in the summary and brands the run scoped even when every step ran", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "package.json"), '{"name":"x"}\n');
    const { steps } = table();
    const { logs } = await run(steps, { affected: true, tier: "push" }, { cwd: root });

    expect(logs.at(-1)).toStartWith("✓ verify --tier push --affected — 3 steps passed (");
    expect(logs.at(-1)).toEndWith("⚠ scoped run (3 of 3 steps) — not the gate");
  });

  it("intersects --only with the affected selection", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.tsx"), "edited\n");
    const { calls, steps } = table();
    await run(steps, { affected: true, only: ["ui", "docs"] }, { cwd: root });

    expect(calls).toEqual(["ui"]);
  });

  it("lists the affected selection under --list, running nothing", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "docs/A.md"), "edited\n");
    const { calls, steps } = table();
    const { logs } = await run(steps, { affected: true, list: true }, { cwd: root });

    expect(calls).toEqual([]);
    expect(logs).toEqual(["verify --affected — 2 steps\n  docs\n  always\n⚠ scoped run (2 of 3 steps) — not the gate"]);
  });

  it("writes no receipt for an --affected pass", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.tsx"), "edited\n");
    const { steps } = table();
    await run(steps, { affected: true }, { cwd: root });

    expect(recordText(root)).toBeUndefined();
  });

  it("refuses outside a git work tree, where there is no diff to call affected", async () => {
    const { calls, steps } = table();
    const { logs, code } = await run(steps, { affected: true });

    expect(calls).toEqual([]);
    expect(logs).toEqual(["--affected reads its changes from git, and this is not a git work tree."]);
    expect(code).toBe(1);
  });
});

describe("createGateCommand() — the runtime tier's reach", () => {
  const FILES = { "src/ui/a.ts": "a\n", "src/ui/theme.css": "t\n", "db/schema.sql": "s\n", "docs/A.md": "a\n" };
  const TEMPLATE = worktreeRoot(FILES);

  function worktreeClone(): string {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    return root;
  }

  const out = fixtureRoot();
  const recording = (label: string, watches: readonly string[]): CommandStep => ({
    label,
    tail: 5,
    cmd: ["sh", "-c", `printf '%s ' "$@" > "${out}/$(basename "$PWD")-${label}.args"`, "sh", "whole"],
    watches,
  });

  const table = (): StepTiers => ladder([passing("lint")], [recording("browser", ["src/**"]), recording("db", ["db/**"])]);

  const spawnedWith = (root: string, label: string): string | undefined => {
    const path = join(out, `${basename(root)}-${label}.args`);
    return existsSync(path) ? readFileSync(path, "utf-8").trim() : undefined;
  };

  it("runs a touched row whole, reports an untouched one, and is a gate green", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    const { logs, code } = await run(table(), {}, { cwd: root });

    expect(spawnedWith(root, "browser")).toBe("whole");
    expect(spawnedWith(root, "db")).toBeUndefined();
    expect(logs).toContain("○ db — untouched by 1 change");
    expect(untimed(logs.at(-1))).toBe(`✓ verify — 2 steps passed (t) — tree ${worktreeHash(root) ?? ""}`);
    expect(code).toBeUndefined();
  });

  it("runs every runtime row whole when a gate input changes", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "tools.ts"), "new\n");
    await run(table(), {}, { cwd: root, gateInputs: ["tools.ts"] });

    expect([spawnedWith(root, "browser"), spawnedWith(root, "db")]).toEqual(["whole", "whole"]);
  });

  it("runs no runtime row on a clean tree, and records only the rows that ran", async () => {
    const root = worktreeClone();
    const { logs } = await run(table(), {}, { cwd: root });

    expect(logs).toContain("○ browser — untouched by 0 changes");
    expect(logs).toContain("○ db — untouched by 0 changes");
    expect(receiptOf(table(), root)?.steps).toEqual({ lint: {} });
  });

  it("is a gate green on a clean tree whose runtime tier holds only untouched rows, and records no pass", async () => {
    const root = worktreeClone();
    const tiers: StepTiers = { static: [], unit: [], runtime: [recording("db", ["db/**"])], push: [createTierRef("runtime")] };
    const { logs, code } = await run(tiers, {}, { cwd: root });

    expect([untimed(logs.at(-1)), code, receiptOf(tiers, root)?.steps ?? {}]).toEqual([
      `✓ verify — every step untouched by the pending changes (0 of 1 ran, t) — tree ${worktreeHash(root) ?? ""}`,
      undefined,
      {},
    ]);
  });

  it("runs an untouched row that --only names, and leaves its pass to the unscoped run", async () => {
    const root = worktreeClone();
    await run(table(), {}, { cwd: root });
    const { logs, code } = await run(table(), { only: ["db"] }, { cwd: root });

    expect(spawnedWith(root, "db")).toBe("whole");
    expect(spawnedWith(root, "browser")).toBeUndefined();
    expect(logs.at(-1)).toStartWith("✓ verify — 1 step passed (");
    expect(code).toBeUndefined();
    expect(receiptOf(table(), root)?.steps).toEqual({ lint: {} });
  });

  it("records only the rows that ran when a change touches one of them", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    await run(table(), {}, { cwd: root });

    expect(receiptOf(table(), root)).toEqual({ ...keyOf(table(), root), tier: "runtime", steps: { lint: {}, browser: {} } });
  });

  it("never probes an untouched row, so a runtime it would need is not asked for", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    const probed: string[] = [];
    const absent = { tool: "workerd", probe: () => (probed.push("db"), false), hint: "run `bun install`" };
    const { code } = await run(ladder([passing("lint")], [{ ...recording("db", ["db/**"]), requires: absent }]), {}, { cwd: root });

    expect({ probed, code }).toEqual({ probed: [], code: undefined });
  });

  it("runs every row whole at the push tier, whatever is pending", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "docs/A.md"), "edited\n");
    await run(table(), { tier: "push" }, { cwd: root });

    expect([spawnedWith(root, "browser"), spawnedWith(root, "db")]).toEqual(["whole", "whole"]);
  });

  it("refuses a table whose nested glob matches no file in the work tree, before any row runs", async () => {
    const root = worktreeClone();
    const { logs, code } = await run(ladder([passing("lint")], [recording("db", ["database/**"])]), {}, { cwd: root });

    expect(logs).toEqual([
      'Step "db" declares `watches` glob "database/**", which matches no file in the work tree — a renamed path no longer reaches the step, so update the glob.',
    ]);
    expect(code).toBe(1);
  });

  it("lists which runtime rows the pending changes leave untouched", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    const { logs } = await run(table(), { list: true }, { cwd: root });

    expect(logs).toEqual(["verify — 3 steps\n  lint\n  browser\n  db (untouched)"]);
  });

  it("fails a row whose command cannot be spawned", async () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    const unspawnable: CommandStep = { ...recording("absent", ["src/**"]), cmd: ["forge-no-such-binary", "test"] };
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = mkdtempSync(join(tmpdir(), "forge-system-tmp-"));
    const { logs, code } = await run(ladder([], [unspawnable]), {}, { cwd: root }).finally(() => {
      rmSync(process.env.TMPDIR!, { recursive: true, force: true });
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    });

    expect(logs.find((line) => line.includes(" absent"))).toMatch(/^✗ absent \([^)]+\)$/);
    expect(code).toBe(1);
  });
});

describe("createGateCommand() — a runtime row whose `widen` traces paths its watches miss", () => {
  const FILES = { "src/ui/a.ts": "a\n", "src/ui/exposed.ts": "e\n", "docs/A.md": "a\n" };
  const TEMPLATE = worktreeRoot(FILES);
  const out = fixtureRoot();

  function editedClone(path = "src/ui/a.ts"): string {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    writeFileSync(join(root, path), "edited\n");
    return root;
  }

  const tracing = (widen?: Step["widen"]): CommandStep => ({
    label: "db",
    tail: 5,
    cmd: ["sh", "-c", `printf '%s ' "$@" > "${out}/$(basename "$PWD").args"`, "sh", "whole"],
    watches: ["docs/**"],
    ...(widen === undefined ? {} : { widen }),
  });

  const spawned = (root: string): string | undefined => {
    const args = join(out, `${basename(root)}.args`);
    return existsSync(args) ? readFileSync(args, "utf-8").trim() : undefined;
  };

  it("runs the row whole when a pending change is a path its `widen` traces from the gate's root", async () => {
    const root = editedClone("src/ui/exposed.ts");
    const seen: string[] = [];
    await run(ladder([], [tracing((cwd) => (seen.push(cwd), ["src/ui/exposed.ts"]))]), {}, { cwd: root });

    expect({ seen, args: spawned(root) }).toEqual({ seen: [root], args: "whole" });
  });

  it("leaves the row out under --affected though its `widen` traces the change, never asking `widen`", async () => {
    const root = editedClone("src/ui/exposed.ts");
    const seen: string[] = [];
    const { code } = await run(ladder([], [tracing((cwd) => (seen.push(cwd), ["src/ui/exposed.ts"]))]), { affected: true }, { cwd: root });

    expect({ seen, args: spawned(root), code }).toEqual({ seen: [], args: undefined, code: undefined });
  });

  it("runs the row whole when an async `widen` traces a pending change", async () => {
    const root = editedClone("src/ui/exposed.ts");
    await run(ladder([], [tracing(async () => ["src/ui/exposed.ts"])]), {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
  });

  it("leaves the row untouched when its `widen` traces none of the pending changes, and records only the rows that ran", async () => {
    const root = editedClone();
    const table = ladder([passing("lint")], [tracing(async () => ["src/ui/exposed.ts"])]);
    const { logs, code } = await run(table, {}, { cwd: root });

    expect(spawned(root)).toBeUndefined();
    expect(logs).toContain("○ db — untouched by 1 change");
    expect(receiptOf(table, root)?.steps).toEqual({ lint: {} });
    expect(code).toBeUndefined();
  });

  it("leaves the row untouched when its `widen` traces no path at all", async () => {
    const root = editedClone();
    const { logs } = await run(ladder([], [tracing(() => [])]), {}, { cwd: root });

    expect(spawned(root)).toBeUndefined();
    expect(logs).toContain("○ db — untouched by 1 change");
  });

  it("never asks `widen` on a clean tree, where no pending change could reach it", async () => {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    const seen: string[] = [];
    await run(ladder([], [tracing((cwd) => (seen.push(cwd), ["src/ui/exposed.ts"]))]), {}, { cwd: root });

    expect({ seen, args: spawned(root) }).toEqual({ seen: [], args: undefined });
  });

  it("runs the row whole when its `widen` throws", async () => {
    const root = editedClone();
    const widen = (): string[] => {
      throw new Error("no bundler");
    };
    await run(ladder([], [tracing(widen)]), {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
  });

  it("runs the row whole when its `widen` rejects", async () => {
    const root = editedClone();
    await run(ladder([], [tracing(() => Promise.reject(new Error("bundle failed")))]), {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
  });

  it("never asks `widen` about a row its watches already reach", async () => {
    const root = editedClone("docs/A.md");
    const seen: string[] = [];
    await run(ladder([], [tracing((cwd) => (seen.push(cwd), []))]), {}, { cwd: root });

    expect({ seen, args: spawned(root) }).toEqual({ seen: [], args: "whole" });
  });

  it("never asks `widen` at the push tier, where every row runs whole", async () => {
    const root = editedClone();
    const seen: string[] = [];
    await run(ladder([], [tracing((cwd) => (seen.push(cwd), []))]), { tier: "push" }, { cwd: root });

    expect({ seen, args: spawned(root) }).toEqual({ seen: [], args: "whole" });
  });

  it("lists the reach the trace settles on", async () => {
    const untouched = editedClone();
    const traced = editedClone("src/ui/exposed.ts");
    const listed = async (root: string, step: CommandStep): Promise<string[]> =>
      (await run(ladder([], [step]), { list: true }, { cwd: root })).logs;

    expect(
      await listed(
        untouched,
        tracing(async () => ["src/ui/exposed.ts"]),
      ),
    ).toEqual(["verify — 1 step\n  db (untouched)"]);
    expect(
      await listed(
        traced,
        tracing(() => ["src/ui/exposed.ts"]),
      ),
    ).toEqual(["verify — 1 step\n  db"]);
  });

  it("never asks `widen` about a row whose pass is reused, and asks again about one the trace left untouched", async () => {
    const root = editedClone();
    const seen: string[] = [];
    const table = ladder([passing("lint")], [tracing((cwd) => (seen.push(cwd), ["src/ui/exposed.ts"]))]);
    const asked: number[] = [];
    for (const tier of ["runtime", "runtime", "push", "runtime"]) {
      await run(table, { tier }, { cwd: root });
      asked.push(seen.splice(0).length);
    }

    expect(asked).toEqual([1, 1, 0, 0]);
  });
});

describe("createGateCommand() — a runtime row whose `stamp` names an input outside the tree", () => {
  const TEMPLATE = worktreeRoot({ "src/ui/a.ts": "a\n", "docs/A.md": "a\n" });
  const out = fixtureRoot();

  function cleanClone(): string {
    const root = cloneWorktree(TEMPLATE);
    roots.push(root);
    return root;
  }

  const stamped = (stamp?: Step["stamp"]): CommandStep => ({
    label: "db",
    tail: 5,
    cmd: ["sh", "-c", `printf '%s ' "$@" > "${out}/$(basename "$PWD").args"`, "sh", "whole"],
    watches: ["docs/**"],
    ...(stamp === undefined ? {} : { stamp }),
  });

  const table = (stamp?: Step["stamp"]): StepTiers => ladder([passing("lint")], [stamped(stamp)]);

  const spawned = (root: string): string | undefined => {
    const args = join(out, `${basename(root)}.args`);
    if (!existsSync(args)) return undefined;
    const text = readFileSync(args, "utf-8").trim();
    rmSync(args);
    return text;
  };

  it("runs the row whole when no receipt records a stamp, and records the stamp under the row's label", async () => {
    const root = cleanClone();
    const steps = table(() => "1.0.0");
    const { code } = await run(steps, {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
    expect(receiptOf(steps, root)?.steps).toEqual({ lint: {}, db: { stamp: "1.0.0" } });
    expect(readStamps(root, root)).toEqual({ db: "1.0.0" });
    expect(code).toBeUndefined();
  });

  it("leaves the row untouched on another tree when its stamp matches the last passing one, and keeps the stamp recorded", async () => {
    const root = cleanClone();
    const steps = table(() => "1.0.0");
    await run(steps, {}, { cwd: root });
    spawned(root);
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    const { logs } = await run(steps, {}, { cwd: root });

    expect(spawned(root)).toBeUndefined();
    expect(logs).toContain("○ db — untouched by 1 change");
    expect(readStamps(root, root)).toEqual({ db: "1.0.0" });
  });

  it("runs a second gate root's row whole, though the first root recorded the same label and stamp", async () => {
    const root = worktreeRoot({ "apps/a/docs/A.md": "a\n", "apps/b/docs/A.md": "a\n" });
    const first = join(root, "apps", "a");
    const second = join(root, "apps", "b");
    const steps = table(() => "1.0.0");
    const rows: (string | undefined)[] = [];
    for (const cwd of [first, first, second]) {
      await run(steps, {}, { cwd });
      rows.push(spawned(cwd));
    }

    expect(rows).toEqual(["whole", undefined, "whole"]);
  });

  it("runs the row whole when its stamp differs from the recorded one, and records the new stamp", async () => {
    const root = cleanClone();
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    spawned(root);
    await run(
      table(() => "1.0.1"),
      {},
      { cwd: root },
    );

    expect(spawned(root)).toBe("whole");
    expect(readStamps(root, root)).toEqual({ db: "1.0.1" });
  });

  it("selects the row under --affected when its stamp changed, though no change touches its watches", async () => {
    const root = cleanClone();
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    spawned(root);
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    await run(
      table(() => "1.0.1"),
      { affected: true },
      { cwd: root },
    );

    expect(spawned(root)).toBe("whole");
  });

  it("selects the row under --affected on a clean tree when its stamp changed", async () => {
    const root = cleanClone();
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    spawned(root);
    await run(
      table(() => "1.0.1"),
      { affected: true },
      { cwd: root },
    );

    expect(spawned(root)).toBe("whole");
  });

  it("leaves the row out under --affected when its stamp matches and no change touches its watches", async () => {
    const root = cleanClone();
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    spawned(root);
    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    await run(
      table(() => "1.0.0"),
      { affected: true },
      { cwd: root },
    );

    expect(spawned(root)).toBeUndefined();
  });

  it("runs the row whole when its pass records no stamp", async () => {
    const root = cleanClone();
    const steps = table(() => "1.0.0");
    recordRun(root, keyOf(steps, root), { passed: { lint: {}, db: {} }, tier: "runtime" });
    await run(steps, {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
  });

  it("runs the row whole when its stamp throws, and records no stamp", async () => {
    const root = cleanClone();
    const stamp = (): string => {
      throw new Error("no manifest");
    };
    await run(table(stamp), {}, { cwd: root });

    expect(spawned(root)).toBe("whole");
    expect(readStamps(root, root) ?? {}).toEqual({});
  });

  it("runs the row whole when its stamp rejects, and records no stamp", async () => {
    const root = cleanClone();
    await run(
      table(() => Promise.reject(new Error("no manifest"))),
      {},
      { cwd: root },
    );

    expect(spawned(root)).toBe("whole");
    expect(readStamps(root, root) ?? {}).toEqual({});
  });

  it("leaves the row to its watches when its stamp returns undefined, and records no stamp", async () => {
    const root = cleanClone();
    const steps = table(() => undefined);
    const { logs } = await run(steps, {}, { cwd: root });

    expect(spawned(root)).toBeUndefined();
    expect(logs).toContain("○ db — untouched by 0 changes");
    expect(receiptOf(steps, root)?.steps).toEqual({ lint: {} });
    expect(readStamps(root, root) ?? {}).toEqual({});
  });

  describe("after a static pass on an edited tree", () => {
    const digests = (): Step => ({ ...passing("digests"), stamp: () => "1.0.0" });
    const tiered = (stamp: string): StepTiers => ladder([digests()], [stamped(() => stamp)]);

    async function staticPassAfterRuntime(): Promise<string> {
      const root = cleanClone();
      await run(tiered("1.0.0"), {}, { cwd: root });
      spawned(root);
      writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
      await run(tiered("1.0.0"), { tier: "static" }, { cwd: root });
      return root;
    }

    it("leaves the runtime row untouched when its stamp is the same", async () => {
      const root = await staticPassAfterRuntime();
      const { logs } = await run(tiered("1.0.0"), {}, { cwd: root });

      expect(spawned(root)).toBeUndefined();
      expect(logs).toContain("○ db — untouched by 1 change");
    });

    it("runs the runtime row whole when its stamp has changed", async () => {
      const root = await staticPassAfterRuntime();
      await run(tiered("1.0.1"), {}, { cwd: root });

      expect(spawned(root)).toBe("whole");
      expect(readStamps(root, root)).toEqual({ digests: "1.0.0", db: "1.0.1" });
    });
  });

  describe("after a red unscoped run", () => {
    const digests = (): Step => ({ ...passing("digests"), stamp: () => "1.0.0" });
    const tiered = (stamp: string, statics: readonly Step[] = [digests()]): StepTiers => ladder(statics, [stamped(() => stamp)]);
    const red = (stamp: string): StepTiers => tiered(stamp, [digests(), failing("lint")]);

    async function redStaticAfterRuntime(): Promise<string> {
      const root = cleanClone();
      await run(tiered("1.0.0"), {}, { cwd: root });
      spawned(root);
      writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
      const { code } = await run(red("1.0.0"), { tier: "static" }, { cwd: root });
      expect(code).toBe(1);
      return root;
    }

    it("leaves the runtime row untouched once a green static run follows, when its stamp is the same", async () => {
      const root = await redStaticAfterRuntime();
      await run(tiered("1.0.0"), { tier: "static" }, { cwd: root });
      const { logs } = await run(tiered("1.0.0"), {}, { cwd: root });

      expect(spawned(root)).toBeUndefined();
      expect(logs).toContain("○ db — untouched by 1 change");
    });

    it("runs the runtime row whole once a green static run follows, when its stamp has changed", async () => {
      const root = await redStaticAfterRuntime();
      await run(tiered("1.0.1"), { tier: "static" }, { cwd: root });
      await run(tiered("1.0.1"), {}, { cwd: root });

      expect(spawned(root)).toBe("whole");
      expect(readStamps(root, root)).toEqual({ digests: "1.0.0", db: "1.0.1" });
    });

    it("leaves the runtime row untouched in the very next runtime run, with no green run between", async () => {
      const root = await redStaticAfterRuntime();
      const { logs } = await run(tiered("1.0.0"), {}, { cwd: root });

      expect(spawned(root)).toBeUndefined();
      expect(logs).toContain("○ db — untouched by 1 change");
    });

    it("lists the runtime row untouched, from the stamps the red run kept", async () => {
      const root = await redStaticAfterRuntime();
      const { logs } = await run(tiered("1.0.0"), { list: true }, { cwd: root });

      expect(logs.at(-1)).toContain("db (untouched)");
    });

    it("says so when a red run cannot take the pass away, naming the file to remove", async () => {
      const root = cleanClone();
      mkdirSync(join(root, RECEIPT_PATH, "held"), { recursive: true });
      const { logs } = await run(red("1.0.0"), {}, { cwd: root });

      const stuck = logs.filter((line) => line.includes(`\`${join(root, RECEIPT_PATH)}\``));
      expect([stuck.length, stuck[0]?.startsWith("✗ "), stuck[0]?.includes("--reuse")]).toEqual([1, true, false]);
    });

    it("runs a red stamped row whole on the next tree too, since its stamp no longer stands for a pass", async () => {
      const root = cleanClone();
      const { step, stamp, world, take } = worldOf();
      const steps = ladder([], [step("db", { stamp, watches: ["docs/**"] })]);
      const ran: string[][] = [];
      for (const [flags, redLabel] of [
        [{}, ""],
        [{ fresh: true }, "db"],
        [{}, ""],
      ] as const) {
        world.red = redLabel;
        await run(steps, flags, { cwd: root });
        ran.push(take());
        writeFileSync(join(root, "src/ui/a.ts"), `edited ${ran.length}\n`);
      }

      expect(ran).toEqual([["db"], ["db"], ["db"]]);
    });

    it("never records the stamp of a row a red run never reached, so the changed row stays whole until it passes", async () => {
      const root = cleanClone();
      await run(tiered("1.0.0"), {}, { cwd: root });
      spawned(root);
      await run(red("1.0.1"), {}, { cwd: root });

      await run(tiered("1.0.1"), {}, { cwd: root });
      expect(spawned(root)).toBe("whole");
      expect(readStamps(root, root)).toEqual({ digests: "1.0.0", db: "1.0.1" });
    });

    it("keeps the stamps through a run that skips a step", async () => {
      const root = cleanClone();
      await run(tiered("1.0.0"), {}, { cwd: root });
      spawned(root);
      writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
      await run(tiered("1.0.0", [digests(), passing("css", ABSENT)]), { tier: "static" }, { cwd: root });
      const { logs } = await run(tiered("1.0.0"), {}, { cwd: root });

      expect(spawned(root)).toBeUndefined();
      expect(logs).toContain("○ db — untouched by 1 change");
    });
  });

  it("keeps the last passing stamp through a run whose stamp throws, so the row is untouched once the stamp reads the same", async () => {
    const root = cleanClone();
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    spawned(root);
    const stamp = (): string => {
      throw new Error("no manifest");
    };
    await run(table(stamp), {}, { cwd: root });
    expect(spawned(root)).toBe("whole");
    expect(readStamps(root, root)).toEqual({ db: "1.0.0" });

    writeFileSync(join(root, "src/ui/a.ts"), "edited\n");
    await run(
      table(() => "1.0.0"),
      {},
      { cwd: root },
    );
    expect(spawned(root)).toBeUndefined();
  });

  it("never asks the stamp of a table that keeps no receipt", async () => {
    const root = cleanClone();
    const seen: string[] = [];
    const steps = table((cwd) => (seen.push(cwd), "1.0.0"));
    await run(steps, { only: ["db"] }, { cwd: root, receipt: false });
    expect(spawned(root)).toBe("whole");
    const { logs } = await run(steps, {}, { cwd: root, receipt: false });

    expect({ seen, args: spawned(root) }).toEqual({ seen: [], args: undefined });
    expect(logs).toContain("○ db — untouched by 0 changes");
  });

  it("lists a row whose stamp is stale as reached", async () => {
    const root = cleanClone();
    const { logs } = await run(ladder([], [stamped(() => "1.0.0")]), { list: true }, { cwd: root });

    expect(logs).toEqual(["verify — 1 step\n  db"]);
  });
});

describe("createGateCommand() — a reused pass over the gitignored files a secrets row reads", () => {
  it("runs the row again once a stray `.dev.vars` appears, which leaves the tree hash unchanged", async () => {
    const root = worktreeRoot({ ".gitignore": ".dev.vars\n.forge/\n", "wrangler.jsonc": '{ "name": "app" }\n' });
    const table = (): readonly Step[] => [createStraySecretFilesStep({ root })];
    const first = await run(table(), {}, { cwd: root });
    const again = await run(table(), {}, { cwd: root });
    const tree = worktreeHash(root) ?? "";
    writeFileSync(join(root, ".dev.vars"), "API_TOKEN=x\n");
    const stray = await run(table(), {}, { cwd: root });

    expect([first.code, again.logs.map(untimed), worktreeHash(root), stray.code]).toEqual([
      undefined,
      [`✓ verify — no step ran, 1 reused (t) — tree ${tree}`],
      tree,
      1,
    ]);
  });
});

describe("createGateCommand() — a spawned step's temp dir", () => {
  const saved = process.env.TMPDIR;
  let systemTmp = "";

  beforeEach(() => {
    systemTmp = mkdtempSync(join(tmpdir(), "forge-system-tmp-"));
    process.env.TMPDIR = systemTmp;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(systemTmp, { recursive: true, force: true });
  });

  const recording = (label: string, record: string): CommandStep => {
    const script = `mkdir "$TMPDIR/left-behind" && printf '%s' "$TMPDIR" > "${record}"`;
    return { label, tail: 5, cmd: ["sh", "-c", script], fix: ["sh", "-c", script] };
  };
  const seen = (record: string): { stepTmp: string } => ({ stepTmp: readFileSync(record, "utf-8") });

  it("gives the step its own TMPDIR and removes it, with what the step left there, when the step exits", async () => {
    const root = fixtureRoot();
    const record = join(root, "step-tmpdir");
    const { code } = await run([recording("leaves", record)], {}, { cwd: root });

    const { stepTmp } = seen(record);
    expect(code).toBeUndefined();
    expect(stepTmp).not.toBe(systemTmp);
    expect(existsSync(stepTmp)).toBe(false);
  });

  it("fails a step that opts into leavesNoTemp and leaves something behind, naming the entry", async () => {
    const root = fixtureRoot();
    const record = join(root, "strict");
    const { logs, code } = await run([{ ...recording("strict", record), leavesNoTemp: true }], {}, { cwd: root });

    expect(code).toBe(1);
    expect(logs.some((line) => line.includes("left in its TMPDIR: left-behind"))).toBe(true);
    expect(existsSync(seen(record).stepTmp)).toBe(false);
  });

  it("reports an undeclared leftover and never a declared cache, both left by the same step", async () => {
    const root = fixtureRoot();
    const script = 'mkdir "$TMPDIR/transform-cache-1000" "$TMPDIR/stray"';
    const step: CommandStep = { label: "cached", tail: 5, cmd: ["sh", "-c", script], leavesNoTemp: true, tempCaches: ["transform-cache-*"] };
    const { logs, code } = await run([step], {}, { cwd: root });

    expect(code).toBe(1);
    expect(logs.some((line) => line.includes("left in its TMPDIR: stray"))).toBe(true);
    expect(logs.some((line) => line.includes("transform-cache-1000"))).toBe(false);
  });

  it("passes a step that opts into leavesNoTemp and leaves nothing", async () => {
    const root = fixtureRoot();
    const { code } = await run(
      [{ label: "tidy", tail: 5, cmd: ["sh", "-c", 'mkdir "$TMPDIR/x" && rmdir "$TMPDIR/x"'], leavesNoTemp: true }],
      {},
      { cwd: root },
    );

    expect(code).toBeUndefined();
  });

  it("removes a fixer's TMPDIR the same way", async () => {
    const root = fixtureRoot();
    const record = join(root, "fix-tmpdir");
    await run([recording("leaves", record)], { fix: true }, { cwd: root });

    const { stepTmp } = seen(record);
    expect(stepTmp).not.toBe(systemTmp);
    expect(existsSync(stepTmp)).toBe(false);
  });

  it("gives each step a TMPDIR of its own", async () => {
    const root = fixtureRoot();
    const records = [join(root, "first"), join(root, "second")];
    await run([recording("first", records[0]!), recording("second", records[1]!)], {}, { cwd: root });

    const [first, second] = records.map(seen);
    expect(first?.stepTmp).not.toBe(second?.stepTmp);
  });

  it("keeps a failed step's full log on disk at the path it reports", async () => {
    const root = fixtureRoot();
    const { logs, code } = await run([{ label: "test:broken", tail: 5, cmd: ["sh", "-c", "echo the whole story; exit 3"] }], {}, { cwd: root });

    const reported = logs.find((line) => line.startsWith("    full log at "))?.slice("    full log at ".length) ?? "";
    expect(code).toBe(1);
    expect(reported.startsWith(join(systemTmp, "forge-gate-logs"))).toBe(true);
    expect(readFileSync(reported, "utf-8")).toBe("the whole story\n");
  });

  it("keeps the log owner-only and refuses to follow a symlink planted at its path", async () => {
    const root = fixtureRoot();
    const broken: Step = { label: "test:broken", tail: 5, cmd: ["sh", "-c", "echo secret output; exit 3"] };
    const first =
      (await run([broken], {}, { cwd: root })).logs.find((line) => line.startsWith("    full log at "))?.slice("    full log at ".length) ?? "";
    expect([
      statSync(first).mode & 0o777,
      statSync(dirname(first)).mode & 0o777,
      statSync(join(systemTmp, "forge-gate-logs")).mode & 0o777,
    ]).toEqual([0o600, 0o700, 0o700]);

    const target = join(root, "planted.txt");
    writeFileSync(target, "untouched\n");
    rmSync(first);
    symlinkSync(target, first);
    const { logs } = await run([broken], {}, { cwd: root });

    expect([readFileSync(target, "utf-8"), logs.some((line) => line.startsWith("    full log at "))]).toEqual(["untouched\n", false]);
  });

  it.each([
    { at: "the shared log folder", linkOf: (folder: string) => dirname(folder) },
    { at: "the repository's folder inside it", linkOf: (folder: string) => folder },
  ])("keeps no log where a symlink is planted at $at", async ({ linkOf }) => {
    const root = fixtureRoot();
    const broken: Step = { label: "test:broken", tail: 5, cmd: ["sh", "-c", "echo secret output; exit 3"] };
    const logPath = (logs: string[]): string | undefined =>
      logs.find((line) => line.startsWith("    full log at "))?.slice("    full log at ".length);
    const first = logPath((await run([broken], {}, { cwd: root })).logs);
    if (first === undefined || !first.startsWith(join(systemTmp, "forge-gate-logs"))) throw new Error("the first run kept no log to replace");
    const folder = dirname(first);
    const target = join(root, "planted");
    mkdirSync(join(target, basename(folder)), { recursive: true });
    renameSync(linkOf(folder), join(systemTmp, "moved-aside"));
    symlinkSync(target, linkOf(folder));
    const { logs, code } = await run([broken], {}, { cwd: root });

    expect([code, logPath(logs), readdirSync(target, { recursive: true })]).toEqual([1, undefined, [basename(folder)]]);
  });

  it("overwrites one log per repository and step, however often the step fails", async () => {
    const [first, second] = [fixtureRoot(), fixtureRoot()];
    const broken: Step = { label: "test:broken", tail: 5, cmd: ["sh", "-c", "exit 3"] };
    await run([broken], {}, { cwd: first });
    await run([broken], {}, { cwd: first });
    await run([broken], {}, { cwd: second });

    const logs = readdirSync(join(systemTmp, "forge-gate-logs"), { recursive: true }).filter((entry) => entry.endsWith(".log"));
    expect(logs).toHaveLength(2);
    expect(new Set(logs.map((entry) => entry.split("/")[0])).size).toBe(2);
  });

  it("writes no log for a step that passes, so a green run adds nothing to the system temp directory", async () => {
    const root = fixtureRoot();
    await run([recording("passes", join(root, "passes"))], {}, { cwd: root });

    expect(readdirSync(systemTmp).filter((entry) => join(systemTmp, entry) !== root)).toEqual([]);
  });
});

describe("createGateCommand() — --report", () => {
  const saved = process.env.TMPDIR;
  let systemTmp = "";

  beforeEach(() => {
    systemTmp = mkdtempSync(join(tmpdir(), "forge-report-tmp-"));
    process.env.TMPDIR = systemTmp;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(systemTmp, { recursive: true, force: true });
  });

  const reportDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "forge-report-"));
    roots.push(dir);
    return dir;
  };
  const readReport = (dir: string): GateRunReport => JSON.parse(readFileSync(join(dir, "report.json"), "utf-8")) as GateRunReport;
  const shell = (label: string, script: string, extra: Partial<CommandStep> = {}): CommandStep => ({
    label,
    tail: 5,
    cmd: ["sh", "-c", script],
    ...extra,
  });

  const FAILURE: TestFailure = { engine: "chromium", spec: "a.browser.ts", title: "a › opens", error: "Expected 1" };
  const results = (args: readonly string[] = ["--results"]): StepResults => ({
    args,
    env: "RESULTS_FILE",
    read: (text) => (text === "none" ? undefined : text === "clean" ? [] : [FAILURE]),
  });
  const writing = (label: string, written: string | undefined, exit: number): CommandStep =>
    shell(label, `${written === undefined ? "" : `printf '%s' ${written} > "$RESULTS_FILE"; `}exit ${exit}`, { results: results([]) });

  it("records each step's status, its whole log and the run's verdict for a green run", async () => {
    const root = worktreeRoot();
    const dir = reportDir();
    const { code } = await run([shell("say", "echo hello"), passing("check")], { report: dir }, { cwd: root });

    const report = readReport(dir);
    expect(code).toBeUndefined();
    expect([report.tier, report.verdict, report.head]).toEqual(["runtime", "pass", worktreeHead(root)]);
    expect(report.steps.map((step) => [step.label, step.status, step.log])).toEqual([
      ["say", "passed", "say.log"],
      ["check", "passed", "check.log"],
    ]);
    expect(readFileSync(join(dir, "say.log"), "utf-8")).toBe("hello\n");
    expect(Number.isNaN(Date.parse(report.startedAt))).toBe(false);
  });

  it("writes the report on a red run, naming the failing step and every step after it as unreached", async () => {
    const dir = reportDir();
    const { code } = await run([shell("broken", "echo why; exit 2"), shell("later", "true"), failing("never")], { report: dir });

    const report = readReport(dir);
    expect(code).toBe(1);
    expect(report.verdict).toBe("fail");
    expect(report.steps.map((step) => [step.label, step.status])).toEqual([
      ["broken", "failed"],
      ["later", "unreached"],
      ["never", "unreached"],
    ]);
    expect(readFileSync(join(dir, "broken.log"), "utf-8")).toBe("why\n");
  });

  it("writes a failed check's findings into its log", async () => {
    const dir = reportDir();
    await run([failing("check")], { report: dir });

    expect(readFileSync(join(dir, "check.log"), "utf-8")).toContain("no good");
  });

  it("records the failing tests a step's results file names", async () => {
    const dir = reportDir();
    await run([writing("test:browser", "failed", 1)], { report: dir });

    expect(readReport(dir).steps).toMatchObject([{ label: "test:browser", status: "failed", failures: [FAILURE] }]);
  });

  it("records a red step whose results file holds no test result as setup, not as a test failure", async () => {
    const dir = reportDir();
    await run([writing("test:browser", "none", 1)], { report: dir });

    expect(readReport(dir).steps[0]?.status).toBe("setup");
    expect(readReport(dir).steps[0]?.failures).toBeUndefined();
  });

  it("records a cross-engine row whose `@cross-engine` selection matched nothing as setup", async () => {
    const dir = reportDir();
    const empty = JSON.stringify({ config: {}, suites: [], errors: [{ message: "Error: No tests found" }] });
    await run(
      [shell("test:browser:cross-engine", `printf '%s' '${empty}' > "$PLAYWRIGHT_JSON_OUTPUT_FILE"; exit 1`, { results: PLAYWRIGHT_RESULTS })],
      { report: dir },
    );

    expect(readReport(dir).steps).toMatchObject([{ label: "test:browser:cross-engine", status: "setup" }]);
  });

  it("records a red step that wrote no results file at all as setup", async () => {
    const dir = reportDir();
    await run([writing("test:browser", undefined, 1)], { report: dir });

    expect(readReport(dir).steps[0]?.status).toBe("setup");
  });

  it("records a red step whose results file names no failing test as failed with no failures", async () => {
    const dir = reportDir();
    await run([writing("test:browser", "clean", 1)], { report: dir });

    expect(readReport(dir).steps[0]).toMatchObject({ status: "failed" });
    expect(readReport(dir).steps[0]?.failures).toBeUndefined();
  });

  it("never counts the results file against leavesNoTemp", async () => {
    const dir = reportDir();
    const { code } = await run([{ ...writing("test:browser", "clean", 0), leavesNoTemp: true }], { report: dir });

    expect(code).toBeUndefined();
  });

  it("appends the results arguments only to a reported run", async () => {
    const root = fixtureRoot();
    const record = join(root, "argv");
    // The trailing `sh` is `$0`, so every appended argument lands in `$*`.
    const step: CommandStep = {
      label: "echo",
      tail: 5,
      cmd: ["sh", "-c", `printf '%s' "$*" > "${record}"`, "sh"],
      results: results(["--reporter=json"]),
    };

    await run([step], {}, { cwd: root });
    const bare = readFileSync(record, "utf-8");
    await run([step], { report: reportDir() }, { cwd: root });

    expect([bare, readFileSync(record, "utf-8")]).toEqual(["", "--reporter=json"]);
  });

  it("records a dependency that fails a runtime run as setup", async () => {
    const dir = reportDir();
    await run([passing("needs", ABSENT)], { report: dir });

    expect(readReport(dir).steps.map((step) => step.status)).toEqual(["setup"]);
  });

  it("records a dependency a unit run excuses as skipped", async () => {
    const dir = reportDir();
    await run([passing("needs", ABSENT), passing("other")], { report: dir, tier: "unit" });

    expect(readReport(dir).steps.map((step) => step.status)).toEqual(["skipped", "passed"]);
  });

  for (const flag of ["fix", "list", "affected"] as const) {
    it(`refuses --${flag}, which runs no whole set of steps to record`, async () => {
      const dir = reportDir();
      const { logs, code } = await run([passing("a")], { report: dir, [flag]: true });

      expect(code).toBe(1);
      expect(logs).toContain(`--report records the steps a run executes, so it takes no --${flag}.`);
      expect(existsSync(join(dir, "report.json"))).toBe(false);
    });
  }
});

describe("createGateCommand() — --json", () => {
  const saved = process.env.TMPDIR;
  let systemTmp = "";
  beforeEach(() => {
    systemTmp = mkdtempSync(join(tmpdir(), "forge-json-tmp-"));
    process.env.TMPDIR = systemTmp;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(systemTmp, { recursive: true, force: true });
  });
  const located: Step = {
    label: "validate-thing",
    run: () =>
      createCheckResult(
        [createFailure("never do a", { file: "src/a.ts", line: 3, rule: "forge-a" }), { level: "warn", message: "only a warning" }],
        "",
      ),
  };

  it("prints nothing but the failures, each with its step, rule, file and line, and exits 1", async () => {
    const { logs, code } = await run([passing("lint"), located], { json: true });

    expect(code).toBe(1);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? "")).toEqual([{ step: "validate-thing", rule: "forge-a", file: "src/a.ts", line: 3, message: "never do a" }]);
  });

  it("prints an empty array for a green run", async () => {
    const { logs, code } = await run([passing("lint")], { json: true });

    expect(code).toBeUndefined();
    expect(logs).toEqual(["[]"]);
  });

  it("names a command step's located errors, read from its output", async () => {
    const tsc: CommandStep = {
      label: "typecheck",
      tail: 5,
      cmd: ["sh", "-c", "echo 'src/a.ts(4,2): error TS2322: Type string is not number.'; exit 2"],
    };
    const { logs } = await run([tsc], { json: true });

    expect(JSON.parse(logs[0] ?? "")).toEqual([{ step: "typecheck", file: "src/a.ts", line: 4, message: "TS2322: Type string is not number." }]);
  });

  it("refuses --fix and --list, which print no run's failures", async () => {
    expect((await run([passing("lint")], { json: true, fix: true })).logs).toEqual(["--json prints a run's failures, so it takes no --fix."]);
    expect((await run([passing("lint")], { json: true, list: true })).code).toBe(1);
  });
});

describe("the test suite's temp-directory discipline", () => {
  it("builds no path under a hard-coded `/tmp`, which the gate's per-step TMPDIR would never see", () => {
    const src = join(import.meta.dir, "../..");
    const hardCoded = /\b(?:join|resolve|mkdtempSync|mkdirSync|writeFileSync|cpSync|rmSync|mkdtemp|writeFile|mkdir)\(\s*["'`]\/tmp(?:\/|["'`])/;
    const offenders = readdirSync(src, { recursive: true })
      .filter((path) => /\.test\.tsx?$/.test(path))
      .flatMap((path) =>
        readFileSync(join(src, path), "utf-8")
          .split("\n")
          .flatMap((line, index) => (hardCoded.test(line) ? [`${path}:${index + 1}`] : [])),
      );

    expect(offenders).toEqual([]);
  });
});

const fixedGate = createGateBinCommand();

describe("createGateBinCommand()", () => {
  it("is named for the bin it backs, since the name is what --help prints", () => {
    expect(fixedGate.name).toBe("verify");
  });

  it("keeps every flag the handed-a-table command takes, so the bin is not a lesser gate", () => {
    const inner = Object.keys(createGateCommand({ cwd: "/nowhere", tiers: { static: [{ label: "x", tail: 1, cmd: ["x"] }] } }).flags);

    expect(inner.every((flag) => Object.hasOwn(fixedGate.flags, flag))).toBe(true);
  });

  it("adds exactly the two flags a config-loading bin needs, and no more", () => {
    const inner = Object.keys(createGateCommand({ cwd: "/nowhere", tiers: { static: [{ label: "x", tail: 1, cmd: ["x"] }] } }).flags);

    expect(Object.keys(fixedGate.flags).filter((flag) => !inner.includes(flag))).toEqual(["config", "root"]);
  });

  it("takes no positional argument, so a stray word is refused rather than read as a step", () => {
    expect(fixedGate.args).toEqual({ kind: "none" });
  });

  it("names the default config path in --config's description, so --help answers where it looks", () => {
    expect(fixedGate.flags.config.description).toContain(DEFAULT_STEPS_CONFIG);
  });
});

const recordedLabels = (root: string): string[][] =>
  (JSON.parse(recordText(root) ?? '{ "receipts": [] }') as { receipts?: GateReceipt[] }).receipts?.map((receipt) => Object.keys(receipt.steps)) ??
  [];

// This checkout sits under no `node_modules`, so with no root stated there is nothing to derive one from (BUILD_TOOLING.md §2h).
describe("createGateBinCommand() — no guessed root", () => {
  const UNSTATED = "Cannot determine the application root";

  it("refuses a gate run with neither --root nor a stated root, rather than walking the working directory", async () => {
    await expect(fixedGate.run?.([], { list: true, fix: false, only: [] } as never)).rejects.toThrow(UNSTATED);
  });

  it("runs the gate in the root its factory states when --root is absent", async () => {
    const ok = 'export const stepsConfig = { tiers: { static: [{ label: "unit", run: () => ({ ok: true, findings: [], summary: "" }) }] } };\n';
    const root = worktreeFixture({ "config/steps.config.ts": ok });
    roots.push(root);
    const original = console.log;
    console.log = () => undefined;
    try {
      await createGateBinCommand(root).run?.([], { list: false, fix: false, only: [] } as never);
    } finally {
      console.log = original;
    }

    expect(recordedLabels(root)).toEqual([["unit"]]);
  });
});

describe("createGateBinCommand() — the table module's inputs", () => {
  function table(inputs: string): string {
    return [
      'const ok = { ok: true, findings: [], summary: "" };',
      `export const stepsConfig = { inputs: ${inputs}, tiers: { runtime: [{ label: "src-only", run: () => ok, watches: ["src/**"] }] } };`,
      "",
    ].join("\n");
  }

  async function runBin(root: string): Promise<{ logs: string[]; code: number | undefined }> {
    const logs: string[] = [];
    let code: number | undefined;
    const ctx: CliContext = {
      io: {
        stdout: (msg: string) => logs.push(msg),
        stderr: (msg: string) => logs.push(msg),
        exit: (exitCode: number): never => {
          code = exitCode;
          throw new Error("exit");
        },
      },
      out: stylePlain,
      err: stylePlain,
      width: 80,
    };
    const original = console.log;
    const originalError = console.error;
    console.log = (msg: string) => logs.push(msg);
    console.error = (msg: string) => logs.push(msg);
    try {
      await fixedGate.run?.([], { root, config: "gate/steps.ts", affected: true, list: false, fix: false, only: [] } as never, ctx);
    } catch (error) {
      if (code === undefined) throw error;
    } finally {
      console.log = original;
      console.error = originalError;
    }
    return { logs, code };
  }

  it("runs every step when a change matches a glob the table module adds", async () => {
    const root = worktreeFixture({ "gate/steps.ts": table('["assets/**"]'), "src/a.ts": "a\n", "assets/logo.svg": "<svg/>\n" });
    roots.push(root);
    writeFileSync(join(root, "assets/logo.svg"), "<svg></svg>\n");
    const { logs, code } = await runBin(root);

    expect(code).toBeUndefined();
    expect(logs.some((line) => line.startsWith("✓ src-only"))).toBe(true);
  });

  it("treats the table module itself as a gate-wide input", async () => {
    const root = worktreeFixture({ "gate/steps.ts": table("[]"), "src/a.ts": "a\n" });
    roots.push(root);
    mkdirSync(join(root, "gate"), { recursive: true });
    writeFileSync(join(root, "gate/steps.ts"), table("[]") + "\n");
    const { logs } = await runBin(root);

    expect(logs.some((line) => line.startsWith("✓ src-only"))).toBe(true);
  });

  it("refuses an `inputs` that is not an array of glob strings", async () => {
    const root = worktreeFixture({ "gate/steps.ts": table('"assets/**"'), "src/a.ts": "a\n" });
    roots.push(root);
    const { logs, code } = await runBin(root);

    expect(code).toBe(1);
    expect(logs).toContain("`gate/steps.ts` declares `inputs`, which must be an array of glob strings.");
  });
});

describe("createGateBinCommand() — a table other than config/steps.config.ts", () => {
  const tableOf = (row: string): string => `export const stepsConfig = { tiers: { static: [${row}], runtime: [{ tier: "static" }] } };\n`;
  const ok = tableOf('{ label: "unit", run: () => ({ ok: true, findings: [], summary: "" }) }');
  const red = tableOf('{ label: "cross-engine", run: () => ({ ok: false, findings: [{ level: "fail", message: "no" }], summary: "" }) }');

  async function runBin(root: string, config?: string, tier?: string): Promise<{ code: number | undefined; errors: string[] }> {
    let code: number | undefined;
    const errors: string[] = [];
    const ctx: CliContext = {
      io: {
        stdout: () => undefined,
        stderr: () => undefined,
        exit: (exitCode: number): never => {
          code = exitCode;
          throw new Error("exit");
        },
      },
      out: stylePlain,
      err: stylePlain,
      width: 80,
    };
    const original = console.log;
    const originalError = console.error;
    console.log = () => undefined;
    console.error = (msg: string) => errors.push(msg);
    try {
      const stated = { ...(config === undefined ? {} : { config }), ...(tier === undefined ? {} : { tier }) };
      await fixedGate.run?.([], { root, ...stated, list: false, fix: false, only: [] } as never, ctx);
    } catch (error) {
      if (code === undefined) throw error;
    } finally {
      console.log = original;
      console.error = originalError;
    }
    return { code, errors };
  }

  it("leaves the gate's green receipt standing when it fails", async () => {
    const root = worktreeFixture({ "config/steps.config.ts": ok, "config/browsers.config.ts": red });
    roots.push(root);

    expect((await runBin(root)).code).toBeUndefined();
    const standing = recordText(root);
    expect(recordedLabels(root)).toEqual([["unit"]]);
    expect((await runBin(root, "config/browsers.config.ts")).code).toBe(1);
    expect(recordText(root)).toBe(standing);
  });

  it("refuses a table that still declares `scheduled` even at `--tier static`, running no step", async () => {
    const stale = [
      'import { writeFileSync } from "node:fs";',
      'const row = { label: "unit", run: () => (writeFileSync(new URL("../ran", import.meta.url), ""), { ok: true, findings: [], summary: "" }) };',
      "export const stepsConfig = { tiers: { static: [row], scheduled: [row] } };",
      "",
    ].join("\n");
    const root = worktreeFixture({ "config/steps.config.ts": stale });
    roots.push(root);

    expect(await runBin(root, undefined, "static")).toEqual({
      code: 1,
      errors: [
        'The step table declares an unknown tier: "scheduled". Known tiers: static, unit, runtime, push. `scheduled` is now `push` — rename it.',
      ],
    });
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("refuses a module whose `stepsConfig` is an array rather than a defineStepsConfig table", async () => {
    const root = worktreeFixture({ "config/steps.config.ts": "export const stepsConfig = [];\n" });
    roots.push(root);

    expect(await runBin(root)).toEqual({
      code: 1,
      errors: ["`config/steps.config.ts` must export `stepsConfig = defineStepsConfig({ tiers: { … } })`."],
    });
  });

  it("refuses a run with no table at the default path", async () => {
    const root = worktreeFixture({ "src/a.ts": "a\n" });
    roots.push(root);

    expect(await runBin(root)).toEqual({
      code: 1,
      errors: ["No step table at `config/steps.config.ts` — create it, or pass --config to name one elsewhere."],
    });
  });
});
