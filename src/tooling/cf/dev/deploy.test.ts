import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome } from "../../cli/types";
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
