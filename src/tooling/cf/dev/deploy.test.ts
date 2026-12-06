import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome, SpawnSync } from "../../cli/types";
import { ARMED_BANNER, ARMED_MARKER } from "./armed";
import {
  createDeployCommand,
  createPreviewCommand,
  createUploadCommand,
  parseDeployArgs,
  withoutPreviewAlias,
  withoutPreviewFlags,
} from "./deploy";
import { UNARMED_DETAIL } from "./unarmed";

class ExitSignal extends Error {}

const roots: string[] = [];
let root = "";

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** What the faked dry run writes: the modules into `--outdir`, and the metafile's inputs with their bytes. */
interface FakeBundle {
  modules: Record<string, string>;
  inputs: Record<string, number> | null;
  status: number;
}

let bundle: FakeBundle;

/** What wrangler writes for a `deploy --dry-run`, faked: the probe that would run it here is denied. */
function wranglerRun(_cmd: string, args: string[], _opts: SpawnOptions): SpawnOutcome {
  if (!args.includes("--dry-run")) return { status: 0 };
  const outdir = args[args.indexOf("--outdir") + 1] ?? "";
  const metafile = args[args.indexOf("--metafile") + 1] ?? "";
  for (const [path, text] of Object.entries(bundle.modules)) {
    mkdirSync(dirname(join(outdir, path)), { recursive: true });
    writeFileSync(join(outdir, path), text);
  }
  if (bundle.inputs !== null) {
    const inputs = Object.fromEntries(Object.entries(bundle.inputs).map(([input, bytesInOutput]) => [input, { bytesInOutput }]));
    writeFileSync(metafile, JSON.stringify({ inputs: {}, outputs: { [join(outdir, "index.js")]: { inputs } } }));
  }
  return { status: bundle.status };
}

// The injected seam, not `mock.module`: a module mock is process-global and Bun never restores it.
const spawn = mock(wranglerRun);

const ambient = process.env.WRANGLER_BUILD_CONDITIONS;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-cf-deploy-test-"));
  roots.push(root);
  write({ "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts" }), "src/index.ts": "export default {};\n" });
  bundle = { modules: { "index.js": "export default {};\n" }, inputs: { "src/index.ts": 10, "src/x.dev.ts": 0 }, status: 0 };
  spawn.mockClear();
  spawn.mockImplementation(wranglerRun);
  delete process.env.WRANGLER_BUILD_CONDITIONS;
});

afterEach(() => {
  if (ambient === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
  else process.env.WRANGLER_BUILD_CONDITIONS = ambient;
});

async function run(
  argv: string[],
  command = createDeployCommand,
): Promise<{ exits: number[]; outdirAtExit: boolean[]; out: string[]; err: string[] }> {
  const exits: number[] = [];
  const outdirAtExit: boolean[] = [];
  const out: string[] = [];
  const err: string[] = [];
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
        exits.push(code);
        outdirAtExit.push(calls().length > 0 && existsSync(dryRunDir()));
      }
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(command(spawn, root), argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, outdirAtExit, out, err };
}

const calls = (): string[][] => spawn.mock.calls.map((call) => call[1]);
const dryRunDir = (): string => calls()[0]?.[3] ?? "";
const refusal = (n: number, verb = "deploy"): string =>
  `Error: refused to ${verb}: ${n} finding${n === 1 ? "" : "s"} above, so wrangler uploaded nothing`;
const SUMMARY = "nothing armed in the bundle wrangler built from `wrangler.jsonc`";

describe("forge cf deploy — a clean deploy", () => {
  it("dry-runs into a temporary outdir, judges it, then deploys with the same arguments from the Worker's directory", async () => {
    const { exits, out } = await run(["--", "-e", "prod"]);
    const tmp = dryRunDir();
    expect([exits, out, calls(), spawn.mock.calls.map((call) => call[2].cwd), existsSync(tmp)]).toEqual([
      [],
      [SUMMARY],
      [
        ["deploy", "--dry-run", "--outdir", tmp, "--metafile", join(tmp, "bundle-meta.json"), "-e", "prod"],
        ["deploy", "-e", "prod"],
      ],
      [root, root],
      false,
    ]);
  });

  it("judges and stops under --check, deploying nothing", async () => {
    const { exits, out } = await run(["--check", "--", "-e", "prod"]);
    expect([exits, out, calls().length]).toEqual([[], [SUMMARY], 1]);
  });

  it("passes harmless arguments, a clean `.env` and a tree-shaken development module", async () => {
    write({ ".env": "WRANGLER_BUILD_CONDITIONS=workerd\n" });
    const { exits, err } = await run(["--", "--define", "A:1", "--var", "SITE_ORIGIN:x", "--bundle", "--minify"]);
    expect([exits, err, calls().length]).toEqual([[], [], 2]);
  });
});

