import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome } from "../../cli/types";
import { terminalWidth } from "../../term/terminal";
import { localSecretStatus, renderSecretStatus } from "../secrets/status";
import type { SecretStatusReport, SecretStatusRow } from "../secrets/types";
import type { WranglerConfig } from "../types";
import { createDevCommand } from "./command";
import { FORGE_DEV_DEFINE_ARG } from "./conditions";

class ExitSignal extends Error {}

// The injected seam, not `mock.module`: a module mock is process-global and Bun never restores it,
// so it reaches whatever loads `node:child_process` after this file and decides by load order.
const spawn = mock((_cmd: string, _args: string[], _opts: SpawnOptions): SpawnOutcome => ({ status: 0 }));

const ambient = process.env.WRANGLER_BUILD_CONDITIONS;

// An app with a wrangler config and no secrets declaration, so the command spawns wrangler with only its empty `--env-file`.
const app = mkdtempSync(join(tmpdir(), "forge-dev-command-"));
writeFileSync(join(app, "wrangler.jsonc"), '{ "name": "dev-fixture" }\n', "utf-8");
const EMPTY_ENV = ["--env-file", join(app, ".forge", "empty.env")];

afterAll(() => rmSync(app, { recursive: true, force: true }));

beforeEach(() => {
  spawn.mockClear();
  spawn.mockImplementation(() => ({ status: 0 }));
  delete process.env.WRANGLER_BUILD_CONDITIONS;
});

