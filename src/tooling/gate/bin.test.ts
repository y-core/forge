import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { CliContext } from "../cli/types";
import { worktreeFixture } from "../cli/worktree.fixture";
import { createReleaseBinCommand, DEFAULT_RELEASE_CONFIG } from "../release/release";
import { stylePlain } from "../term/color";
import { createGateBinCommand, createGateCommand, DEFAULT_STEPS_CONFIG } from "./command";
import { readReceipt } from "./receipt";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixedGate = createGateBinCommand();
const fixedRelease = createReleaseBinCommand();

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

describe("the two bins agree on how a config module is named", () => {
  it("spells the flags identically, so one habit serves both", () => {
    expect(fixedGate.flags.config.type).toBe(fixedRelease.flags.config.type);
    expect(fixedGate.flags.root.type).toBe(fixedRelease.flags.root.type);
  });

  it("defaults both config paths into the same directory", () => {
    expect([dirname(DEFAULT_STEPS_CONFIG), dirname(DEFAULT_RELEASE_CONFIG)]).toEqual(["config", "config"]);
  });
});

// This checkout sits under no `node_modules`, so with no root stated there is nothing to derive one from (BUILD_TOOLING.md §2h).
describe("createGateBinCommand() — no guessed root", () => {
  const UNSTATED = "Cannot determine the application root";

  it("refuses a gate run with neither --root nor a stated root, rather than walking the working directory", async () => {
    await expect(fixedGate.run?.([], { list: true, fix: false, only: [] } as never)).rejects.toThrow(UNSTATED);
  });

  it("runs the gate in the root its factory states when --root is absent", async () => {
    const ok = 'export default { tiers: { static: [{ label: "unit", run: () => ({ ok: true, findings: [], summary: "" }) }] } };\n';
    const root = worktreeFixture({ "config/steps.config.ts": ok });
    roots.push(root);
    const original = console.log;
    console.log = () => undefined;
    try {
      await createGateBinCommand(root).run?.([], { list: false, fix: false, only: [] } as never);
    } finally {
      console.log = original;
    }

    expect(readReceipt(root)?.labels).toEqual(["unit"]);
  });
});

describe("createGateBinCommand() — the table module's inputs", () => {
  function table(inputs: string): string {
    return [
      'const ok = { ok: true, findings: [], summary: "" };',
      `export default { inputs: ${inputs}, tiers: { runtime: [{ label: "src-only", run: () => ok, watches: ["src/**"] }] } };`,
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
  const tableOf = (row: string): string => `export default { tiers: { static: [${row}], runtime: [{ tier: "static" }] } };\n`;
  const ok = tableOf('{ label: "unit", run: () => ({ ok: true, findings: [], summary: "" }) }');
  const red = tableOf('{ label: "cross-engine", run: () => ({ ok: false, findings: [{ level: "fail", message: "no" }], summary: "" }) }');

  async function runBin(root: string, config?: string): Promise<{ code: number | undefined; errors: string[] }> {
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
      await fixedGate.run?.([], { root, ...(config === undefined ? {} : { config }), list: false, fix: false, only: [] } as never, ctx);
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
    const standing = readReceipt(root);
    expect(standing?.labels).toEqual(["unit"]);
    expect((await runBin(root, "config/browsers.config.ts")).code).toBe(1);
    expect(readReceipt(root)).toEqual(standing);
  });

  it("refuses a module whose default is an array rather than a defineStepsConfig table", async () => {
    const root = worktreeFixture({ "config/steps.config.ts": "export default [];\n" });
    roots.push(root);

    expect(await runBin(root)).toEqual({ code: 1, errors: ["`config/steps.config.ts` must default-export defineStepsConfig({ tiers: { … } })."] });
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