describe("forge cf upload", () => {
  for (const spelling of [["--preview-alias", "pr-1"], ["--preview-alias=pr-1"]]) {
    it(`dry-runs without \`${spelling.join(" ")}\`, then uploads a version with it`, async () => {
      const { exits } = await run(["--", ...spelling], createUploadCommand);
      expect([exits, calls()[0]?.slice(6), calls()[1]]).toEqual([[], [], ["versions", "upload", ...spelling]]);
    });
  }

  it("refuses as an upload", async () => {
    const { err } = await run(["--", "--define", "__FORGE_DEV__:true"], createUploadCommand);
    expect([err.at(-1), calls().length]).toEqual([refusal(1, "upload"), 0]);
  });
});

const config = (extra: Record<string, unknown>): Record<string, string> => ({
  "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", ...extra }),
});

describe("forge cf preview", () => {
  beforeEach(() => write(config({ previews: {} })));

  it("dry-runs without the flags only `wrangler preview` reads, then creates the preview with every argument", async () => {
    const argv = ["--name", "pr-1", "--worker-name=w", "--json", "--ignore-base-config", "false", "-e", "x"];
    const { exits } = await run(["--", ...argv], createPreviewCommand);
    expect([exits, calls()[0]?.slice(6), calls()[1]]).toEqual([[], ["-e", "x"], ["preview", ...argv]]);
  });

  it("judges and stops under --check", async () => {
    const { exits, out } = await run(["--check"], createPreviewCommand);
    expect([exits, out, calls().length]).toEqual([[], [SUMMARY], 1]);
  });

  it("refuses as a preview, the `previews` block's define included", async () => {
    write(config({ previews: { define: { __FORGE_DEV__: "true" } } }));
    const { err } = await run([], createPreviewCommand);
    expect([err, calls().length]).toEqual([
      ["wrangler.jsonc: `previews.define` sets `__FORGE_DEV__`, which arms every development module", `  ${UNARMED_DETAIL}`, refusal(1, "preview")],
      0,
    ]);
  });

  it("refuses an armed bundle as a preview, with no second spawn", async () => {
    bundle.inputs = { "src/x.dev.ts": 4 };
    const { err } = await run([], createPreviewCommand);
    expect([err.at(-1), calls().length]).toEqual([refusal(1, "preview"), 1]);
  });
});

describe("forge cf preview — the `previews` block it requires", () => {
  const ADD_TOP = '  add a `previews` block, `"previews": {}` at the least, so the preview builds only with settings forge judges';
  const missing = (where = ""): string =>
    `wrangler.jsonc: no \`previews\` block${where}, so \`wrangler preview\` would build with the dashboard's Preview base config, which forge never judges`;
  const cloudflareEnv = process.env.CLOUDFLARE_ENV;

  beforeEach(() => {
    delete process.env.CLOUDFLARE_ENV;
  });
  afterEach(() => {
    if (cloudflareEnv === undefined) delete process.env.CLOUDFLARE_ENV;
    else process.env.CLOUDFLARE_ENV = cloudflareEnv;
  });

  for (const flags of [[], ["--check"]]) {
    it(`refuses a config with none${flags.length > 0 ? " under --check" : ""}, spawning nothing`, async () => {
      const { exits, err } = await run(flags, createPreviewCommand);
      expect([exits, err, calls().length]).toEqual([[1], [missing(), ADD_TOP, `  ${UNARMED_DETAIL}`, refusal(1, "preview")], 0]);
    });
  }

  it("refuses an `-e` environment with none of its own and none at the top level, naming the environment", async () => {
    write(config({ env: { staging: {}, production: { previews: {} } } }));
    const { err } = await run(["--", "-e", "staging"], createPreviewCommand);
    expect([err.slice(0, 2), calls().length]).toEqual([
      [
        missing(" in `env.staging` or at the top level"),
        '  add a `previews` block to `env.staging`, `"previews": {}` at the least, so the preview builds only with settings forge judges',
      ],
      0,
    ]);
  });

  const runs: { name: string; extra: Record<string, unknown>; argv: string[]; cloudflareEnv?: string }[] = [
    { name: "an `-e` environment's own block", extra: { env: { staging: { previews: {} } } }, argv: ["-e", "staging"] },
    { name: "an `--env=` environment's own block", extra: { env: { staging: { previews: {} } } }, argv: ["--env=staging"] },
    { name: "the top-level block an `-e` environment inherits", extra: { previews: {}, env: { staging: {} } }, argv: ["-e", "staging"] },
    {
      name: "the block of the environment `CLOUDFLARE_ENV` selects",
      extra: { env: { staging: { previews: {} } } },
      argv: [],
      cloudflareEnv: "staging",
    },
  ];
  for (const { name, extra, argv, cloudflareEnv: selected } of runs) {
    it(`runs as before with ${name}`, async () => {
      write(config(extra));
      if (selected !== undefined) process.env.CLOUDFLARE_ENV = selected;
      const { exits, err } = await run(["--", ...argv], createPreviewCommand);
      expect([exits, err, calls().length]).toEqual([[], [], 2]);
    });
  }

  it("judges the top level for an `-e` environment the config does not define, as wrangler does", async () => {
    write(config({ env: { staging: { previews: {} } } }));
    const { err } = await run(["--", "-e", "missing"], createPreviewCommand);
    expect([err[0], calls().length]).toEqual([missing(), 0]);
  });

  it("does not require one of `forge cf deploy` or `forge cf upload`", async () => {
    const deployed = await run([]);
    const uploaded = await run([], createUploadCommand);
    expect([deployed.err, uploaded.err, calls().length]).toEqual([[], [], 4]);
  });
});