afterEach(() => {
  if (ambient === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
  else process.env.WRANGLER_BUILD_CONDITIONS = ambient;
});

async function runDev(argv: string[], cwd = app): Promise<{ exits: number[]; err: string[]; out: string[] }> {
  const exits: number[] = [];
  const err: string[] = [];
  const out: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: (msg) => {
      if (!exited) out.push(msg);
    },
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
    await execute(createDevCommand(spawn, cwd), argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, err, out };
}

function spawned(): { cmd: string; args: string[]; opts: SpawnOptions } {
  const call = spawn.mock.calls[0];
  if (call === undefined) throw new Error("wrangler was never spawned");
  return { cmd: call[0], args: call[1], opts: call[2] };
}

describe("createDevCommand — the child process", () => {
  it("runs wrangler with inherited stdio", async () => {
    await runDev([]);
    expect([spawn.mock.calls.length, spawned().cmd, spawned().opts.stdio]).toEqual([1, "wrangler", "inherit"]);
  });

  it("passes `dev` and the `__FORGE_DEV__` define ahead of anything else", async () => {
    await runDev([]);
    expect(spawned().args).toEqual(["dev", "--define", "__FORGE_DEV__:true", ...EMPTY_ENV]);
  });

  it("passes the same define `forge cf build --dev` passes", async () => {
    await runDev([]);
    expect(spawned().args.slice(1, 3)).toEqual(["--define", FORGE_DEV_DEFINE_ARG]);
  });

  it("gives the child wrangler's default conditions plus forge-dev when the variable is unset", async () => {
    await runDev([]);
    expect(spawned().opts.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,worker,browser,forge-dev");
  });

  it("preserves an existing condition list and appends forge-dev after it", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "workerd,custom";
    await runDev([]);
    expect(spawned().opts.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,custom,forge-dev");
  });

  it("does not repeat forge-dev when the parent's list already carries it", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "forge-dev,workerd";
    await runDev([]);
    expect(spawned().opts.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,forge-dev");
  });

  it("gives the child forge-dev alone when the variable is set but empty, as wrangler then drops its defaults", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "";
    await runDev([]);
    expect(spawned().opts.env.WRANGLER_BUILD_CONDITIONS).toBe("forge-dev");
  });

  it("carries the rest of the parent's env into the child", async () => {
    process.env.FORGE_DEV_COMMAND_PROBE = "kept";
    try {
      await runDev([]);
      expect(spawned().opts.env.FORGE_DEV_COMMAND_PROBE).toBe("kept");
    } finally {
      delete process.env.FORGE_DEV_COMMAND_PROBE;
    }
  });

  it("leaves the parent's env untouched, whether the variable was unset or set", async () => {
    await runDev([]);
    const unset = process.env.WRANGLER_BUILD_CONDITIONS;
    process.env.WRANGLER_BUILD_CONDITIONS = "workerd,custom";
    await runDev([]);
    expect([unset, process.env.WRANGLER_BUILD_CONDITIONS, spawned().opts.env === process.env]).toEqual([undefined, "workerd,custom", false]);
  });
});

describe("createDevCommand — passthrough", () => {
  it("forwards every argument after `--` to wrangler, flags included, after the define", async () => {
    const { exits } = await runDev(["--", "--port", "8788", "-c", "wrangler.jsonc"]);
    expect([exits, spawned().args]).toEqual([
      [],
      ["dev", "--define", "__FORGE_DEV__:true", ...EMPTY_ENV, "--port", "8788", "-c", "wrangler.jsonc"],
    ]);
  });

  it("does not answer a `--help` that follows `--`, but hands it to wrangler", async () => {
    const { out } = await runDev(["--", "--help"]);
    expect([out, spawned().args.at(-1)]).toEqual([[], "--help"]);
  });

  it("refuses a wrangler flag given without `--`, before spawning anything", async () => {
    const { exits, err } = await runDev(["--port", "8788"]);
    expect([exits, err, spawn.mock.calls.length]).toEqual([[1], ["Error: Unknown flag: --port."], 0]);
  });
});

describe("createDevCommand — exit", () => {
  it("returns without exiting when wrangler exits 0", async () => {
    expect((await runDev([])).exits).toEqual([]);
  });

  it("exits with wrangler's own non-zero code", async () => {
    spawn.mockImplementation(() => ({ status: 7 }));
    const { exits, err } = await runDev([]);
    expect([exits, err]).toEqual([[7], []]);
  });

  it("exits 1 when wrangler ends on a signal with no exit code", async () => {
    spawn.mockImplementation(() => ({ status: null }));
    const { exits, err } = await runDev([]);
    expect([exits, err]).toEqual([[1], []]);
  });

  it("fails naming the spawner's error when wrangler cannot be started", async () => {
    spawn.mockImplementation(() => ({ status: null, error: new Error("spawnSync wrangler ENOENT") }));
    const { exits, err } = await runDev([]);
    expect([exits, err]).toEqual([[1], ["Error: wrangler could not be started: spawnSync wrangler ENOENT"]]);
  });
});

describe("createDevCommand — help", () => {
  it("says the define reaches only the first -c config, and shows the passthrough form", () => {
    const { description } = createDevCommand(spawn);
    expect([
      description.includes("With several -c configs the define reaches only the first, so put the app's config first"),
      description.includes("`forge cf dev -- --port 8788`"),
    ]).toEqual([true, true]);
  });

  it("takes any number of arguments and declares only --secrets and --fixtures", () => {
    const dev = createDevCommand(spawn);
    expect([dev.name, dev.args, Object.keys(dev.flags)]).toEqual(["dev", { kind: "min", min: 0 }, ["secrets", "fixtures"]]);
  });
});

const SECRETS_SOURCE = join(import.meta.dir, "../../../config/secrets.ts");
const VALIDATION_SOURCE = join(import.meta.dir, "../../../validation/validation.ts");

const KEY_A = "0123456789abcdef".repeat(4);
const KEY_B = "fedcba9876543210".repeat(4);
const STALE = "5a5a5a5a0f0f0f0f".repeat(4);
const TURNSTILE = "turnstile-provided-value";
const FIXTURE_A = "a1b2c3d4e5f60718".repeat(4);
const FIXTURE_B = "8f7e6d5c4b3a2910".repeat(4);
const FIXTURE_TURNSTILE = "turnstile-fixture-value";
const DEV_VARS_VALUE = "dev-vars-value-zz9";
const SHELL_VALUE = "shell-value-yy8";
const PASSTHROUGH_VALUE = "passthrough-value-xx7";

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(SECRETS_SOURCE)};
import { v } from ${JSON.stringify(VALIDATION_SOURCE)};

