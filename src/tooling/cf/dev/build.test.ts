import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome } from "../../cli/types";
import { ARMED_BANNER, ARMED_MARKER } from "./armed";
import { createBuildCommand } from "./build";

class ExitSignal extends Error {}

const OUTDIR = ".forge/preview";

const roots: string[] = [];
let cwd = "";

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function writesBundle(_cmd: string, _args: string[], opts: SpawnOptions): SpawnOutcome {
  const outdir = join(opts.cwd ?? "", OUTDIR);
  mkdirSync(outdir, { recursive: true });
  writeFileSync(join(outdir, "index.js"), "export default {};\n//# sourceMappingURL=index.js.map\n");
  writeFileSync(join(outdir, "index.js.map"), "{}");
  return { status: 0 };
}

// The injected seam, not `mock.module`: a module mock is process-global and Bun never restores it.
const spawn = mock(writesBundle);

const ambient = process.env.WRANGLER_BUILD_CONDITIONS;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "forge-cf-build-"));
  roots.push(cwd);
  spawn.mockClear();
  spawn.mockImplementation(writesBundle);
  delete process.env.WRANGLER_BUILD_CONDITIONS;
});

afterEach(() => {
  if (ambient === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
  else process.env.WRANGLER_BUILD_CONDITIONS = ambient;
});

async function runBuild(argv: string[]): Promise<{ exits: number[]; err: string[] }> {
  const exits: number[] = [];
  const err: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: () => undefined,
    stderr: (msg) => {
      if (!exited) err.push(msg);
    },
    exit: (code) => {
      if (!exited) exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createBuildCommand(spawn, cwd), argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, err };
}

function spawned(): { cmd: string; args: string[]; opts: SpawnOptions } {
  const call = spawn.mock.calls[0];
  if (call === undefined) throw new Error("wrangler was never spawned");
  return { cmd: call[0], args: call[1], opts: call[2] };
}

const ARMED = ["deploy", "--dry-run", `--outdir=${OUTDIR}`, "--define", "__FORGE_DEV__:true"];

describe("createBuildCommand — the child process", () => {
  it("runs a wrangler dry-run deploy to the outdir with the define, inherited stdio and the command's cwd", async () => {
    const { exits } = await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([exits, spawned().cmd, spawned().args, spawned().opts.stdio, spawned().opts.cwd]).toEqual([[], "wrangler", ARMED, "inherit", cwd]);
  });

  it("gives the child wrangler's default conditions plus forge-dev", async () => {
    await runBuild(["--dev", "--outdir", OUTDIR]);
    expect(spawned().opts.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,worker,browser,forge-dev");
  });

  it("appends forge-dev to an existing condition list once, leaving the parent's env untouched", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "forge-dev,workerd,custom";
    await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([spawned().opts.env.WRANGLER_BUILD_CONDITIONS, process.env.WRANGLER_BUILD_CONDITIONS]).toEqual([
      "workerd,custom,forge-dev",
      "forge-dev,workerd,custom",
    ]);
  });

  it("passes --config, --env and every --alias on to wrangler, short forms included", async () => {
    await runBuild(["--dev", "--outdir", OUTDIR, "-c", "wrangler.jsonc", "-e", "staging", "--alias", "a:./a.ts", "--alias", "b:./b.ts"]);
    expect(spawned().args).toEqual([...ARMED, "--config=wrangler.jsonc", "--env=staging", "--alias=a:./a.ts", "--alias=b:./b.ts"]);
  });

  it("binds each forwarded value to its own flag, so one spelled as a flag cannot reach wrangler as a second --outdir", async () => {
    await runBuild(["--dev", "--outdir", OUTDIR, "--alias=--outdir=dist", "--config=--outdir=dist"]);
    expect(spawned().args.filter((arg) => arg === "--outdir" || arg.startsWith("--outdir="))).toEqual([`--outdir=${OUTDIR}`]);
  });
});

describe("createBuildCommand — refusals", () => {
  it("refuses a missing --outdir before spawning anything", async () => {
    const { exits, err } = await runBuild(["--dev"]);
    expect([exits, err, spawn.mock.calls.length]).toEqual([[1], ["Error: Name the directory the bundle is written to with --outdir."], 0]);
  });

  it("refuses a build without --dev, naming the plain dry-run", async () => {
    const { exits, err } = await runBuild(["--outdir", OUTDIR]);
    expect([exits, err, spawn.mock.calls.length]).toEqual([
      [1],
      ["Error: Only --dev is supported; for the plain build run `wrangler deploy --dry-run`."],
      0,
    ]);
  });

  for (const outdir of ["dist", ".forge", "../.forge/x"]) {
    it(`refuses --outdir ${outdir}, which is not under .forge/, before spawning anything`, async () => {
      const { exits, err } = await runBuild(["--dev", "--outdir", outdir]);
      expect([exits, err, spawn.mock.calls.length]).toEqual([
        [1],
        ["Error: --outdir must lie under .forge/, which no deploy may read — e.g. --outdir .forge/preview."],
        0,
      ]);
    });
  }

  it("refuses a positional argument", async () => {
    const { exits } = await runBuild(["--dev", "--outdir", OUTDIR, "extra"]);
    expect([exits, spawn.mock.calls.length]).toEqual([[1], 0]);
  });
});

describe("createBuildCommand — marking what it wrote", () => {
  it("writes the armed marker and puts the banner in the module, above its source-map line", async () => {
    const { exits } = await runBuild(["--dev", "--outdir", OUTDIR]);
    const outdir = join(cwd, OUTDIR);
    expect([exits, existsSync(join(outdir, ARMED_MARKER)), readFileSync(join(outdir, "index.js"), "utf-8")]).toEqual([
      [],
      true,
      `export default {};\n${ARMED_BANNER}\n//# sourceMappingURL=index.js.map\n`,
    ]);
  });

  it("marks nothing when wrangler exits non-zero", async () => {
    spawn.mockImplementation(() => ({ status: 2 }));
    const { exits } = await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([exits, existsSync(join(cwd, OUTDIR, ARMED_MARKER))]).toEqual([[2], false]);
  });

  it("fails when wrangler wrote no JavaScript module to mark", async () => {
    spawn.mockImplementation((_cmd, _args, opts) => {
      mkdirSync(join(opts.cwd ?? "", OUTDIR), { recursive: true });
      return { status: 0 };
    });
    const { exits, err } = await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([exits, err]).toEqual([[1], ["Error: wrangler wrote no JavaScript module to .forge/preview, so nothing was marked armed"]]);
  });
});

describe("createBuildCommand — exit", () => {
  it("exits with wrangler's own non-zero code", async () => {
    spawn.mockImplementation(() => ({ status: 7 }));
    const { exits, err } = await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([exits, err]).toEqual([[7], []]);
  });

  it("fails naming the spawner's error when wrangler cannot be started", async () => {
    spawn.mockImplementation(() => ({ status: null, error: new Error("spawnSync wrangler ENOENT") }));
    const { exits, err } = await runBuild(["--dev", "--outdir", OUTDIR]);
    expect([exits, err]).toEqual([[1], ["Error: wrangler could not be started: spawnSync wrangler ENOENT"]]);
  });
});