describe("forge cf deploy — refused before anything is spawned", () => {
  const cases: { name: string; argv: string[]; files?: Record<string, string>; env?: string; lines: string[] }[] = [
    ...["--dry-run", "--dryRun", "--outdir x", "--outfile x", "--metafile"].map((flag) => ({
      name: flag,
      argv: flag.split(" "),
      lines: [
        `\`${flag.split(" ")[0]}\` is forge cf deploy's own: it builds the bundle it judges with it`,
        "  for a build alone run `wrangler deploy --dry-run`",
      ],
    })),
    {
      name: "--cwd x",
      argv: ["--cwd", "x"],
      lines: ["`--cwd` moves wrangler away from the directory forge judges", "  run forge cf deploy from the Worker's directory"],
    },
    ...[["--no-bundle"], ["--bundle", "false"], ["--bundle=false"]].map((argv) => ({
      name: argv.join(" "),
      argv,
      lines: [`\`${argv.join(" ")}\` uploads a file wrangler never bundles, so forge cannot see what it holds`, `  ${UNARMED_DETAIL}`],
    })),
    ...[["--define", "__FORGE_DEV__:true"], ["--define=__FORGE_DEV__:false"], ["--define", "A:1", "__FORGE_DEV__:true"]].map((argv) => ({
      name: argv.join(" "),
      argv,
      lines: ["`--define` sets `__FORGE_DEV__`, which arms every development module", `  ${UNARMED_DETAIL}`],
    })),
    {
      name: "a development alias",
      argv: ["--alias", "x:./src/a.dev.ts"],
      lines: ["`--alias x:./src/a.dev.ts` substitutes a development module", `  ${UNARMED_DETAIL}`],
    },
    {
      name: "a development-only var",
      argv: ["--var", "FORGE_DEV_ORIGINS:x"],
      lines: ["`--var FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`", `  ${UNARMED_DETAIL}`],
    },
    {
      name: "assets under `.forge/`",
      argv: ["--assets", ".forge/p"],
      lines: ["`--assets .forge/p` uploads an armed artifact", `  ${UNARMED_DETAIL}`],
    },
    {
      name: "a marked site",
      argv: ["--site", "public"],
      files: { [`public/${ARMED_MARKER}`]: "" },
      lines: ["`--site public` uploads an armed artifact", `  ${UNARMED_DETAIL}`],
    },
    ...[
      { file: "s.json", text: '{"FORGE_DEV_ORIGINS":"x"}' },
      { file: "s.env", text: "FORGE_DEV_ORIGINS=x\n" },
    ].map(({ file, text }) => ({
      name: `a secrets file ${file}`,
      argv: ["--secrets-file", file],
      files: { [file]: text },
      lines: [`\`--secrets-file ${file}\` uploads the development-only binding \`FORGE_DEV_ORIGINS\``, `  ${UNARMED_DETAIL}`],
    })),
    {
      name: "`forge-dev` in the shell",
      argv: [],
      env: "workerd,forge-dev",
      lines: [
        "`WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, so a deploy from this shell bundles every development module",
        "  `forge cf dev` sets `forge-dev` in its child process only, so an exported variable that carries it is one a deploy inherits",
        "  unset `WRANGLER_BUILD_CONDITIONS`, or drop `forge-dev` from it",
      ],
    },
    {
      name: "`forge-dev` in `.env`",
      argv: [],
      files: { ".env": "A=1\nWRANGLER_BUILD_CONDITIONS=workerd,forge-dev\n" },
      lines: [
        ".env:2: `.env` sets `WRANGLER_BUILD_CONDITIONS` with `forge-dev`, and wrangler loads it into every deploy",
        "  wrangler reads `.env`, `.env.local` and `.env.<env>[.local]`, or each `--env-file`, into its own environment, so a deploy inherits the condition as it would an exported one",
        "  drop `forge-dev` from it",
      ],
    },
    {
      name: "`forge-dev` in an `--env-file`",
      argv: ["--env-file", "conf/x.env"],
      files: { "conf/x.env": "WRANGLER_BUILD_CONDITIONS=forge-dev\n" },
      lines: [
        "conf/x.env:1: `conf/x.env` sets `WRANGLER_BUILD_CONDITIONS` with `forge-dev`, and wrangler loads it into every deploy",
        "  wrangler reads `.env`, `.env.local` and `.env.<env>[.local]`, or each `--env-file`, into its own environment, so a deploy inherits the condition as it would an exported one",
        "  drop `forge-dev` from it",
      ],
    },
    {
      name: "`__FORGE_DEV__` in the config's `define`",
      argv: [],
      files: { "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", define: { __FORGE_DEV__: "true" } }) },
      lines: ["wrangler.jsonc: `define` sets `__FORGE_DEV__`, which arms every development module", `  ${UNARMED_DETAIL}`],
    },
  ];

  for (const { name, argv, files, env, lines } of cases) {
    it(`refuses ${name}`, async () => {
      if (files !== undefined) write(files);
      if (env !== undefined) process.env.WRANGLER_BUILD_CONDITIONS = env;
      const { exits, err } = await run(["--", ...argv]);
      expect([exits, err, calls().length]).toEqual([[1], [...lines, refusal(1)], 0]);
    });
  }
});