export default defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: {
    kind: "provided",
    source: "the Turnstile widget's settings page",
    schema: v.pipe(v.string(), v.minLength(1)),
    host: "challenges.cloudflare.com",
  },
});
`;

const DEFINITIONS: SecretDefinitions = {
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: {
    kind: "provided",
    source: "the Turnstile widget's settings page",
    schema: v.pipe(v.string(), v.minLength(1)),
    host: "challenges.cloudflare.com",
  },
};

const READY_CONFIG = {
  name: "secured",
  secrets: { required: ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] },
  vars: { APP_KEY_ACTIVE: "A", MODE: "dev" },
};

const secured: string[] = [];

afterEach(() => {
  for (const root of secured.splice(0)) {
    const secrets = join(root, ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

/** An app declaring one key root and one provided secret, its config as `config` says, with `provided.json` holding the provided value unless told otherwise. */
function securedApp(config: object = READY_CONFIG, options: { provided?: Record<string, string> | null } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-dev-secured-"));
  secured.push(root);
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config), "utf-8");
  writeFileSync(join(root, "src", "app", "secrets.ts"), DECLARATION, "utf-8");
  writeFileSync(
    join(root, "src", "app", "secrets.fixtures.ts"),
    `export default ${JSON.stringify({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B, TURNSTILE_SECRET_KEY: FIXTURE_TURNSTILE })};\n`,
    "utf-8",
  );
  const provided = options.provided === undefined ? { TURNSTILE_SECRET_KEY: TURNSTILE } : options.provided;
  if (provided !== null) plant(join(root, ".forge", "secrets", "provided.json"), JSON.stringify(provided));
  return root;
}

function plant(path: string, content: string, mode = 0o600): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { encoding: "utf-8", mode });
  chmodSync(path, mode);
}

const generatedOf = (root: string): Record<string, string> =>
  JSON.parse(readFileSync(join(root, ".forge", "secrets", "generated.json"), "utf-8")) as Record<string, string>;

const modeOf = (path: string): number => statSync(path).mode & 0o777;

/** Every value among `values` that the command printed on either stream. */
function printedOf(run: { out: string[]; err: string[] }, values: readonly string[]): string[] {
  const printed = [...run.out, ...run.err].join("\n");
  return values.filter((value) => value !== "" && printed.includes(value));
}

function report(root: string): SecretStatusReport {
  return localSecretStatus({ configPath: join(root, "wrangler.jsonc"), definitions: DEFINITIONS, config: READY_CONFIG as WranglerConfig });
}

/** The status report `forge cf dev` prints on a refusal, as `forge cf secret status` renders it for this app now. */
function statusReport(root: string): string {
  return renderSecretStatus(report(root), { width: terminalWidth() });
}

const reportRow = (root: string, name: string): SecretStatusRow | undefined => report(root).rows.find((row) => row.name === name);

describe("createDevCommand — first and later runs", () => {
  it("generates both slots into an owner-only generated.json in an owner-only folder beside the config, naming them and no value", async () => {
    const root = securedApp();
    const run = await runDev([], root);
    const generated = generatedOf(root);
    expect([
      run.exits,
      run.out,
      Object.keys(generated),
      modeOf(join(root, ".forge", "secrets")),
      modeOf(join(root, ".forge", "secrets", "generated.json")),
      printedOf(run, Object.values(generated)),
    ]).toEqual([[], ["generated APP_KEY_A, APP_KEY_B into .forge/secrets/generated.json"], ["APP_KEY_A", "APP_KEY_B"], 0o700, 0o600, []]);
  });

  it("keeps both slots on a second run, printing nothing about them", async () => {
    const root = securedApp();
    await runDev([], root);
    const first = generatedOf(root);
    const second = await runDev([], root);
    expect([second.exits, second.out, generatedOf(root), spawned().opts.env.APP_KEY_A, spawned().opts.env.APP_KEY_B]).toEqual([
      [],
      [],
      first,
      first.APP_KEY_A,
      first.APP_KEY_B,
    ]);
  });

  it("prunes a key no root declares from generated.json, printing its name and never its value", async () => {
    const root = securedApp();
    plant(join(root, ".forge", "secrets", "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, OLD_KEY_A: STALE }));
    const run = await runDev([], root);
    expect([run.exits, run.out, generatedOf(root), printedOf(run, [STALE, KEY_A, KEY_B]), "OLD_KEY_A" in spawned().opts.env]).toEqual([
      [],
      ["pruned OLD_KEY_A from .forge/secrets/generated.json: no key root declares it"],
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
      [],
      false,
    ]);
  });

  it("rewrites a malformed generated.json and starts, quoting none of it", async () => {
    const root = securedApp();
    plant(join(root, ".forge", "secrets", "generated.json"), `{"APP_KEY_A": "${STALE}",`);
    const run = await runDev([], root);
    expect([run.exits, run.out, Object.keys(generatedOf(root)), printedOf(run, [STALE]), spawn.mock.calls.length]).toEqual([
      [],
      ["generated APP_KEY_A, APP_KEY_B into .forge/secrets/generated.json"],
      ["APP_KEY_A", "APP_KEY_B"],
      [],
      1,
    ]);
  });

  it("generates from a read-only provided.json, and passes its value on", async () => {
    const root = securedApp();
    chmodSync(join(root, ".forge", "secrets", "provided.json"), 0o400);
    const run = await runDev([], root);
    expect([run.exits, Object.keys(generatedOf(root)), spawned().opts.env.TURNSTILE_SECRET_KEY]).toEqual([
      [],
      ["APP_KEY_A", "APP_KEY_B"],
      TURNSTILE,
    ]);
  });

  it("generates beside the config `-c` names, not beside the working directory's", async () => {
    const root = securedApp();
    const run = await runDev(["--", "-c", join(root, "wrangler.jsonc")]);
    expect([run.exits, existsSync(join(root, ".forge", "secrets", "generated.json")), existsSync(join(app, ".forge", "secrets"))]).toEqual([
      [],
      true,
      false,
    ]);
  });
});

describe("createDevCommand — the wrangler command it starts", () => {
  it("passes an empty --env-file beside the config and no --var of its own", async () => {
    const root = securedApp();
    await runDev([], root);
    const envFile = join(root, ".forge", "empty.env");
    expect([spawned().args, readFileSync(envFile, "utf-8")]).toEqual([["dev", "--define", "__FORGE_DEV__:true", "--env-file", envFile], ""]);
  });

  it("puts every declared value in the child's env, from generated.json and provided.json", async () => {
    const root = securedApp();
    plant(join(root, ".forge", "secrets", "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    await runDev([], root);
    const { env } = spawned().opts;
    expect([env.APP_KEY_A, env.APP_KEY_B, env.TURNSTILE_SECRET_KEY]).toEqual([KEY_A, KEY_B, TURNSTILE]);
  });

  it("gives the child the stored value over a same-named variable in the shell", async () => {
    const root = securedApp();
    process.env.TURNSTILE_SECRET_KEY = SHELL_VALUE;
    try {
      await runDev([], root);
      expect(spawned().opts.env.TURNSTILE_SECRET_KEY).toBe(TURNSTILE);
    } finally {
      delete process.env.TURNSTILE_SECRET_KEY;
    }
  });

  it("leaves each root's selector out of the child's env, even one the shell sets", async () => {
    const root = securedApp();
    process.env.APP_KEY_ACTIVE = "B";
    try {
      await runDev([], root);
      expect("APP_KEY_ACTIVE" in spawned().opts.env).toBe(false);
    } finally {
      delete process.env.APP_KEY_ACTIVE;
    }
  });

  it("leaves a shell variable named like a served var out of the child's env, so wrangler binds the config's value", async () => {
    const root = securedApp();
    process.env.MODE = SHELL_VALUE;
    try {
      await runDev([], root);
      expect("MODE" in spawned().opts.env).toBe(false);
    } finally {
      delete process.env.MODE;
    }
  });

  it("forwards a passthrough --var naming neither a declared binding nor a selector", async () => {
    const root = securedApp();
    const run = await runDev(["--", "--var", "FORGE_DEV_ORIGINS:https://localhost:8787"], root);
    expect([run.exits, spawned().args.slice(3)]).toEqual([
      [],
      ["--env-file", join(root, ".forge", "empty.env"), "--var", "FORGE_DEV_ORIGINS:https://localhost:8787"],
    ]);
  });
});

describe("createDevCommand — a stray .dev.vars supplies nothing", () => {
  it("refuses to start beside a .dev.vars, naming the file in the status report and none of its values", async () => {
    const root = securedApp();
    writeFileSync(join(root, ".dev.vars"), `APP_KEY_A=${STALE}\nTURNSTILE_SECRET_KEY=${DEV_VARS_VALUE}\n`);
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length, printedOf(run, [STALE, DEV_VARS_VALUE, TURNSTILE])]).toEqual([
      [1],
      [statusReport(root)],
      0,
      [],
    ]);
    expect(reportRow(root, ".dev.vars")).toEqual({
      name: ".dev.vars",
      kind: "file",
      root: null,
      state: "stray",
      next: ["move each provided value it holds to .forge/secrets/provided.json", "delete .dev.vars: forge never reads it"],
    });
  });

  it("under --fixtures starts beside a .dev.vars, and none of its values reaches the child", async () => {
    const root = securedApp();
    writeFileSync(join(root, ".dev.vars"), `APP_KEY_A=${STALE}\nTURNSTILE_SECRET_KEY=${DEV_VARS_VALUE}\nFROM_DEV_VARS=${DEV_VARS_VALUE}\n`);
    await runDev(["--fixtures"], root);
    const { args, opts } = spawned();
    expect([
      args.slice(3),
      Object.values(opts.env).filter((value) => value === STALE || value === DEV_VARS_VALUE),
      "FROM_DEV_VARS" in opts.env,
    ]).toEqual([["--env-file", join(root, ".forge", "empty.env")], [], false]);
  });
});

describe("createDevCommand — the wrangler config disagrees with the declaration", () => {
  const drifts: { name: string; config: object; argv?: string[]; expected: string[] }[] = [
    {
      name: "a slot missing from secrets.required",
      config: { ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "TURNSTILE_SECRET_KEY"] } },
      expected: ["the top level does not list `APP_KEY_B`, a slot of the key root `APP_KEY`, in `secrets.required`"],
    },
    {
      name: "a provided secret missing from secrets.required",
      config: { ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "APP_KEY_B"] } },
      expected: ["the top level does not list the declared secret `TURNSTILE_SECRET_KEY` in `secrets.required`"],
    },
    {
      name: "an undeclared name in secrets.required",
      config: { ...READY_CONFIG, secrets: { required: [...READY_CONFIG.secrets.required, "OLD_KEY"] } },
      expected: ["the top level lists `OLD_KEY` in `secrets.required`, which the secrets declaration does not declare"],
    },
    {
      name: "no secrets block",
      config: { name: "secured", vars: { APP_KEY_ACTIVE: "A" } },
      expected: ["the top level has no `secrets` block — wrangler does not inherit one into an environment"],
    },
    {
      name: "a missing selector",
      config: { ...READY_CONFIG, vars: { MODE: "dev" } },
      expected: ['the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B"'],
    },
    {
      name: "a selector that is neither A nor B",
      config: { ...READY_CONFIG, vars: { APP_KEY_ACTIVE: "C" } },
      expected: ['the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B"'],
    },
    {
      name: "a declared name in vars",
      config: { ...READY_CONFIG, vars: { APP_KEY_ACTIVE: "A", TURNSTILE_SECRET_KEY: PASSTHROUGH_VALUE } },
      expected: ["the top level declares `TURNSTILE_SECRET_KEY` in `vars`, which Cloudflare would write over the secret of that name"],
    },
    {
      name: "drift in the environment being served",
      config: { ...READY_CONFIG, env: { staging: { secrets: { required: ["APP_KEY_A", "APP_KEY_B"] }, vars: { APP_KEY_ACTIVE: "B" } } } },
      argv: ["--", "--env", "staging"],
      expected: ["`env.staging` does not list the declared secret `TURNSTILE_SECRET_KEY` in `secrets.required`"],
    },
  ];

  for (const { name, config, argv = [], expected } of drifts) {
    it(`refuses ${name}, naming the key and the fix, before touching .forge/secrets or spawning`, async () => {
      const root = securedApp(config, { provided: null });
      const run = await runDev(argv, root);
      expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".forge")), printedOf(run, [PASSTHROUGH_VALUE])]).toEqual([
        [1],
        [`Error: ${[...expected, "run `forge cf sync --commit` to fix the wrangler config"].join("\n")}`],
        0,
        false,
        [],
      ]);
    });
  }

  it("refuses top-level drift served under an --env the config states no block for, which wrangler then serves from the top level", async () => {
    const root = securedApp({ ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "TURNSTILE_SECRET_KEY"] } });
    const run = await runDev(["--", "--env", "staging"], root);
    expect([
      run.exits,
      spawn.mock.calls.length,
      run.err.length,
      /`APP_KEY_B`/.test(run.err[0] ?? ""),
      /forge cf sync --commit/.test(run.err[0] ?? ""),
    ]).toEqual([[1], 0, 1, true, true]);
  });

  it("starts when only an environment it does not serve drifts", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { staging: { secrets: { required: [] }, vars: { APP_KEY_ACTIVE: "A" } } } });
    expect([(await runDev([], root)).exits, spawn.mock.calls.length]).toEqual([[], 1]);
  });

  it("refuses an --env the config's env block does not declare", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { staging: READY_CONFIG } });
    const run = await runDev(["--", "--env", "prod"], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], ["Error: `prod` is not an environment the wrangler config declares"], 0]);
  });
});

describe("createDevCommand — a local value is not ready", () => {
  it("refuses a missing provided value with the status report, after generating the slots, and prints no value", async () => {
    const root = securedApp(READY_CONFIG, { provided: null });
    const run = await runDev([], root);
    expect([run.exits, run.out, run.err, spawn.mock.calls.length, printedOf(run, Object.values(generatedOf(root)))]).toEqual([
      [1],
      ["generated APP_KEY_A, APP_KEY_B into .forge/secrets/generated.json"],
      [statusReport(root)],
      0,
      [],
    ]);
    expect([reportRow(root, "TURNSTILE_SECRET_KEY")?.state, reportRow(root, "TURNSTILE_SECRET_KEY")?.next[1]]).toEqual([
      "missing",
      "run `forge cf secret set TURNSTILE_SECRET_KEY`",
    ]);
  });

  it("refuses an empty provided value with the status report", async () => {
    const root = securedApp(READY_CONFIG, { provided: { TURNSTILE_SECRET_KEY: "" } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], [statusReport(root)], 0]);
  });

  it("refuses an undeclared key in provided.json with the status report naming it, and no value", async () => {
    const root = securedApp(READY_CONFIG, { provided: { TURNSTILE_SECRET_KEY: TURNSTILE, TURNSTYLE_KEY: STALE } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length, printedOf(run, [TURNSTILE, STALE])]).toEqual([[1], [statusReport(root)], 0, []]);
    expect(reportRow(root, ".forge/secrets/provided.json")?.next).toEqual([
      "remove TURNSTYLE_KEY from .forge/secrets/provided.json: no provided secret declares it",
    ]);
  });

  it("refuses a group-readable generated.json with the status report, and leaves its mode alone", async () => {
    const root = securedApp();
    const generated = join(root, ".forge", "secrets", "generated.json");
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }), 0o640);
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length, modeOf(generated), printedOf(run, [KEY_A, KEY_B, TURNSTILE])]).toEqual([
      [1],
      [statusReport(root)],
      0,
      0o640,
      [],
    ]);
  });

  it("refuses a world-readable secrets folder with the status report, and leaves its mode alone", async () => {
    const root = securedApp();
    const folder = join(root, ".forge", "secrets");
    chmodSync(folder, 0o755);
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length, modeOf(folder)]).toEqual([[1], [statusReport(root)], 0, 0o755]);
  });
});

describe("createDevCommand — --fixtures", () => {
  it("passes the committed fixtures, no selector, and an empty --env-file", async () => {
    const root = securedApp();
    const run = await runDev(["--fixtures"], root);
    const { args, opts } = spawned();
    expect([
      run.exits,
      args,
      [opts.env.APP_KEY_A, opts.env.APP_KEY_B, opts.env.TURNSTILE_SECRET_KEY],
      "APP_KEY_ACTIVE" in opts.env,
      opts.env.WRANGLER_BUILD_CONDITIONS,
    ]).toEqual([
      [],
      ["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env")],
      [FIXTURE_A, FIXTURE_B, FIXTURE_TURNSTILE],
      false,
      "workerd,worker,browser,forge-dev",
    ]);
  });

  it("creates no .forge/secrets in a clean checkout", async () => {
    const root = securedApp(READY_CONFIG, { provided: null });
    const run = await runDev(["--fixtures"], root);
    expect([run.exits, run.out, existsSync(join(root, ".forge", "secrets"))]).toEqual([[], [], false]);
  });

  it("neither reads nor rewrites the store an earlier run left", async () => {
    const root = securedApp();
    const generated = join(root, ".forge", "secrets", "generated.json");
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, OLD_KEY_A: STALE }));
    utimesSync(generated, 1_000, 1_000);
    const before = { content: readFileSync(generated, "utf-8"), mtimeMs: statSync(generated).mtimeMs };
    await runDev(["--fixtures"], root);
    const values = Object.values(spawned().opts.env);
    expect([
      { content: readFileSync(generated, "utf-8"), mtimeMs: statSync(generated).mtimeMs },
      [KEY_A, KEY_B, STALE, TURNSTILE].filter((value) => values.includes(value)),
    ]).toEqual([before, []]);
  });

  it("refuses a missing fixture, naming the key and no value, and spawns nothing", async () => {
    const root = securedApp();
    writeFileSync(
      join(root, "src", "app", "secrets.fixtures.ts"),
      `export default ${JSON.stringify({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B })};\n`,
    );
    const run = await runDev(["--fixtures"], root);
    expect([run.exits, run.err, spawn.mock.calls.length, printedOf(run, [FIXTURE_A, FIXTURE_B])]).toEqual([
      [1],
      ["Error: fixtureEnv: the secrets fixtures are incomplete — TURNSTILE_SECRET_KEY: missing"],
      0,
      [],
    ]);
  });

  it("still refuses a wrangler config that disagrees with the declaration", async () => {
    const root = securedApp({ ...READY_CONFIG, vars: {} });
    const run = await runDev(["--fixtures"], root);
    expect([run.exits, spawn.mock.calls.length]).toEqual([[1], 0]);
  });
});

describe("createDevCommand — passthrough it refuses", () => {
  const refused: { name: string; argv: string[]; expected: string }[] = [
    {
      name: "an --env-file",
      argv: ["--", "--env-file", ".dev.vars"],
      expected: "Error: `--env-file` is forge cf dev's own: it passes an empty one, so no file beside the config supplies a value",
    },
    {
      name: "an --env-file=",
      argv: ["--", "--env-file=.env"],
      expected: "Error: `--env-file` is forge cf dev's own: it passes an empty one, so no file beside the config supplies a value",
    },
    {
      name: "a --var naming a root's slot",
      argv: ["--", "--var", `APP_KEY_A:${PASSTHROUGH_VALUE}`],
      expected: "Error: `--var` names APP_KEY_A, which the secrets declaration supplies — drop it from the passthrough",
    },
    {
      name: "a --var naming a provided secret",
      argv: ["--", `--var=TURNSTILE_SECRET_KEY:${PASSTHROUGH_VALUE}`],
      expected: "Error: `--var` names TURNSTILE_SECRET_KEY, which the secrets declaration supplies — drop it from the passthrough",
    },
    {
      name: "a --var naming a selector",
      argv: ["--", "--var", "APP_KEY_ACTIVE:B"],
      expected: "Error: `--var` names APP_KEY_ACTIVE, which the secrets declaration supplies — drop it from the passthrough",
    },
    {
      name: "each declared name among several --var values",
      argv: ["--", "--var", "MODE:x", `APP_KEY_B:${PASSTHROUGH_VALUE}`, "APP_KEY_ACTIVE:A"],
      expected: "Error: `--var` names APP_KEY_B, APP_KEY_ACTIVE, which the secrets declaration supplies — drop it from the passthrough",
    },
  ];

  for (const { name, argv, expected } of refused) {
    it(`refuses ${name}, before touching .forge/secrets or spawning, and echoes no value`, async () => {
      const root = securedApp(READY_CONFIG, { provided: null });
      const run = await runDev(argv, root);
      expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".forge")), printedOf(run, [PASSTHROUGH_VALUE])]).toEqual([
        [1],
        [expected],
        0,
        false,
        [],
      ]);
    });
  }

  it("refuses a passthrough --env-file even for an app that declares no secret", async () => {
    const run = await runDev(["--", "--env-file", ".env"]);
    expect([run.exits, spawn.mock.calls.length]).toEqual([[1], 0]);
  });
});
