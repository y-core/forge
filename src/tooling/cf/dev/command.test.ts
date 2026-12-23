import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome } from "../../cli/types";
import { gitWorkTree } from "../../cli/worktree.fixture";
import { readTerminalWidth } from "../../term/terminal";
import { assessLocalSecrets, renderSecretStatus } from "../secrets/status";
import type { SecretStatusReport, SecretStatusRow } from "../secrets/types";
import type { WranglerConfig } from "../types";
import { buildDevProfile, createDevCommand } from "./command";
import { FORGE_DEV_DEFINE_ARG } from "./conditions";
import { DEFAULTS } from "./settings";
import type { StateLockDeps, StateLockHolder } from "./types";

class ExitSignal extends Error {}

const spawn = mock((_cmd: string, _args: string[], _opts: SpawnOptions): SpawnOutcome => ({ status: 0 }));

const ambient = process.env.WRANGLER_BUILD_CONDITIONS;

const undeclaredApp = mkdtempSync(join(tmpdir(), "forge-dev-command-"));
writeFileSync(join(undeclaredApp, "wrangler.jsonc"), '{ "name": "dev-fixture" }\n', "utf-8");
const EMPTY_ENV = ["--env-file", join(undeclaredApp, ".forge", "empty.env")];

afterAll(() => rmSync(undeclaredApp, { recursive: true, force: true }));

beforeEach(() => {
  spawn.mockClear();
  spawn.mockImplementation(() => ({ status: 0 }));
  delete process.env.WRANGLER_BUILD_CONDITIONS;
});

afterEach(() => {
  if (ambient === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
  else process.env.WRANGLER_BUILD_CONDITIONS = ambient;
});

const IDLE_LOCK: StateLockDeps = { heartbeat: () => () => {}, trapSignals: () => () => {} };

async function runDev(
  argv: string[],
  cwd = undeclaredApp,
  lock: StateLockDeps = IDLE_LOCK,
  onExit: (code: number) => void = () => {},
): Promise<{ exits: number[]; err: string[]; out: string[] }> {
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
      if (!exited) {
        onExit(code);
        exits.push(code);
      }
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createDevCommand(spawn, cwd, lock), argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, err, out };
}

const devTail = (root: string, port = 8787): string[] => [
  `--config=${join(root, "wrangler.jsonc")}`,
  "--env=dev",
  "--ip=127.0.0.1",
  `--port=${port}`,
  "--local-protocol=https",
  "--live-reload=true",
  "--show-interactive-dev-session=true",
  `--persist-to=${join(root, ".wrangler", "state")}`,
  `--var=SITE_ORIGIN:https://127.0.0.1:${port}`,
];

const testsTail = (root: string): string[] => [
  `--config=${join(root, "wrangler.jsonc")}`,
  "--env=test",
  "--ip=127.0.0.1",
  "--port=8788",
  "--local-protocol=https",
  "--live-reload=false",
  "--show-interactive-dev-session=false",
  `--persist-to=${join(root, ".wrangler", "test-state")}`,
  "--var=SITE_ORIGIN:https://127.0.0.1:8788",
];

function settings(root: string, value: unknown): void {
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(join(root, ".forge", "settings.json"), typeof value === "string" ? value : JSON.stringify(value));
}

function spawned(): { cmd: string; args: string[]; opts: SpawnOptions } {
  const call = spawn.mock.calls[0];
  if (call === undefined) throw new Error("wrangler was never spawned");
  return { cmd: call[0], args: call[1], opts: call[2] };
}

describe("createDevCommand — the child process", () => {
  it("runs wrangler with inherited stdio", async () => {
    await runDev([]);
    expect(spawn.mock.calls.map(([cmd, , opts]) => [cmd, opts.stdio])).toEqual([["wrangler", "inherit"]]);
  });

  it("passes `dev` and the `__FORGE_DEV__` define ahead of anything else", async () => {
    await runDev([]);
    expect(spawned().args).toEqual(["dev", "--define", "__FORGE_DEV__:true", ...EMPTY_ENV, ...devTail(undeclaredApp)]);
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

describe("createDevCommand — the profiles", () => {
  it("serves the dev profile on a plain run", async () => {
    const { exits } = await runDev([]);
    expect([exits, spawned().args.slice(5)]).toEqual([[], devTail(undeclaredApp)]);
  });

  it("serves the tests profile under --tests", async () => {
    const root = plainApp(TEST_ENV);
    const { exits } = await runDev(["--tests"], root);
    expect([exits, spawned().args.slice(5)]).toEqual([[], testsTail(root)]);
  });

  it("gives the child SITE_ORIGIN as the served origin over a shell value", async () => {
    const before = process.env.SITE_ORIGIN;
    process.env.SITE_ORIGIN = "https://shell.test";
    try {
      await runDev([]);
      expect(spawned().opts.env.SITE_ORIGIN).toBe("https://127.0.0.1:8787");
    } finally {
      if (before === undefined) delete process.env.SITE_ORIGIN;
      else process.env.SITE_ORIGIN = before;
    }
  });

  it("passes the served origin as the last --var over a SITE_ORIGIN in the config's vars", async () => {
    const root = plainApp({ vars: { SITE_ORIGIN: "https://config.test" } });
    await runDev([], root);
    expect([spawned().args.at(-1), spawned().opts.env.SITE_ORIGIN]).toEqual(["--var=SITE_ORIGIN:https://127.0.0.1:8787", "https://127.0.0.1:8787"]);
  });

  const PROTOCOL_REFUSAL =
    'Error: the wrangler config\'s `dev.local_protocol` must be `"https"`: forge cf dev serves only https, and devctl dials the scheme the block names';

  for (const dev of [
    { ip: "0.0.0.0", port: 8787, local_protocol: "http" },
    { ip: "0.0.0.0", port: 8787 },
  ]) {
    it(`refuses a \`dev\` block ${JSON.stringify(dev)}, which devctl would dial over http, spawning nothing`, async () => {
      const run = await runDev([], plainApp({ dev }));
      expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], [PROTOCOL_REFUSAL], 0]);
    });
  }

  it("refuses an http `dev` block under --tests too", async () => {
    const run = await runDev(["--tests"], plainApp({ ...TEST_ENV, dev: { local_protocol: "http" } }));
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], [PROTOCOL_REFUSAL], 0]);
  });

  it("serves the `dev` block's ip and port, as wrangler and devctl read them", async () => {
    const root = plainApp({ dev: { ip: "0.0.0.0", port: 9000, local_protocol: "https" } });
    const { exits } = await runDev([], root);
    expect([exits, spawned().args.filter((arg) => /^--(ip|port|local-protocol|var)=/.test(arg))]).toEqual([
      [],
      ["--ip=0.0.0.0", "--port=9000", "--local-protocol=https", "--var=SITE_ORIGIN:https://127.0.0.1:9000"],
    ]);
  });

  it("serves forge's default address with no `dev` block", async () => {
    const root = plainApp();
    await runDev([], root);
    expect(spawned().args.slice(5)).toEqual(devTail(root));
  });

  it("serves --tests on its own address under a `dev` block", async () => {
    const root = plainApp({ ...TEST_ENV, dev: { ip: "0.0.0.0", port: 9000, local_protocol: "https" } });
    await runDev(["--tests"], root);
    expect(spawned().args.slice(5)).toEqual(testsTail(root));
  });
});