describe("forge cf deploy — the config it judges", () => {
  const refused: { name: string; files: Record<string, string>; drop?: boolean; argv?: string[]; lines: string[] }[] = [
    {
      name: "a TOML config alone",
      drop: true,
      files: { "wrangler.toml": 'name = "t"\n' },
      lines: ["`wrangler.toml` is a TOML config, which forge does not read", "  convert it to `wrangler.jsonc`, which every forge command reads"],
    },
    {
      name: "no config",
      drop: true,
      files: {},
      lines: [
        "no `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` here, so there is no deploy config to judge",
        "  run forge cf deploy from the Worker's directory, or name the config with `-- -c <path>`",
      ],
    },
    {
      name: "a redirected config",
      files: { ".wrangler/deploy/config.json": "{}" },
      lines: [
        "`.wrangler/deploy/config.json` redirects wrangler to a config a build tool generated, which forge cf deploy does not judge",
        "  delete it, or deploy the Worker's own config",
      ],
    },
    { name: "a named config that is missing", files: {}, argv: ["-c", "nope.jsonc"], lines: ["`nope.jsonc` not found"] },
  ];

  for (const { name, files, drop, argv, lines } of refused) {
    it(`refuses ${name} with nothing spawned`, async () => {
      if (drop === true) rmSync(join(root, "wrangler.jsonc"));
      write(files);
      const { err } = await run(["--", ...(argv ?? [])]);
      expect([err, calls().length]).toEqual([[...lines, refusal(1)], 0]);
    });
  }

  it("refuses a malformed `wrangler.jsonc` with nothing spawned", async () => {
    write({ "wrangler.jsonc": "{ not json" });
    const { err } = await run([]);
    expect([err[0]?.startsWith("`wrangler.jsonc` is not parseable: "), err.at(-1), calls().length]).toEqual([true, refusal(1), 0]);
  });

  it("judges the config `-c` names", async () => {
    write({ "other.jsonc": JSON.stringify({ name: "o", main: "src/index.ts", vars: { FORGE_DEV_ORIGINS: "x" } }) });
    const { err } = await run(["--", "-c", "other.jsonc"]);
    expect(err[0]).toBe("other.jsonc: `vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`");
  });

  it("prefers `wrangler.json` over `wrangler.jsonc`", async () => {
    write({ "wrangler.json": JSON.stringify({ name: "j", main: "src/index.ts" }) });
    const { out } = await run(["--check"]);
    expect(out).toEqual(["nothing armed in the bundle wrangler built from `wrangler.json`"]);
  });
});

describe("forge cf deploy — refused after the dry run", () => {
  const cases: { name: string; modules?: Record<string, string>; inputs?: Record<string, number>; files?: Record<string, string>; line: string }[] =
    [
      {
        name: "a module ending in the banner",
        modules: { "index.js": `x;\n${ARMED_BANNER}\n` },
        line: "armed banner in the bundle module `index.js`",
      },
      {
        name: "a module carrying the older `//` banner",
        modules: { "index.js": "x;\n// forge:armed — written by forge cf build --dev\n" },
        line: "armed banner in the bundle module `index.js`",
      },
      {
        name: "an armed marker in the outdir",
        modules: { "index.js": "x;\n", [ARMED_MARKER]: "" },
        line: `armed marker in the bundle — \`${ARMED_MARKER}\``,
      },
      { name: "a development module with bytes", inputs: { "src/x.dev.ts": 4 }, line: "development module in the bundle — `src/x.dev.ts`" },
      {
        name: "a relaxation from forge's own package",
        inputs: { "node_modules/@y-core/forge/src/relax/r.dev.ts": 4 },
        line: "development module in the bundle — `node_modules/@y-core/forge/src/relax/r.dev.ts`",
      },
      {
        name: "a file under `.forge/`",
        inputs: { ".forge/preview/index.js": 4 },
        line: "armed artifact in the bundle — `.forge/preview/index.js`",
      },
      {
        name: "a file beneath a marker",
        inputs: { "dist/w.js": 4 },
        files: { "dist/w.js": "x", [`dist/${ARMED_MARKER}`]: "" },
        line: "armed artifact in the bundle — `dist/w.js`",
      },
      {
        name: "a file carrying the banner",
        inputs: { "vendor/w.js": 4 },
        files: { "vendor/w.js": `x;\n${ARMED_BANNER}\n` },
        line: "armed artifact in the bundle — `vendor/w.js`",
      },
    ];

  for (const { name, modules, inputs, files, line } of cases) {
    it(`refuses ${name}, with no second spawn`, async () => {
      if (modules !== undefined) bundle.modules = modules;
      if (inputs !== undefined) bundle.inputs = inputs;
      if (files !== undefined) write(files);
      const { exits, err } = await run([]);
      expect([exits, err, calls().length, existsSync(dryRunDir())]).toEqual([[1], [line, `  ${UNARMED_DETAIL}`, refusal(1)], 1, false]);
    });
  }

  it("refuses a dry run that wrote no metafile as an unbundled deploy", async () => {
    bundle.inputs = null;
    const { err } = await run([]);
    expect([err, calls().length]).toEqual([
      [
        "wrangler wrote no build metadata, so it bundled nothing forge can read: an unbundled (`no_bundle`) deploy, which forge cf deploy refuses",
        "  forge judges the modules wrangler bundles, and a file uploaded unbundled is one it cannot see into",
        `  ${UNARMED_DETAIL}`,
        refusal(1),
      ],
      1,
    ]);
  });

  it("prints every finding, and counts them", async () => {
    bundle.inputs = { "src/a.dev.ts": 1, "src/b.dev.ts": 1 };
    const { err } = await run([]);
    expect(err).toEqual([
      "development module in the bundle — `src/a.dev.ts`",
      `  ${UNARMED_DETAIL}`,
      "development module in the bundle — `src/b.dev.ts`",
      `  ${UNARMED_DETAIL}`,
      refusal(2),
    ]);
  });
});