describe("createDevCommand — the flags it takes", () => {
  it("refuses wrangler flags after `--` as arguments, spawning nothing", async () => {
    const { exits, err } = await runDev(["--", "--port", "8788"]);
    expect([exits, err, spawn.mock.calls.length]).toEqual([[1], ['Error: Command "dev" takes no arguments, got 2'], 0]);
  });

  it("refuses a `--help` after `--` as an argument, printing no help and spawning nothing", async () => {
    const { exits, out, err } = await runDev(["--", "--help"]);
    expect([exits, out, err, spawn.mock.calls.length]).toEqual([[1], [], ['Error: Command "dev" takes no arguments, got 1'], 0]);
  });

  it("refuses a positional, spawning nothing", async () => {
    const { exits, err } = await runDev(["src/index.ts"]);
    expect([exits, err, spawn.mock.calls.length]).toEqual([[1], ['Error: Command "dev" takes no arguments, got 1'], 0]);
  });

  const unknown = [
    "--env dev",
    "--with x",
    "--fixtures",
    "--var A:1",
    "--env-file x",
    "--config x",
    "-c x",
    "--live-reload",
    "--persist-to x",
    "--inspector-port 1",
  ];
  for (const argv of unknown) {
    it(`refuses \`${argv}\`, spawning nothing`, async () => {
      const flag = argv.split(" ")[0] ?? "";
      const { exits, err } = await runDev(argv.split(" "));
      expect([exits, err.length, err[0]?.startsWith(`Error: Unknown flag: ${flag}.`), spawn.mock.calls.length]).toEqual([[1], 1, true, 0]);
    });
  }

  it("refuses arguments after `--` under --tests, spawning nothing and clearing nothing", async () => {
    const root = plainApp();
    plantState(root, ".wrangler/test-state");
    const { exits, err } = await runDev(["--tests", "--", "--var", "A:1"], root);
    expect([exits, err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "test-state", "marker"))]).toEqual([
      [1],
      ['Error: Command "dev" takes no arguments, got 2'],
      0,
      true,
    ]);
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
  it("says the define reaches only the app's Worker, and names both profiles' origins", () => {
    const { description } = createDevCommand(spawn);
    expect([
      description.includes("the define reaches only the app's Worker, never a `with` one"),
      description.includes("https://127.0.0.1:8787"),
      description.includes("https://127.0.0.1:8788"),
      description.includes("refusing while another --tests run holds it"),
    ]).toEqual([true, true, true, true]);
  });

  it("takes no arguments and declares only --tests, --secrets, --ip, --port and --origin", () => {
    const dev = createDevCommand(spawn);
    expect([dev.name, dev.args, Object.keys(dev.flags)]).toEqual(["dev", { kind: "none" }, ["tests", "secrets", "ip", "port", "origin"]]);
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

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

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: {
    kind: "provided",
    source: "the Turnstile widget's settings page",
    schema: v.pipe(v.string(), v.minLength(1)),
    host: "challenges.cloudflare.com",
  },
});
`;

const optionalDeclaration = DECLARATION.replace(
  "});\n",
  '  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },\n});\n',
);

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

const TESTED_CONFIG = { ...READY_CONFIG, env: { test: { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars } } };

const TEST_ENV = { env: { test: {} } };

const UNDECLARED_TEST_ENV =
  "Error: `forge cf dev --tests` serves `env.test`, which the wrangler config does not declare: declare `env.test` with the bindings and `vars` a test run needs, each root's selector among them, and a `secrets.required` listing every declared secret, the optional ones included";

const secured: string[] = [];

afterEach(() => {
  for (const root of secured.splice(0)) {
    const secrets = join(root, ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

function securedApp(config: object = READY_CONFIG, options: { provided?: Record<string, string> | null; declaration?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-dev-secured-"));
  secured.push(root);
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config), "utf-8");
  writeFileSync(join(root, "src", "app", "secrets.ts"), options.declaration ?? DECLARATION, "utf-8");
  writeFileSync(
    join(root, "src", "app", "secrets.fixtures.ts"),
    `export const fixtures = ${JSON.stringify({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B, TURNSTILE_SECRET_KEY: FIXTURE_TURNSTILE })};\n`,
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

function plainApp(extra: object = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-dev-plain-"));
  secured.push(root);
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify({ name: "dev-fixture", ...extra }), "utf-8");
  return root;
}

function plantState(root: string, dir: string): void {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, "marker"), "state");
}

const generatedOf = (root: string): Record<string, string> =>
  JSON.parse(readFileSync(join(root, ".forge", "secrets", "generated.json"), "utf-8")) as Record<string, string>;

const modeOf = (path: string): number => statSync(path).mode & 0o777;

function printedOf(run: { out: string[]; err: string[] }, values: readonly string[]): string[] {
  const printed = [...run.out, ...run.err].join("\n");
  return values.filter((value) => value !== "" && printed.includes(value));
}

function report(root: string): SecretStatusReport {
  return assessLocalSecrets({
    configPath: join(root, "wrangler.jsonc"),
    definitions: DEFINITIONS,
    config: READY_CONFIG as WranglerConfig,
    served: { required: new Set(READY_CONFIG.secrets.required), local: false },
  });
}

function statusReport(root: string): string {
  return renderSecretStatus(report(root), { width: readTerminalWidth() });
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

  it("refuses a malformed generated.json with the status report, leaving it untouched and quoting none of it", async () => {
    const root = securedApp();
    const path = join(root, ".forge", "secrets", "generated.json");
    const content = `{"APP_KEY_A": "${STALE}",`;
    plant(path, content);
    const run = await runDev([], root);
    expect([run.exits, run.out, run.err, readFileSync(path, "utf-8"), printedOf(run, [STALE]), spawn.mock.calls.length]).toEqual([
      [1],
      [],
      [statusReport(root)],
      content,
      [],
      0,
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

  it("generates beside the config in the directory it runs from", async () => {
    const root = securedApp();
    const run = await runDev([], root);
    expect([
      run.exits,
      existsSync(join(root, ".forge", "secrets", "generated.json")),
      existsSync(join(undeclaredApp, ".forge", "secrets")),
    ]).toEqual([[], true, false]);
  });
});

describe("createDevCommand — the wrangler command it starts", () => {
  it("passes an empty --env-file beside the config and no --var but SITE_ORIGIN", async () => {
    const root = securedApp();
    await runDev([], root);
    const envFile = join(root, ".forge", "empty.env");
    expect([spawned().args, readFileSync(envFile, "utf-8")]).toEqual([
      ["dev", "--define", "__FORGE_DEV__:true", "--env-file", envFile, ...devTail(root)],
      "",
    ]);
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
});

describe("createDevCommand — an optional provided secret", () => {
  it("starts without a local value for it, leaving it out of the child's env even where the shell sets it", async () => {
    const root = securedApp(READY_CONFIG, { declaration: optionalDeclaration });
    process.env.ADMIN_APPROVAL_CODE = SHELL_VALUE;
    try {
      const run = await runDev([], root);
      const { env } = spawned().opts;
      expect([run.exits, env.TURNSTILE_SECRET_KEY, "ADMIN_APPROVAL_CODE" in env]).toEqual([[], TURNSTILE, false]);
    } finally {
      delete process.env.ADMIN_APPROVAL_CODE;
    }
  });

  it("passes a local value for it when one is set and env.dev lists it", async () => {
    const code = "c".repeat(32);
    const required = [...READY_CONFIG.secrets.required, "ADMIN_APPROVAL_CODE"];
    const config = { ...READY_CONFIG, env: { dev: { secrets: { required }, vars: READY_CONFIG.vars } } };
    const root = securedApp(config, { declaration: optionalDeclaration, provided: { TURNSTILE_SECRET_KEY: TURNSTILE, ADMIN_APPROVAL_CODE: code } });
    const run = await runDev([], root);
    expect([run.exits, spawned().opts.env.ADMIN_APPROVAL_CODE, spawned().args.join("\n").includes(code)]).toEqual([[], code, false]);
  });

  const OPTIONAL_DEFINITIONS: SecretDefinitions = {
    ...DEFINITIONS,
    ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
  };
  const STAGED = { ...READY_CONFIG, env: { staging: { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars } } };

  it("refuses an env.dev that leaves it out of secrets.required, naming it and the fix, before touching .forge/secrets or spawning", async () => {
    const config = { ...READY_CONFIG, env: { dev: { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars } } };
    const root = securedApp(config, {
      declaration: optionalDeclaration,
      provided: { TURNSTILE_SECRET_KEY: TURNSTILE, ADMIN_APPROVAL_CODE: "c".repeat(32) },
    });
    const provided = join(root, ".forge", "secrets", "provided.json");
    const before = readFileSync(provided, "utf-8");
    const run = await runDev([], root);
    expect([
      run.exits,
      run.err,
      spawn.mock.calls.length,
      readFileSync(provided, "utf-8"),
      existsSync(join(root, ".forge", "secrets", "generated.json")),
    ]).toEqual([
      [1],
      [
        "Error: `env.dev` does not list the declared secret `ADMIN_APPROVAL_CODE` in `secrets.required`: add `ADMIN_APPROVAL_CODE` to `env.dev`'s `secrets.required`; or run `forge cf sync --commit`, which writes `secrets.required` into the config and also reconciles the Cloudflare account",
      ],
      0,
      before,
      false,
    ]);
  });

  it("refuses a value set for it while .forge/settings.json serves a deployed block, with the status report showing it unbound and no value", async () => {
    const code = "c".repeat(32);
    const root = securedApp(STAGED, { declaration: optionalDeclaration, provided: { TURNSTILE_SECRET_KEY: TURNSTILE, ADMIN_APPROVAL_CODE: code } });
    settings(root, { dev: { env: "staging" } });
    const run = await runDev([], root);
    const served = assessLocalSecrets({
      configPath: join(root, "wrangler.jsonc"),
      definitions: OPTIONAL_DEFINITIONS,
      config: STAGED as WranglerConfig,
      served: { required: new Set(READY_CONFIG.secrets.required), local: false },
    });
    expect([
      run.exits,
      run.err,
      served.rows.find((row) => row.name === "ADMIN_APPROVAL_CODE"),
      printedOf(run, [code]),
      spawn.mock.calls.length,
    ]).toEqual([
      [1],
      [renderSecretStatus(served, { width: readTerminalWidth() })],
      {
        name: "ADMIN_APPROVAL_CODE",
        kind: "provided",
        root: null,
        state: "unbound",
        next: [
          "`forge cf dev` serves a block a deploy reads, whose `secrets.required` lists no optional secret: serve `env.dev` (declare it, or set `dev.env` in .forge/settings.json), or remove it from .forge/secrets/provided.json",
        ],
      },
      [],
      0,
    ]);
  });

  it("starts while .forge/settings.json serves a deployed block and no value is set for it", async () => {
    const root = securedApp(STAGED, { declaration: optionalDeclaration });
    settings(root, { dev: { env: "staging" } });
    const run = await runDev([], root);
    expect([run.exits, spawned().args.includes("--env=staging"), "ADMIN_APPROVAL_CODE" in spawned().opts.env]).toEqual([[], true, false]);
  });

  it("starts under --tests with no fixture for it", async () => {
    const required = [...READY_CONFIG.secrets.required, "ADMIN_APPROVAL_CODE"];
    const config = { ...READY_CONFIG, env: { test: { secrets: { required }, vars: READY_CONFIG.vars } } };
    const root = securedApp(config, { declaration: optionalDeclaration });
    const run = await runDev(["--tests"], root);
    expect([run.exits, "ADMIN_APPROVAL_CODE" in spawned().opts.env]).toEqual([[], false]);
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

  it("under --tests starts beside a .dev.vars, and none of its values reaches the child", async () => {
    const root = securedApp(TESTED_CONFIG);
    writeFileSync(join(root, ".dev.vars"), `APP_KEY_A=${STALE}\nTURNSTILE_SECRET_KEY=${DEV_VARS_VALUE}\nFROM_DEV_VARS=${DEV_VARS_VALUE}\n`);
    await runDev(["--tests"], root);
    const { args, opts } = spawned();
    expect([
      args.slice(3),
      Object.values(opts.env).filter((value) => value === STALE || value === DEV_VARS_VALUE),
      "FROM_DEV_VARS" in opts.env,
    ]).toEqual([["--env-file", join(root, ".forge", "empty.env"), ...testsTail(root)], [], false]);
  });
});

describe("createDevCommand — the wrangler config disagrees with the declaration", () => {
  const SYNC_FIX = "or run `forge cf sync --commit`, which writes `secrets.required` into the config and also reconciles the Cloudflare account";
  const synced = (line: string): string => `${line}; ${SYNC_FIX}`;
  const drifts: { name: string; config: object; served?: object; expected: string[] }[] = [
    {
      name: "a slot missing from secrets.required",
      config: { ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "TURNSTILE_SECRET_KEY"] } },
      expected: [
        synced(
          "the top level does not list `APP_KEY_B`, a slot of the key root `APP_KEY`, in `secrets.required`: add `APP_KEY_B` to the top level's `secrets.required`",
        ),
      ],
    },
    {
      name: "a provided secret missing from secrets.required",
      config: { ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "APP_KEY_B"] } },
      expected: [
        synced(
          "the top level does not list the declared secret `TURNSTILE_SECRET_KEY` in `secrets.required`: add `TURNSTILE_SECRET_KEY` to the top level's `secrets.required`",
        ),
      ],
    },
    {
      name: "an undeclared name in secrets.required",
      config: { ...READY_CONFIG, secrets: { required: [...READY_CONFIG.secrets.required, "OLD_KEY"] } },
      expected: [
        synced(
          "the top level lists `OLD_KEY` in `secrets.required`, which the secrets declaration does not declare: remove `OLD_KEY` from the top level's `secrets.required`, or declare it",
        ),
      ],
    },
    {
      name: "no secrets block",
      config: { name: "secured", vars: { APP_KEY_ACTIVE: "A" } },
      expected: [
        synced(
          "the top level has no `secrets` block — wrangler does not inherit one into an environment: give the top level a `secrets` block whose `required` lists every declared secret not marked optional",
        ),
      ],
    },
    {
      name: "a missing selector",
      config: { ...READY_CONFIG, vars: { MODE: "dev" } },
      expected: ['the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B": set the top level\'s var `APP_KEY_ACTIVE` to "A" or "B"'],
    },
    {
      name: "a selector that is neither A nor B",
      config: { ...READY_CONFIG, vars: { APP_KEY_ACTIVE: "C" } },
      expected: ['the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B": set the top level\'s var `APP_KEY_ACTIVE` to "A" or "B"'],
    },
    {
      name: "a declared name in vars",
      config: { ...READY_CONFIG, vars: { APP_KEY_ACTIVE: "A", TURNSTILE_SECRET_KEY: PASSTHROUGH_VALUE } },
      expected: [
        "the top level declares `TURNSTILE_SECRET_KEY` in `vars`, which Cloudflare would write over the secret of that name: remove `TURNSTILE_SECRET_KEY` from the top level's `vars`: Cloudflare deletes a secret when a var takes its name",
      ],
    },
    {
      name: "drift in the environment being served",
      config: { ...READY_CONFIG, env: { staging: { secrets: { required: ["APP_KEY_A", "APP_KEY_B"] }, vars: { APP_KEY_ACTIVE: "B" } } } },
      served: { dev: { env: "staging" } },
      expected: [
        synced(
          "`env.staging` does not list the declared secret `TURNSTILE_SECRET_KEY` in `secrets.required`: add `TURNSTILE_SECRET_KEY` to `env.staging`'s `secrets.required`",
        ),
      ],
    },
  ];

  for (const { name, config, served, expected } of drifts) {
    it(`refuses ${name}, naming the key and the fix, before touching .forge/secrets or spawning`, async () => {
      const root = securedApp(config, { provided: null });
      if (served !== undefined) settings(root, served);
      const run = await runDev([], root);
      expect([
        run.exits,
        run.err,
        spawn.mock.calls.length,
        [existsSync(join(root, ".forge", "secrets")), existsSync(join(root, ".forge", "empty.env"))],
        printedOf(run, [PASSTHROUGH_VALUE]),
      ]).toEqual([[1], [`Error: ${expected.join("\n")}`], 0, [false, false], []]);
    });
  }

  it("refuses top-level drift under the default env when the config states no env block, which wrangler then serves from the top level", async () => {
    const root = securedApp({ ...READY_CONFIG, secrets: { required: ["APP_KEY_A", "TURNSTILE_SECRET_KEY"] } });
    const run = await runDev([], root);
    expect([
      run.exits,
      spawn.mock.calls.length,
      run.err.length,
      /`APP_KEY_B`/.test(run.err[0] ?? ""),
      /forge cf sync --commit/.test(run.err[0] ?? ""),
    ]).toEqual([[1], 0, 1, true, true]);
  });

  it("starts when only an environment it does not serve drifts", async () => {
    const root = securedApp({
      ...READY_CONFIG,
      env: {
        dev: { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars },
        staging: { secrets: { required: [] }, vars: { APP_KEY_ACTIVE: "A" } },
      },
    });
    expect([(await runDev([], root)).exits, spawn.mock.calls.map((call) => call[1])]).toEqual([
      [],
      [["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env"), ...devTail(root)]],
    ]);
  });

  it("refuses a settings env the config's env block does not declare", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { staging: READY_CONFIG } });
    settings(root, { dev: { env: "prod" } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [
        "Error: `prod` is not an environment the wrangler config declares — declare `env.prod`, or name one it declares as `dev.env` in .forge/settings.json",
      ],
      0,
    ]);
  });

  it("refuses the default env `dev` when the config's env block does not declare it, naming `dev.env`", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { staging: READY_CONFIG } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [
        "Error: `dev` is not an environment the wrangler config declares — declare `env.dev`, or name one it declares as `dev.env` in .forge/settings.json",
      ],
      0,
    ]);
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

describe("createDevCommand — a secrets file git could commit", () => {
  const UNIGNORED_NEXT = ["add `.forge/` to .gitignore: git would commit this file"];

  it("refuses in a work tree that does not ignore `.forge/`, with the status report, generating nothing and spawning nothing", async () => {
    const root = securedApp();
    gitWorkTree(root, { ignore: "node_modules/\n" });
    const run = await runDev([], root);
    expect([
      run.exits,
      run.out,
      run.err,
      spawn.mock.calls.length,
      existsSync(join(root, ".forge", "secrets", "generated.json")),
      printedOf(run, [TURNSTILE]),
    ]).toEqual([[1], [], [statusReport(root)], 0, false, []]);
    expect([reportRow(root, ".forge/secrets/generated.json"), reportRow(root, ".forge/secrets/provided.json")]).toEqual([
      { name: ".forge/secrets/generated.json", kind: "file", root: null, state: "unignored", next: UNIGNORED_NEXT },
      { name: ".forge/secrets/provided.json", kind: "file", root: null, state: "unignored", next: UNIGNORED_NEXT },
    ]);
  });

  it("refuses while git tracks provided.json, with the status report naming it tracked, spawning nothing", async () => {
    const root = securedApp();
    gitWorkTree(root, { ignore: ".forge/\n", track: [".forge/secrets/provided.json"] });
    const run = await runDev([], root);
    expect([
      run.exits,
      run.err,
      spawn.mock.calls.length,
      existsSync(join(root, ".forge", "secrets", "generated.json")),
      printedOf(run, [TURNSTILE]),
    ]).toEqual([[1], [statusReport(root)], 0, false, []]);
    expect(reportRow(root, ".forge/secrets/provided.json")?.state).toBe("tracked");
  });

  it("generates the slots and starts wrangler in a work tree that ignores `.forge/`", async () => {
    const root = securedApp();
    gitWorkTree(root, { ignore: ".forge/\n" });
    const run = await runDev([], root);
    expect([run.exits, run.out, spawn.mock.calls.map((call) => call[1]), Object.keys(generatedOf(root))]).toEqual([
      [],
      ["generated APP_KEY_A, APP_KEY_B into .forge/secrets/generated.json"],
      [["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env"), ...devTail(root)]],
      ["APP_KEY_A", "APP_KEY_B"],
    ]);
  });
});

describe("createDevCommand — --tests", () => {
  it("passes the committed fixtures, no selector, and an empty --env-file", async () => {
    const root = securedApp(TESTED_CONFIG);
    const run = await runDev(["--tests"], root);
    const { args, opts } = spawned();
    expect([
      run.exits,
      args,
      [opts.env.APP_KEY_A, opts.env.APP_KEY_B, opts.env.TURNSTILE_SECRET_KEY],
      "APP_KEY_ACTIVE" in opts.env,
      opts.env.WRANGLER_BUILD_CONDITIONS,
    ]).toEqual([
      [],
      ["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env"), ...testsTail(root)],
      [FIXTURE_A, FIXTURE_B, FIXTURE_TURNSTILE],
      false,
      "workerd,worker,browser,forge-dev",
    ]);
  });

  it("creates no .forge/secrets in a clean checkout", async () => {
    const root = securedApp(TESTED_CONFIG, { provided: null });
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.out, existsSync(join(root, ".forge", "secrets"))]).toEqual([[], [], false]);
  });

  it("neither reads nor rewrites the store an earlier run left", async () => {
    const root = securedApp(TESTED_CONFIG);
    const generated = join(root, ".forge", "secrets", "generated.json");
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, OLD_KEY_A: STALE }));
    utimesSync(generated, 1_000, 1_000);
    const before = { content: readFileSync(generated, "utf-8"), mtimeMs: statSync(generated).mtimeMs };
    await runDev(["--tests"], root);
    const values = Object.values(spawned().opts.env);
    expect([
      { content: readFileSync(generated, "utf-8"), mtimeMs: statSync(generated).mtimeMs },
      [KEY_A, KEY_B, STALE, TURNSTILE].filter((value) => values.includes(value)),
    ]).toEqual([before, []]);
  });

  it("refuses a missing fixture, naming the key and no value, and spawns nothing", async () => {
    const root = securedApp(TESTED_CONFIG);
    writeFileSync(
      join(root, "src", "app", "secrets.fixtures.ts"),
      `export const fixtures = ${JSON.stringify({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B })};\n`,
    );
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.err, spawn.mock.calls.length, printedOf(run, [FIXTURE_A, FIXTURE_B])]).toEqual([
      [1],
      ["Error: loadFixtureEnv: the secrets fixtures are incomplete — TURNSTILE_SECRET_KEY: missing"],
      0,
      [],
    ]);
  });

  it("still refuses a wrangler config that disagrees with the declaration", async () => {
    const root = securedApp({ ...TESTED_CONFIG, env: { test: { ...TESTED_CONFIG.env.test, vars: {} } } });
    const run = await runDev(["--tests"], root);
    expect([run.exits, spawn.mock.calls.length]).toEqual([[1], 0]);
  });
});

describe("createDevCommand — env.test under --tests", () => {
  const SYNC_FIX = "or run `forge cf sync --commit`, which writes `secrets.required` into the config and also reconciles the Cloudflare account";
  const READY_BLOCK = { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars };
  const UNREQUIRED_BLOCK = { secrets: { required: [] }, vars: READY_CONFIG.vars };

  it("serves env.test's var with no settings file and passes no --var but SITE_ORIGIN, withholding a shell value of its name", async () => {
    const root = plainApp({ env: { test: { vars: { PHASE: "test" } } } });
    const before = process.env.PHASE;
    process.env.PHASE = "shell";
    try {
      const { exits } = await runDev(["--tests"], root);
      const { args, opts } = spawned();
      expect([
        exits,
        existsSync(join(root, ".forge", "settings.json")),
        args.filter((arg) => arg.startsWith("--env=")),
        args.filter((arg) => arg.startsWith("--var=")),
        "PHASE" in opts.env,
      ]).toEqual([[], false, ["--env=test"], ["--var=SITE_ORIGIN:https://127.0.0.1:8788"], false]);
    } finally {
      if (before === undefined) delete process.env.PHASE;
      else process.env.PHASE = before;
    }
  });

  it("passes --origin as SITE_ORIGIN while serving --port", async () => {
    const root = plainApp(TEST_ENV);
    const { exits } = await runDev(["--tests", "--origin", "https://a.localhost:9001", "--port", "9001"], root);
    expect([exits, spawned().args.filter((arg) => /^--(port|var)=/.test(arg)), spawned().opts.env.SITE_ORIGIN]).toEqual([
      [],
      ["--port=9001", "--var=SITE_ORIGIN:https://a.localhost:9001"],
      "https://a.localhost:9001",
    ]);
  });

  it("refuses a config that declares env.dev but no env.test, spawning nothing and clearing no state", async () => {
    const root = plainApp({ env: { dev: {} } });
    plantState(root, ".wrangler/test-state");
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "test-state", "marker"))]).toEqual([
      [1],
      [UNDECLARED_TEST_ENV],
      0,
      true,
    ]);
  });

  it("refuses a config with no env table rather than serve its top level, which a plain run still serves", async () => {
    const root = plainApp();
    plantState(root, ".wrangler/test-state");
    const tests = await runDev(["--tests"], root);
    const refused = [tests.exits, tests.err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "test-state", "marker"))];
    const plain = await runDev([], root);
    expect([refused, plain.exits, spawned().args.slice(5)]).toEqual([[[1], [UNDECLARED_TEST_ENV], 0, true], [], devTail(root)]);
  });

  const drifts: { name: string; test: object; declaration?: string; expected: string }[] = [
    {
      name: "a declared secret missing from secrets.required",
      test: { secrets: { required: ["APP_KEY_A", "APP_KEY_B"] }, vars: READY_CONFIG.vars },
      expected: `\`env.test\` does not list the declared secret \`TURNSTILE_SECRET_KEY\` in \`secrets.required\`: add \`TURNSTILE_SECRET_KEY\` to \`env.test\`'s \`secrets.required\`; ${SYNC_FIX}`,
    },
    {
      name: "an optional secret missing from secrets.required",
      test: READY_BLOCK,
      declaration: optionalDeclaration,
      expected: `\`env.test\` does not list the declared secret \`ADMIN_APPROVAL_CODE\` in \`secrets.required\`: add \`ADMIN_APPROVAL_CODE\` to \`env.test\`'s \`secrets.required\`; ${SYNC_FIX}`,
    },
    {
      name: "a bad selector",
      test: { secrets: READY_CONFIG.secrets, vars: { APP_KEY_ACTIVE: "C" } },
      expected: '`env.test` does not set the var `APP_KEY_ACTIVE` to "A" or "B": set `env.test`\'s var `APP_KEY_ACTIVE` to "A" or "B"',
    },
    {
      name: "a var shadowing a secret",
      test: { secrets: READY_CONFIG.secrets, vars: { ...READY_CONFIG.vars, TURNSTILE_SECRET_KEY: PASSTHROUGH_VALUE } },
      expected:
        "`env.test` declares `TURNSTILE_SECRET_KEY` in `vars`, which Cloudflare would write over the secret of that name: remove `TURNSTILE_SECRET_KEY` from `env.test`'s `vars`: Cloudflare deletes a secret when a var takes its name",
    },
  ];

  for (const { name, test, declaration, expected } of drifts) {
    it(`refuses ${name} in env.test, naming env.test and the fix, spawning nothing and clearing no state`, async () => {
      const root = securedApp({ ...READY_CONFIG, env: { test } }, { provided: null, ...(declaration === undefined ? {} : { declaration }) });
      plantState(root, ".wrangler/test-state");
      const run = await runDev(["--tests"], root);
      expect([
        run.exits,
        run.err,
        spawn.mock.calls.length,
        existsSync(join(root, ".wrangler", "test-state", "marker")),
        printedOf(run, [PASSTHROUGH_VALUE]),
      ]).toEqual([[1], [`Error: ${expected}`], 0, true, []]);
    });
  }

  it("starts --tests when only env.dev drifts", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { dev: UNREQUIRED_BLOCK, test: READY_BLOCK } });
    const run = await runDev(["--tests"], root);
    expect([run.exits, spawned().args.slice(5)]).toEqual([[], testsTail(root)]);
  });

  it("starts a plain run when only env.test drifts", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { dev: READY_BLOCK, test: UNREQUIRED_BLOCK } });
    const run = await runDev([], root);
    expect([run.exits, spawned().args.slice(5)]).toEqual([[], devTail(root)]);
  });
});