describe("forge cf deploy — exit and error paths", () => {
  it("exits with the dry run's code, deploying nothing and removing its outdir", async () => {
    bundle.status = 3;
    const { exits } = await run([]);
    expect([exits, calls().length, existsSync(dryRunDir())]).toEqual([[3], 1, false]);
  });

  it("removes the dry run's outdir before it exits with the dry run's failing code", async () => {
    bundle.status = 1;
    const { exits, outdirAtExit } = await run([]);
    expect([exits, outdirAtExit, calls().length]).toEqual([[1], [false], 1]);
  });

  it("exits with the deploy's own code", async () => {
    spawn.mockImplementation((cmd, args, opts) => (args.includes("--dry-run") ? wranglerRun(cmd, args, opts) : { status: 4 }));
    const { exits } = await run([]);
    expect([exits, calls().length]).toEqual([[4], 2]);
  });

  it("fails naming the spawner's error when wrangler cannot be started", async () => {
    spawn.mockImplementation(() => ({ status: null, error: new Error("spawnSync wrangler ENOENT") }));
    const { exits, err } = await run([]);
    expect([exits, err]).toEqual([[1], ["Error: wrangler could not be started: spawnSync wrangler ENOENT"]]);
  });
});

const SECRETS_SOURCE = join(import.meta.dir, "../../../config/secrets.ts");
const VALIDATION_SOURCE = join(import.meta.dir, "../../../validation/validation.ts");
const SECRETS_BLOCK = { secrets: { required: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };
const READ_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "read-token" };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";

describe("forge cf deploy — the deployed secrets pre-check", () => {
  /** Declares one root and one provided secret beside a config whose top level and `staging` blocks are settled. */
  function declare(): void {
    write({
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", ...SECRETS_BLOCK, env: { staging: SECRETS_BLOCK } }),
      "src/app/secrets.ts": `import { defineSecrets } from ${JSON.stringify(SECRETS_SOURCE)};
import { v } from ${JSON.stringify(VALIDATION_SOURCE)};
export default defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`,
    });
  }

  /** A Cloudflare holding `names` on every Worker, recording each request. */
  function cloudflare(names: readonly string[]): { fetch: typeof globalThis.fetch; sent: string[] } {
    const sent: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push(`${(init?.method ?? "GET").toUpperCase()} ${String(input)}`);
      return Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
    }) as typeof globalThis.fetch;
    return { fetch, sent };
  }

  const deployWith = (remote: { fetch: typeof globalThis.fetch; env: Record<string, string> }) => (spawnFn?: SpawnSync, cwd?: string) =>
    createDeployCommand(spawnFn, cwd, remote);

  it("refuses before the dry run spawns while the Worker lacks a declared secret, printing the steps", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
    const { exits, err } = await run(["--", "--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, calls(), sent, err.at(-1), err[0]?.split("\n").slice(-3)]).toEqual([
      [1],
      [],
      [`GET ${SCRIPTS}/t-staging/secrets`],
      "Error: refused to deploy: 1 secret row above not ready, so wrangler built and uploaded nothing",
      [
        "1. API_KEY — source: the provider's dashboard; then run `forge cf secret set API_KEY --env staging` on the host or in the dashboard, never in a workspace",
        "2. deploy with `forge cf deploy -- --env staging`",
        "1 row stands between t-staging and a deploy, 1 of them a provided value only a person can set",
      ],
    ]);
  });

  it("refuses on a missing slot too, which the chain's --check lets through to sync", async () => {
    declare();
    const { fetch } = cloudflare(["APP_KEY_A", "API_KEY"]);
    const { exits, err } = await run(["--", "--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, calls(), err.at(-1)]).toEqual([
      [1],
      [],
      "Error: refused to deploy: 1 secret row above not ready, so wrangler built and uploaded nothing",
    ]);
  });

  it("deploys once every declared secret is set, a provided one counting though unverified", async () => {
    declare();
    const { fetch } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    const { exits, err } = await run(["--", "--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, err, calls().map((args) => args[0] === "deploy" && !args.includes("--dry-run"))]).toEqual([[], [], [false, true]]);
  });

  it("checks the Worker CLOUDFLARE_ENV selects when no --env is passed", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    await run([], deployWith({ fetch, env: { ...READ_ENV, CLOUDFLARE_ENV: "staging" } }));
    expect(sent).toEqual([`GET ${SCRIPTS}/t-staging/secrets`]);
  });

  it("checks the top-level Worker when no environment is selected", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    await run([], deployWith({ fetch, env: READ_ENV }));
    expect(sent).toEqual([`GET ${SCRIPTS}/t/secrets`]);
  });

  it("refuses unset credentials naming the Workers Scripts Read scope, before the dry run", async () => {
    declare();
    const { fetch, sent } = cloudflare([]);
    const { exits, err } = await run([], deployWith({ fetch, env: {} }));
    expect([exits, calls(), sent, err]).toEqual([
      [1],
      [],
      [],
      [
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Read. Make it at https://dash.cloudflare.com/profile/api-tokens",
      ],
    ]);
  });

  describe("under Workers Builds, which injects the token alone", () => {
    const BUILDS_ENV = { CLOUDFLARE_API_TOKEN: "read-token" };
    const API = "https://api.cloudflare.com/client/v4";
    const READY = ["APP_KEY_A", "APP_KEY_B", "API_KEY"];

    /** A Cloudflare where the token reaches one account, holding `names` on every Worker, recording each request. */
    function oneAccount(names: readonly string[]): { fetch: typeof globalThis.fetch; sent: string[] } {
      const sent: string[] = [];
      const built = { id: "acct-built", name: "Built" };
      const listed = (result: unknown[]) =>
        Response.json({ success: true, errors: [], messages: [], result, result_info: { per_page: 50, total_count: result.length } });
      const fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        sent.push(`GET ${url}`);
        if (url.startsWith(`${API}/accounts?`)) return listed([built]);
        if (url.startsWith(`${API}/memberships?`)) return listed([{ account: built }]);
        return Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
      }) as typeof globalThis.fetch;
      return { fetch, sent };
    }

    it("checks the secrets in the one account the token reaches, then deploys", async () => {
      declare();
      const { fetch, sent } = oneAccount(READY);
      const { exits, err } = await run(["--", "--env", "staging"], deployWith({ fetch, env: BUILDS_ENV }));
      expect([exits, err, sent.toSorted(), calls().length]).toEqual([
        [],
        [],
        [
          `GET ${API}/accounts/acct-built/workers/scripts/t-staging/secrets`,
          `GET ${API}/accounts?per_page=50&page=1`,
          `GET ${API}/memberships?per_page=50&page=1`,
        ],
        2,
      ]);
    });

    it("looks nothing up when the config states account_id", async () => {
      declare();
      write({
        "wrangler.jsonc": JSON.stringify({
          name: "t",
          main: "src/index.ts",
          account_id: "acct-config",
          ...SECRETS_BLOCK,
          env: { staging: SECRETS_BLOCK },
        }),
      });
      const { fetch, sent } = oneAccount(READY);
      const { exits } = await run(["--", "--env", "staging"], deployWith({ fetch, env: BUILDS_ENV }));
      expect([exits, sent]).toEqual([[], [`GET ${API}/accounts/acct-config/workers/scripts/t-staging/secrets`]]);
    });
  });

  it("runs no pre-check, and needs no credential, when no declaration sits beside the config", async () => {
    const { fetch, sent } = cloudflare([]);
    const { exits } = await run([], deployWith({ fetch, env: {} }));
    expect([exits, sent, calls().length]).toEqual([[], [], 2]);
  });
});

describe("forge cf upload and forge cf preview — the same secrets pre-check", () => {
  type Remote = { fetch: typeof globalThis.fetch; env: Record<string, string> };
  const verbs = [
    { word: "upload", create: createUploadCommand, published: ["versions", "upload"] },
    { word: "preview", create: createPreviewCommand, published: ["preview"] },
  ];
  const TOKEN = "read-token-never-printed";
  const PROVIDED_VALUE = "sk-live-never-printed";

  /** Declares one root and one provided secret, with a local value for the provided one, beside a config every verb accepts. */
  function declare(): void {
    write({
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", previews: {}, ...SECRETS_BLOCK, env: { staging: SECRETS_BLOCK } }),
      "src/app/secrets.ts": `import { defineSecrets } from ${JSON.stringify(SECRETS_SOURCE)};
import { v } from ${JSON.stringify(VALIDATION_SOURCE)};
export default defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`,
      ".dev.vars": `API_KEY=${PROVIDED_VALUE}\n`,
    });
  }

  function cloudflare(names: readonly string[]): { fetch: typeof globalThis.fetch; sent: string[] } {
    const sent: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      sent.push(String(input));
      return Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
    }) as typeof globalThis.fetch;
    return { fetch, sent };
  }

  const ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN };
  const READY = ["APP_KEY_A", "APP_KEY_B", "API_KEY"];

  for (const { word, create, published } of verbs) {
    const using = (remote: Remote) => (spawnFn?: SpawnSync, cwd?: string) => create(spawnFn, cwd, remote);

    it(`forge cf ${word} refuses before wrangler spawns while the Worker lacks a declared secret, printing no value`, async () => {
      declare();
      const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
      const { exits, out, err } = await run(["--", "--env", "staging"], using({ fetch, env: ENV }));
      const printed = [...out, ...err].join("\n");
      expect([exits, calls(), sent, err.at(-1), printed.includes(TOKEN), printed.includes(PROVIDED_VALUE)]).toEqual([
        [1],
        [],
        [`${SCRIPTS}/t-staging/secrets`],
        `Error: refused to ${word}: 1 secret row above not ready, so wrangler built and uploaded nothing`,
        false,
        false,
      ]);
    });

    it(`forge cf ${word} spawns wrangler once every declared secret is set, printing no value`, async () => {
      declare();
      const { fetch, sent } = cloudflare(READY);
      const { exits, out, err } = await run(["--", "--env", "staging"], using({ fetch, env: ENV }));
      const printed = [...out, ...err].join("\n");
      expect([exits, err, sent, calls()[1]?.slice(0, published.length), printed.includes(TOKEN), printed.includes(PROVIDED_VALUE)]).toEqual([
        [],
        [],
        [`${SCRIPTS}/t-staging/secrets`],
        published,
        false,
        false,
      ]);
    });

    it(`forge cf ${word} checks the Worker CLOUDFLARE_ENV selects when no --env is passed, and the top level when none is`, async () => {
      declare();
      const selected = cloudflare(READY);
      await run([], using({ fetch: selected.fetch, env: { ...ENV, CLOUDFLARE_ENV: "staging" } }));
      const top = cloudflare(READY);
      await run([], using({ fetch: top.fetch, env: ENV }));
      expect([selected.sent, top.sent]).toEqual([[`${SCRIPTS}/t-staging/secrets`], [`${SCRIPTS}/t/secrets`]]);
    });

    it(`forge cf ${word} prefers -e over CLOUDFLARE_ENV`, async () => {
      declare();
      const { fetch, sent } = cloudflare(READY);
      await run(["--", "-e", "staging"], using({ fetch, env: { ...ENV, CLOUDFLARE_ENV: "production" } }));
      expect(sent).toEqual([`${SCRIPTS}/t-staging/secrets`]);
    });

    it(`forge cf ${word} runs no pre-check, and needs no credential, when no declaration sits beside the config`, async () => {
      write(config({ previews: {} }));
      const { fetch, sent } = cloudflare([]);
      const { exits } = await run([], using({ fetch, env: {} }));
      expect([exits, sent, calls().length]).toEqual([[], [], 2]);
    });
  }
});