describe("createDevCommand — .forge/settings.json", () => {
  it("serves every override a dev section sets, each as one token", async () => {
    const root = plainApp({ env: { staging: {} }, dev: { ip: "localhost", port: 9001, local_protocol: "https" } });
    settings(root, {
      dev: {
        env: "staging",
        liveReload: false,
        persistTo: ".wrangler/mine",
        with: ["../auth/wrangler.jsonc", "b.jsonc"],
        vars: { FORGE_DEV_ORIGINS: "https://localhost:9001", TURNSTILE_SITE_KEY: "1x00000000000000000000AA" },
      },
    });
    const { exits } = await runDev([], root);
    expect([exits, spawned().args.slice(5), spawned().opts.env.SITE_ORIGIN]).toEqual([
      [],
      [
        `--config=${join(root, "wrangler.jsonc")}`,
        `--config=${resolve(root, "../auth/wrangler.jsonc")}`,
        `--config=${join(root, "b.jsonc")}`,
        "--env=staging",
        "--ip=localhost",
        "--port=9001",
        "--local-protocol=https",
        "--live-reload=false",
        "--show-interactive-dev-session=true",
        `--persist-to=${join(root, ".wrangler", "mine")}`,
        "--var=FORGE_DEV_ORIGINS:https://localhost:9001",
        "--var=TURNSTILE_SITE_KEY:1x00000000000000000000AA",
        "--var=SITE_ORIGIN:https://localhost:9001",
      ],
      "https://localhost:9001",
    ]);
  });

  it("passes a dev section's origin as SITE_ORIGIN while serving on the `dev` block's ip and port", async () => {
    const root = plainApp({ dev: { ip: "0.0.0.0", port: 9001, local_protocol: "https" } });
    settings(root, { dev: { origin: "https://app.devbox.test" } });
    const { exits } = await runDev([], root);
    const args = spawned().args;
    expect([exits, args.filter((arg) => /^--(ip|port|var)=/.test(arg)), spawned().opts.env.SITE_ORIGIN]).toEqual([
      [],
      ["--ip=0.0.0.0", "--port=9001", "--var=SITE_ORIGIN:https://app.devbox.test"],
      "https://app.devbox.test",
    ]);
  });

  it("refuses an origin that is not https, spawning nothing", async () => {
    const root = plainApp();
    settings(root, { dev: { origin: "http://app.devbox.test" } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [
        "Error: `.forge/settings.json` holds settings forge cf dev cannot use:\n  `dev.origin` must be an https origin, with no path, query, fragment or userinfo\nfix them, or delete the file to serve forge's defaults",
      ],
      0,
    ]);
  });

  it("leaves --tests at its defaults under a dev section, and a plain run at its defaults under a tests section", async () => {
    const root = plainApp({ env: { dev: {}, test: {} } });
    settings(root, { dev: { persistTo: ".wrangler/mine", liveReload: false } });
    await runDev(["--tests"], root);
    const tests = spawned().args.slice(5);
    spawn.mockClear();
    settings(root, { tests: { port: 9002, ip: "localhost" } });
    await runDev([], root);
    expect([tests, spawned().args.slice(5)]).toEqual([testsTail(root), devTail(root)]);
  });

  it("passes a var the config's vars hold that is no secret, slot or selector", async () => {
    const root = securedApp();
    settings(root, { dev: { vars: { MODE: "x" } } });
    const { exits } = await runDev([], root);
    expect([exits, spawned().args.at(-2)]).toEqual([[], "--var=MODE:x"]);
  });

  it("passes a var whose value holds a colon as one token", async () => {
    const root = plainApp();
    settings(root, { dev: { vars: { A: "https://x:1" } } });
    await runDev([], root);
    expect(spawned().args.at(-2)).toBe("--var=A:https://x:1");
  });

  it("refuses a port that spells a wrangler flag, spawning nothing", async () => {
    const root = plainApp(TEST_ENV);
    settings(root, { tests: { port: "--inspector-port=1" } });
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [
        "Error: `.forge/settings.json` holds settings forge cf dev cannot use:\n  `tests.port` must be a whole number from 1 to 65535\nfix them, or delete the file to serve forge's defaults",
      ],
      0,
    ]);
  });

  it("refuses a `dev` block's port that spells a wrangler flag, spawning nothing", async () => {
    const run = await runDev([], plainApp({ dev: { port: "--inspector-port=1", local_protocol: "https" } }));
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      ["Error: the wrangler config's `dev.port` must be a whole number from 1 to 65535"],
      0,
    ]);
  });

  for (const key of ["ip", "port"]) {
    it(`refuses \`dev.${key}\` in the file, naming the wrangler config's \`dev\` block`, async () => {
      const root = plainApp();
      settings(root, { dev: { [key]: key === "ip" ? "0.0.0.0" : 8787 } });
      const run = await runDev([], root);
      expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
        [1],
        [
          `Error: \`.forge/settings.json\` holds settings forge cf dev cannot use:\n  \`dev.${key}\` is not a setting: set \`${key}\` in the wrangler config's \`dev\` block, which devctl routes by\nfix them, or delete the file to serve forge's defaults`,
        ],
        0,
      ]);
    });
  }

  const owned = (section: string, names: string): string =>
    `Error: \`.forge/settings.json\` \`${section}.vars\` names ${names}, which forge cf dev sets itself: SITE_ORIGIN to the profile's origin, and each secret, slot and selector from the secrets declaration and the wrangler config`;
  const TESTS_VARS_REFUSAL =
    "`tests.vars` is not a setting: declare each var a test run needs under `env.test.vars` in the wrangler config, where every checkout and CI reads it";
  const TESTS_ENV_REFUSAL =
    "`tests.env` is not a setting: `forge cf dev --tests` serves `env.test` alone, so declare what a test run needs there in the wrangler config";
  const invalid = (issue: string): string =>
    `Error: \`.forge/settings.json\` holds settings forge cf dev cannot use:\n  ${issue}\nfix them, or delete the file to serve forge's defaults`;

  const refused: { name: string; value: unknown; argv?: string[]; expected: string }[] = [
    { name: "a root's slot", value: { dev: { vars: { APP_KEY_A: PASSTHROUGH_VALUE } } }, expected: owned("dev", "APP_KEY_A") },
    {
      name: "a provided secret",
      value: { dev: { vars: { TURNSTILE_SECRET_KEY: PASSTHROUGH_VALUE } } },
      expected: owned("dev", "TURNSTILE_SECRET_KEY"),
    },
    { name: "a selector", value: { dev: { vars: { APP_KEY_ACTIVE: "B" } } }, expected: owned("dev", "APP_KEY_ACTIVE") },
    { name: "SITE_ORIGIN", value: { dev: { vars: { SITE_ORIGIN: PASSTHROUGH_VALUE } } }, expected: owned("dev", "SITE_ORIGIN") },
    {
      name: "each owned name among several vars",
      value: { dev: { vars: { MODE: "x", APP_KEY_B: PASSTHROUGH_VALUE, APP_KEY_ACTIVE: "A" } } },
      expected: owned("dev", "APP_KEY_B, APP_KEY_ACTIVE"),
    },
    {
      name: "a tests var under --tests, naming env.test.vars",
      value: { tests: { vars: { FORGE_DEV_ORIGINS: PASSTHROUGH_VALUE } } },
      argv: ["--tests"],
      expected: invalid(TESTS_VARS_REFUSAL),
    },
    {
      name: "a tests env under --tests, naming env.test",
      value: { tests: { env: "dev" } },
      argv: ["--tests"],
      expected: invalid(TESTS_ENV_REFUSAL),
    },
    {
      name: "a file that is not JSON",
      value: `{ "dev": { "port": "${PASSTHROUGH_VALUE}" `,
      expected: "Error: `.forge/settings.json` cannot be read as JSON: fix it, or delete it to serve forge's defaults",
    },
    {
      name: "a port of the wrong type",
      value: { tests: { port: PASSTHROUGH_VALUE } },
      expected: invalid("`tests.port` must be a whole number from 1 to 65535"),
    },
    {
      name: "a tests state directory that is dev's",
      value: { tests: { persistTo: ".wrangler/state" } },
      expected: invalid("`tests.persistTo` shares a directory with `dev`'s state, which `forge cf dev --tests` clears at start"),
    },
  ];

  for (const { name, value, argv = [], expected } of refused) {
    it(`refuses ${name} before touching .forge/secrets or spawning, and echoes no value`, async () => {
      const root = securedApp(argv.includes("--tests") ? TESTED_CONFIG : READY_CONFIG, { provided: null });
      settings(root, value);
      const run = await runDev(argv, root);
      expect([
        run.exits,
        run.err,
        spawn.mock.calls.length,
        [existsSync(join(root, ".forge", "secrets")), existsSync(join(root, ".forge", "empty.env"))],
        printedOf(run, [PASSTHROUGH_VALUE]),
      ]).toEqual([[1], [expected], 0, [false, false], []]);
    });
  }

  it("judges only the served section's vars, so a dev var does not refuse --tests", async () => {
    const root = securedApp(TESTED_CONFIG);
    settings(root, { dev: { vars: { APP_KEY_A: PASSTHROUGH_VALUE } } });
    const run = await runDev(["--tests"], root);
    expect([run.exits, spawn.mock.calls.map((call) => call[1])]).toEqual([
      [],
      [["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env"), ...testsTail(root)]],
    ]);
  });

  it("refuses a var the served config's secrets.required names, with no declaration", async () => {
    const root = plainApp({ secrets: { required: ["X"] } });
    settings(root, { dev: { vars: { X: "v" } } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], [owned("dev", "X")], 0]);
  });
});

describe("createDevCommand — a required secret with no declaration", () => {
  const NAMES = ["FORGE_TEST_REQUIRED_SECRET", "FORGE_TEST_SHELL_VARIABLE"] as const;
  afterEach(() => {
    for (const name of NAMES) delete process.env[name];
  });

  it("keeps the shell's value of it from wrangler dev, and passes any other shell variable", async () => {
    for (const name of NAMES) process.env[name] = PASSTHROUGH_VALUE;
    const { exits } = await runDev([], plainApp({ secrets: { required: [NAMES[0]] } }));
    expect([exits, ...NAMES.map((name) => spawned().opts.env[name])]).toEqual([[], undefined, PASSTHROUGH_VALUE]);
  });
});

describe("createDevCommand — --ip, --port and --origin", () => {
  const addressOf = (args: string[]): string[] => args.filter((arg) => /^--(ip|port|var)=/.test(arg));

  it("serves --port and --origin over the `dev` block's port, passing the origin as the last --var and in the child's env", async () => {
    const root = plainApp({ dev: { port: 8790, local_protocol: "https" } });
    const { exits } = await runDev(["--port", "9100", "--origin", "https://auth.localhost:9100"], root);
    expect([exits, addressOf(spawned().args), spawned().args.at(-1), spawned().opts.env.SITE_ORIGIN]).toEqual([
      [],
      ["--ip=127.0.0.1", "--port=9100", "--var=SITE_ORIGIN:https://auth.localhost:9100"],
      "--var=SITE_ORIGIN:https://auth.localhost:9100",
      "https://auth.localhost:9100",
    ]);
  });

  it("serves --port on the tests profile under --tests", async () => {
    const root = plainApp(TEST_ENV);
    const { exits } = await runDev(["--tests", "--port", "9200"], root);
    expect([exits, addressOf(spawned().args)]).toEqual([[], ["--ip=127.0.0.1", "--port=9200", "--var=SITE_ORIGIN:https://127.0.0.1:9200"]]);
  });

  it("listens on --ip 0.0.0.0, reporting the loopback origin", async () => {
    const root = plainApp();
    const { exits } = await runDev(["--ip", "0.0.0.0"], root);
    expect([exits, addressOf(spawned().args)]).toEqual([[], ["--ip=0.0.0.0", "--port=8787", "--var=SITE_ORIGIN:https://127.0.0.1:8787"]]);
  });

  it("refuses --port abc naming --port, spawning nothing", async () => {
    const run = await runDev(["--port", "abc"], plainApp());
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([[1], ["Error: `--port` must be a whole number from 1 to 65535"], 0]);
  });

  it("refuses every bad flag in one message, spawning nothing", async () => {
    const run = await runDev(["--ip", "example.com", "--origin", "http://x.test"], plainApp());
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      ["Error: `--ip` must be an IPv4 address or `localhost`\n`--origin` must be an https origin, with no path, query, fragment or userinfo"],
      0,
    ]);
  });

  it("refuses --port 8788 with no settings, naming --port and forge's default, spawning nothing and clearing nothing", async () => {
    const root = plainApp();
    plantState(root, ".wrangler/state");
    plantState(root, ".wrangler/test-state");
    const run = await runDev(["--port", "8788"], root);
    expect([
      run.exits,
      run.err,
      spawn.mock.calls.length,
      existsSync(join(root, ".wrangler", "state", "marker")),
      existsSync(join(root, ".wrangler", "test-state", "marker")),
    ]).toEqual([
      [1],
      [
        "Error: `dev` and `tests` would both serve port 8788 (`dev` from `--port`, `tests` from forge's default): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ],
      0,
      true,
      true,
    ]);
  });

  it("refuses --tests --port 8787 with no settings before clearing the tests state", async () => {
    const root = plainApp(TEST_ENV);
    plantState(root, ".wrangler/test-state");
    const run = await runDev(["--tests", "--port", "8787"], root);
    expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "test-state", "marker"))]).toEqual([
      [1],
      [
        "Error: `dev` and `tests` would both serve port 8787 (`dev` from forge's default, `tests` from `--port`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ],
      0,
      true,
    ]);
  });

  it("refuses a `dev` block whose port takes the tests default, with no flag", async () => {
    const root = plainApp({ dev: { port: 8788, local_protocol: "https" } });
    const run = await runDev([], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [
        "Error: `dev` and `tests` would both serve port 8788 (`dev` from the wrangler config's `dev` block, `tests` from forge's default): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ],
      0,
    ]);
  });

  it("refuses --tests while the file's tests.port is the `dev` block's port, before clearing the tests state", async () => {
    const root = plainApp({ ...TEST_ENV, dev: { ip: "0.0.0.0", port: 9100, local_protocol: "https" } });
    settings(root, { tests: { port: 9100 } });
    plantState(root, ".wrangler/test-state");
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "test-state", "marker"))]).toEqual([
      [1],
      [
        "Error: `dev` and `tests` would both serve port 9100 (`dev` from the wrangler config's `dev` block, `tests` from `.forge/settings.json`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ],
      0,
      true,
    ]);
  });
});