describe("parseDeployArgs", () => {
  it("reads array flags greedily, string flags once, and stops at a literal `--`", () => {
    const parsed = parseDeployArgs([
      "--define",
      "A:1",
      "B:2",
      "--alias=x:y",
      "-c",
      "a.jsonc",
      "--config=b.jsonc",
      "-e",
      "prod",
      "--",
      "--var",
      "Z:1",
    ]);
    expect([parsed.defines, parsed.aliases, parsed.config, parsed.env, parsed.vars]).toEqual([["A:1", "B:2"], ["x:y"], "b.jsonc", "prod", []]);
  });

  it("reads camel-cased flags as wrangler does, and a boolean's explicit value", () => {
    expect(parseDeployArgs(["--envFile", "a.env", "--secretsFile", "s.json", "--minify", "true", "--bundle", "true"])).toMatchObject({
      envFiles: ["a.env"],
      secretsFiles: ["s.json"],
      owned: [],
    });
  });
});

describe("withoutPreviewFlags", () => {
  it("drops `--name`, `--worker-name`, `--json` and `--ignore-base-config` in every spelling, and keeps the rest", () => {
    expect(
      withoutPreviewFlags([
        "--name",
        "a",
        "--name=b",
        "--workerName",
        "w",
        "--json",
        "--no-json",
        "--ignoreBaseConfig",
        "true",
        "--ignore-base-config=false",
        "-e",
        "x",
      ]),
    ).toEqual(["-e", "x"]);
  });
});

describe("withoutPreviewAlias", () => {
  it("drops every spelling of `--preview-alias` and keeps the rest", () => {
    expect(
      withoutPreviewAlias(["-e", "x", "--preview-alias", "a", "--previewAlias=b", "--preview-alias=c", "--previewAlias", "d", "--minify"]),
    ).toEqual(["-e", "x", "--minify"]);
  });
});