describe("createDevCommand — the tests state directory", () => {
  function recordAtSpawn(root: string, rel: string): boolean[] {
    const seen: boolean[] = [];
    spawn.mockImplementation(() => {
      seen.push(existsSync(join(root, rel)));
      return { status: 0 };
    });
    return seen;
  }

  it("clears .wrangler/test-state before wrangler starts under --tests", async () => {
    const root = plainApp(TEST_ENV);
    plantState(root, ".wrangler/test-state");
    const seen = recordAtSpawn(root, ".wrangler/test-state");
    const { exits } = await runDev(["--tests"], root);
    expect([exits, seen]).toEqual([[], [false]]);
  });

  it("leaves .wrangler/state in place on a plain run", async () => {
    const root = plainApp();
    plantState(root, ".wrangler/state");
    const seen = recordAtSpawn(root, ".wrangler/state/marker");
    await runDev([], root);
    expect(seen).toEqual([true]);
  });

  it("clears the tests persistTo a settings file names, and only it", async () => {
    const root = plainApp(TEST_ENV);
    settings(root, { tests: { persistTo: ".wrangler/mine" } });
    plantState(root, ".wrangler/mine");
    plantState(root, ".wrangler/test-state");
    plantState(root, ".wrangler/state");
    const seen = recordAtSpawn(root, ".wrangler/mine");
    await runDev(["--tests"], root);
    expect([
      seen,
      spawned().args.includes(`--persist-to=${join(root, ".wrangler", "mine")}`),
      existsSync(join(root, ".wrangler", "test-state", "marker")),
      existsSync(join(root, ".wrangler", "state", "marker")),
    ]).toEqual([[false], true, true, true]);
  });

  it("starts with no state directory to clear", async () => {
    const root = plainApp(TEST_ENV);
    const { exits } = await runDev(["--tests"], root);
    expect([exits, spawn.mock.calls.map((call) => call[1])]).toEqual([
      [],
      [["dev", "--define", "__FORGE_DEV__:true", "--env-file", join(root, ".forge", "empty.env"), ...testsTail(root)]],
    ]);
  });

  it("clears nothing on a --tests run refused for a tests var or for drift", async () => {
    const root = securedApp(TESTED_CONFIG, { provided: null });
    settings(root, { tests: { vars: { APP_KEY_A: PASSTHROUGH_VALUE } } });
    plantState(root, ".wrangler/test-state");
    const owned = await runDev(["--tests"], root);
    const drifted = securedApp({ ...TESTED_CONFIG, env: { test: { ...TESTED_CONFIG.env.test, vars: {} } } });
    plantState(drifted, ".wrangler/test-state");
    const drift = await runDev(["--tests"], drifted);
    expect([
      owned.exits,
      drift.exits,
      spawn.mock.calls.length,
      existsSync(join(root, ".wrangler", "test-state", "marker")),
      existsSync(join(drifted, ".wrangler", "test-state", "marker")),
      existsSync(join(root, ".wrangler", "test-state.lock")),
      existsSync(join(drifted, ".wrangler", "test-state.lock")),
    ]).toEqual([[1], [1], 0, true, true, false, false]);
  });

  it("refuses to clear through a symlinked .wrangler, leaving its target alone", async () => {
    const root = plainApp(TEST_ENV);
    const target = mkdtempSync(join(tmpdir(), "forge-dev-linked-state-"));
    secured.push(target);
    plantState(target, "test-state");
    symlinkSync(target, join(root, ".wrangler"));
    const run = await runDev(["--tests"], root);
    expect([
      run.exits,
      run.err,
      spawn.mock.calls.length,
      existsSync(join(target, "test-state", "marker")),
      existsSync(join(target, "test-state.lock")),
    ]).toEqual([
      [1],
      [
        "Error: `.wrangler` is a symbolic link; forge cf dev --tests clears its state directory only at its own path, so replace the link with a directory",
      ],
      0,
      true,
      false,
    ]);
  });

  it("refuses a symlinked .forge holding a valid settings file, spawning nothing", async () => {
    const root = plainApp(TEST_ENV);
    const target = mkdtempSync(join(tmpdir(), "forge-dev-linked-forge-"));
    secured.push(target);
    writeFileSync(join(target, "settings.json"), JSON.stringify({ tests: { port: 9100 } }));
    symlinkSync(target, join(root, ".forge"));
    const run = await runDev(["--tests"], root);
    expect([run.exits, run.err, spawn.mock.calls.length]).toEqual([
      [1],
      [`Error: ${join(root, ".forge")} is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory`],
      0,
    ]);
  });
});

describe("createDevCommand — the tests state lock", () => {
  const nowMs = Date.now();
  const HOLDER: StateLockHolder = { host: "box-a", pidNamespace: "pid:[1]", pid: 4242 };
  const FOREIGN = { ...HOLDER, pid: 9999, port: 8795, origin: "https://127.0.0.1:8795", startedAt: nowMs - 1_000 };
  const lockOf = (root: string): string => join(root, ".wrangler", "test-state.lock");
  const markerOf = (root: string): string => join(root, ".wrangler", "test-state", "marker");
  const ourBody = `${JSON.stringify({ ...HOLDER, port: 8788, origin: "https://127.0.0.1:8788", startedAt: nowMs })}\n`;

  function seams(
    isRunning: boolean,
    order: string[] = [],
  ): {
    lock: StateLockDeps;
    heartbeat: ReturnType<typeof mock>;
    stop: ReturnType<typeof mock>;
    trapSignals: ReturnType<typeof mock>;
    untrap: ReturnType<typeof mock>;
  } {
    const stop = mock(() => {
      order.push("stop");
    });
    const heartbeat = mock((_path: string) => stop);
    const untrap = mock(() => {
      order.push("untrap");
    });
    const trapSignals = mock(() => {
      order.push("trap");
      return untrap;
    });
    return {
      lock: { now: () => nowMs, holder: () => HOLDER, isRunning: () => isRunning, heartbeat, trapSignals },
      heartbeat,
      stop,
      trapSignals,
      untrap,
    };
  }

  function testsApp(foreign: boolean): string {
    const root = plainApp({ env: { dev: {}, test: {} } });
    plantState(root, ".wrangler/test-state");
    if (foreign) writeFileSync(lockOf(root), `${JSON.stringify(FOREIGN)}\n`);
    return root;
  }

  it("holds the lock before clearing, and while wrangler runs", async () => {
    const root = testsApp(false);
    const { lock, heartbeat } = seams(true);
    const seen: unknown[] = [];
    spawn.mockImplementation(() => {
      seen.push(existsSync(lockOf(root)), existsSync(markerOf(root)), readFileSync(lockOf(root), "utf-8"));
      return { status: 0 };
    });
    await runDev(["--tests"], root, lock);
    expect([seen, heartbeat.mock.calls]).toEqual([[true, false, ourBody], [[lockOf(root)]]]);
  });

  it("refuses while another live server holds it, clearing nothing and spawning nothing", async () => {
    const root = testsApp(true);
    const before = readFileSync(lockOf(root), "utf-8");
    const { lock, heartbeat, trapSignals } = seams(true);
    const run = await runDev(["--tests", "--port", "8790"], root, lock);
    expect([
      run.exits,
      run.err,
      spawn.mock.calls.length,
      existsSync(markerOf(root)),
      readFileSync(lockOf(root), "utf-8"),
      heartbeat.mock.calls.length,
      trapSignals.mock.calls.length,
    ]).toEqual([
      [1],
      [
        `Error: \`.wrangler/test-state\` is held by another \`forge cf dev --tests\` (port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${new Date(FOREIGN.startedAt).toISOString()}): stop that server or wait for it to exit, then run again. Its lock, \`.wrangler/test-state.lock\`, is taken over once its process is gone or it goes 20 s without a refresh`,
      ],
      0,
      true,
      before,
      0,
      0,
    ]);
  });

  it("takes over a lock left by a killed server and starts", async () => {
    const root = testsApp(true);
    const { lock } = seams(false);
    const seen: boolean[] = [];
    spawn.mockImplementation(() => {
      seen.push(existsSync(markerOf(root)));
      return { status: 0 };
    });
    const run = await runDev(["--tests"], root, lock);
    expect([run.exits, seen]).toEqual([[], [false]]);
  });

  it("releases on a clean exit", async () => {
    const root = testsApp(false);
    const { lock, stop } = seams(true);
    await runDev(["--tests"], root, lock);
    expect([existsSync(lockOf(root)), stop.mock.calls.length]).toEqual([false, 1]);
  });

  it("releases before exiting with wrangler's non-zero code", async () => {
    const root = testsApp(false);
    const order: string[] = [];
    const { lock, stop } = seams(true, order);
    spawn.mockImplementation(() => {
      order.push("wrangler");
      return { status: 3 };
    });
    const run = await runDev(["--tests"], root, lock, (code) => order.push(`exit ${code}`));
    expect([run.exits, existsSync(lockOf(root)), stop.mock.calls.length, order]).toEqual([
      [3],
      false,
      1,
      ["trap", "wrangler", "stop", "untrap", "exit 3"],
    ]);
  });

  it("releases the lock and lets the signals go before exiting non-zero when a signal ends wrangler", async () => {
    const root = testsApp(false);
    const order: string[] = [];
    const { lock } = seams(true, order);
    const killed = { status: null, signal: "SIGINT" };
    spawn.mockImplementation(() => {
      order.push("wrangler");
      return killed;
    });
    const run = await runDev(["--tests"], root, lock, (code) => order.push(`exit ${code}`));
    expect([run.exits, existsSync(lockOf(root)), order]).toEqual([[1], false, ["trap", "wrangler", "stop", "untrap", "exit 1"]]);
  });

  it("holds the signals off while wrangler runs and lets them go once, however wrangler ends", async () => {
    const endings = [
      { status: 0 },
      { status: 3 },
      { status: null, signal: "SIGTERM" },
      { status: null, error: new Error("spawnSync wrangler ENOENT") },
    ];
    const seen: unknown[] = [];
    for (const ending of endings) {
      const { lock, trapSignals, untrap } = seams(true);
      spawn.mockImplementation(() => {
        seen.push([trapSignals.mock.calls.length, untrap.mock.calls.length]);
        return ending;
      });
      await runDev(["--tests"], testsApp(false), lock);
      seen.push([trapSignals.mock.calls.length, untrap.mock.calls.length]);
    }
    expect(seen).toEqual(
      endings.flatMap(() => [
        [1, 0],
        [1, 1],
      ]),
    );
  });

  it("releases when wrangler cannot be started", async () => {
    const root = testsApp(false);
    const { lock } = seams(true);
    spawn.mockImplementation(() => ({ status: null, error: new Error("spawnSync wrangler ENOENT") }));
    const run = await runDev(["--tests"], root, lock);
    expect([run.exits, run.err, existsSync(lockOf(root))]).toEqual([
      [1],
      ["Error: wrangler could not be started: spawnSync wrangler ENOENT"],
      false,
    ]);
  });

  it("releases when the clear fails, spawning nothing", async () => {
    const root = testsApp(false);
    const locked = join(root, ".wrangler", "test-state", "locked");
    plantState(root, ".wrangler/test-state/locked");
    chmodSync(locked, 0o500);
    const { lock, stop, untrap } = seams(true);
    try {
      const run = await runDev(["--tests"], root, lock);
      expect([
        run.exits,
        run.err.length,
        run.err[0]?.startsWith("Error: EACCES"),
        spawn.mock.calls.length,
        existsSync(lockOf(root)),
        stop.mock.calls.length,
        untrap.mock.calls.length,
      ]).toEqual([[1], 1, true, 0, false, 1, 1]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("keeps a successor's lock when wrangler exits", async () => {
    const root = testsApp(false);
    const successor = `${JSON.stringify({ ...FOREIGN, host: "box-c", port: 9300 })}\n`;
    const { lock, stop } = seams(true);
    spawn.mockImplementation(() => {
      writeFileSync(lockOf(root), successor);
      return { status: 0 };
    });
    const run = await runDev(["--tests"], root, lock);
    expect([run.exits, readFileSync(lockOf(root), "utf-8"), stop.mock.calls.length]).toEqual([[], successor, 1]);
  });

  it("takes the lock beside the tests persistTo a settings file names, and only there", async () => {
    const root = plainApp({ env: { dev: {}, test: {} } });
    settings(root, { tests: { persistTo: ".wrangler/mine" } });
    plantState(root, ".wrangler/mine");
    const foreign = `${JSON.stringify(FOREIGN)}\n`;
    writeFileSync(lockOf(root), foreign);
    const mine = join(root, ".wrangler", "mine.lock");
    const { lock, heartbeat } = seams(true);
    const seen: string[] = [];
    spawn.mockImplementation(() => {
      seen.push(readFileSync(mine, "utf-8"));
      return { status: 0 };
    });
    const run = await runDev(["--tests"], root, lock);
    expect([run.exits, seen, heartbeat.mock.calls, readFileSync(lockOf(root), "utf-8"), existsSync(mine)]).toEqual([
      [],
      [ourBody],
      [[mine]],
      foreign,
      false,
    ]);
  });

  it("refuses while another live server holds the settings file's tests persistTo, naming it and its lock", async () => {
    const root = plainApp({ env: { dev: {}, test: {} } });
    settings(root, { tests: { persistTo: ".wrangler/mine" } });
    plantState(root, ".wrangler/mine");
    writeFileSync(join(root, ".wrangler", "mine.lock"), `${JSON.stringify(FOREIGN)}\n`);
    const { lock } = seams(true);
    const run = await runDev(["--tests"], root, lock);
    expect([run.exits, run.err, spawn.mock.calls.length, existsSync(join(root, ".wrangler", "mine", "marker"))]).toEqual([
      [1],
      [
        `Error: \`.wrangler/mine\` is held by another \`forge cf dev --tests\` (port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${new Date(FOREIGN.startedAt).toISOString()}): stop that server or wait for it to exit, then run again. Its lock, \`.wrangler/mine.lock\`, is taken over once its process is gone or it goes 20 s without a refresh`,
      ],
      0,
      true,
    ]);
  });

  it("takes no lock on a plain run", async () => {
    const root = testsApp(true);
    const before = readFileSync(lockOf(root), "utf-8");
    const { lock, heartbeat, trapSignals } = seams(true);
    const run = await runDev([], root, lock);
    const bare = plainApp();
    await runDev([], bare, lock);
    expect([
      run.exits,
      spawn.mock.calls.map(([cmd]) => cmd),
      readFileSync(lockOf(root), "utf-8"),
      heartbeat.mock.calls.length,
      trapSignals.mock.calls.length,
      existsSync(lockOf(bare)),
    ]).toEqual([[], ["wrangler", "wrangler"], before, 0, 0, false]);
  });
});

describe("buildDevProfile", () => {
  const ENVS = {
    dev: { vars: { AUTH_ISSUER: "https://auth.dev.test", MODE: "dev" } },
    staging: { vars: { AUTH_ISSUER: "https://auth.staging.test" } },
    test: { vars: { AUTH_ISSUER: "https://auth.test.test" } },
  };
  let app = "";

  beforeEach(() => {
    app = mkdtempSync(join(tmpdir(), "forge-dev-profile-"));
    writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "profile-fixture", vars: { TOP: "level" }, env: ENVS }));
  });

  afterEach(() => rmSync(app, { recursive: true, force: true }));

  function writeSettings(body: unknown): void {
    mkdirSync(join(app, ".forge"), { recursive: true });
    writeFileSync(join(app, ".forge", "settings.json"), JSON.stringify(body));
  }

  it("serves env.dev's vars on forge's default address when no settings file exists", async () => {
    expect(await buildDevProfile(app)).toEqual({
      vars: { AUTH_ISSUER: "https://auth.dev.test", MODE: "dev", SITE_ORIGIN: "https://127.0.0.1:8787" },
      ip: "127.0.0.1",
      origin: "https://127.0.0.1:8787",
    });
  });

  it("lays dev.vars over the served environment's vars, and the profile's origin over both as SITE_ORIGIN", async () => {
    writeSettings({ dev: { origin: "https://app.devbox.test", vars: { AUTH_ISSUER: "https://auth.mine.test" } } });
    expect(await buildDevProfile(app)).toEqual({
      vars: { AUTH_ISSUER: "https://auth.mine.test", MODE: "dev", SITE_ORIGIN: "https://app.devbox.test" },
      ip: "127.0.0.1",
      origin: "https://app.devbox.test",
    });
  });

  it("reports the `dev` block's ip and the origin derived from it", async () => {
    writeFileSync(
      join(app, "wrangler.jsonc"),
      JSON.stringify({ name: "profile-fixture", dev: { ip: "0.0.0.0", port: 9000, local_protocol: "https" }, env: ENVS }),
    );
    expect(await buildDevProfile(app)).toEqual({
      vars: { AUTH_ISSUER: "https://auth.dev.test", MODE: "dev", SITE_ORIGIN: "https://127.0.0.1:9000" },
      ip: "0.0.0.0",
      origin: "https://127.0.0.1:9000",
    });
  });

  it("reads the environment dev.env names in place of env.dev", async () => {
    writeSettings({ dev: { env: "staging" } });
    expect((await buildDevProfile(app)).vars).toEqual({ AUTH_ISSUER: "https://auth.staging.test", SITE_ORIGIN: "https://127.0.0.1:8787" });
  });

  it("serves the tests profile on env.test, without dev's vars", async () => {
    writeSettings({ dev: { vars: { AUTH_ISSUER: "https://auth.mine.test" } }, tests: { port: 9100 } });
    expect(await buildDevProfile(app, { profile: "tests" })).toEqual({
      vars: { AUTH_ISSUER: "https://auth.test.test", SITE_ORIGIN: "https://127.0.0.1:9100" },
      ip: "127.0.0.1",
      origin: "https://127.0.0.1:9100",
    });
  });

  it("reads the wrangler config options.config names", async () => {
    writeFileSync(join(app, "other.jsonc"), JSON.stringify({ name: "other", env: { dev: { vars: { AUTH_ISSUER: "https://auth.other.test" } } } }));
    expect((await buildDevProfile(app, { config: "other.jsonc" })).vars["AUTH_ISSUER"]).toBe("https://auth.other.test");
  });

  it("rejects what forge cf dev refuses: an environment the config does not declare, and settings it cannot use", async () => {
    writeSettings({ dev: { env: "nowhere" } });
    await expect(buildDevProfile(app)).rejects.toThrow("`nowhere` is not an environment the wrangler config declares");
    writeSettings({ tests: { ip: "not-an-ip" } });
    await expect(buildDevProfile(app)).rejects.toThrow("`tests.ip` must be an IPv4 address or `localhost`");
  });

  it("rejects a `dev` block forge cf dev refuses", async () => {
    writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "profile-fixture", dev: { local_protocol: "http" }, env: ENVS }));
    await expect(buildDevProfile(app)).rejects.toThrow('the wrangler config\'s `dev.local_protocol` must be `"https"`');
  });

  const ownedRefusal = (names: string): string =>
    `\`.forge/settings.json\` \`dev.vars\` names ${names}, which forge cf dev sets itself: SITE_ORIGIN to the profile's origin, and each secret, slot and selector from the secrets declaration and the wrangler config`;

  it("rejects a dev.vars SITE_ORIGIN, which forge cf dev sets itself", async () => {
    writeSettings({ dev: { vars: { SITE_ORIGIN: "https://elsewhere.test" } } });
    await expect(buildDevProfile(app)).rejects.toThrow(ownedRefusal("SITE_ORIGIN"));
  });

  it("rejects a dev.vars naming a secret, a slot or a selector, as forge cf dev does", async () => {
    const root = securedApp({ ...READY_CONFIG, env: { dev: { secrets: READY_CONFIG.secrets, vars: READY_CONFIG.vars } } });
    mkdirSync(join(root, ".forge"), { recursive: true });
    writeFileSync(
      join(root, ".forge", "settings.json"),
      JSON.stringify({ dev: { vars: { TURNSTILE_SECRET_KEY: PASSTHROUGH_VALUE, APP_KEY_A: PASSTHROUGH_VALUE, APP_KEY_ACTIVE: "B" } } }),
    );
    await expect(buildDevProfile(root)).rejects.toThrow(ownedRefusal("TURNSTILE_SECRET_KEY, APP_KEY_A, APP_KEY_ACTIVE"));
  });
});

describe("forge cf dev --help", () => {
  it("states each profile's default address, port and state directory as the settings defaults hold them", () => {
    const command = createDevCommand();
    const { dev, tests } = DEFAULTS;
    expect([
      command.description.includes(`env ${dev.env} on`),
      command.description.includes(`https://${dev.ip}:${dev.port} where it states none`),
      command.description.includes(`state in ${dev.persistTo})`),
      command.description.includes(`env ${tests.env} on https://${tests.ip}:${tests.port}`),
      command.description.includes(`state in ${tests.persistTo} cleared first`),
      command.flags.tests?.description?.includes(`on port ${tests.port} `),
    ]).toEqual([true, true, true, true, true, true]);
  });
});
