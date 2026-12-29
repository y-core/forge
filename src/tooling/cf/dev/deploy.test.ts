import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { BUILD_HEADER, FACES_HEADER, TYPES_HEADER } from "../../assets/generated";
import { execute } from "../../cli/execute";
import type { CliIO, SpawnOptions, SpawnOutcome, SpawnSync } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { ARMED_BANNER, ARMED_MARKER } from "./armed";
import type { FakeBuild } from "./built-upload.fixture";
import { flagValue, createFakeBuild } from "./built-upload.fixture";
import { createDeployCommand, createPreviewCommand, createUploadCommand, runDeployVerb } from "./deploy";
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

let bundle: { -readonly [Key in keyof FakeBuild]: FakeBuild[Key] } & { status: number };

function wranglerRun(_cmd: string, args: string[], _opts: SpawnOptions): SpawnOutcome {
  if (!args.includes("--dry-run")) return { status: 0 };
  createFakeBuild(args, bundle);
  return { status: bundle.status };
}

const spawn = mock(wranglerRun);

const ambient = {
  WRANGLER_BUILD_CONDITIONS: process.env.WRANGLER_BUILD_CONDITIONS,
  WRANGLER_CI_OVERRIDE_NAME: process.env.WRANGLER_CI_OVERRIDE_NAME,
  CLOUDFLARE_ENV: process.env.CLOUDFLARE_ENV,
  WORKERS_CI: process.env.WORKERS_CI,
  CI: process.env.CI,
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-cf-deploy-test-"));
  roots.push(root);
  write({ "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts" }), "src/index.ts": "export default {};\n" });
  bundle = { inputs: { "src/index.ts": 10, "src/x.dev.ts": 0 }, status: 0 };
  spawn.mockClear();
  spawn.mockImplementation(wranglerRun);
  for (const name of Object.keys(ambient)) delete process.env[name];
  process.env.WORKERS_CI = "1";
});

afterEach(() => {
  for (const [name, value] of Object.entries(ambient)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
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
const dryRunDir = (): string => dirname(flagValue(calls()[0] ?? [], "--outdir"));
const maskTmp = (arg: string, at: number, args: readonly string[]): string => {
  if (["--outdir", "--metafile", "--outfile"].includes(args[at - 1] ?? "")) return "<tmp>";
  return arg.includes("/.wrangler/tmp/forge-cf-deploy-") && arg.endsWith("/bundle/index.js") ? "<entry>" : arg;
};
const argvs = (): string[][] => calls().map((args) => args.map(maskTmp));
const DRY_RUN = ["deploy", "--dry-run", "--outdir", "<tmp>", "--metafile", "<tmp>", "--outfile", "<tmp>"];
const DEPLOY = ["deploy", "<entry>", "--no-bundle"];
const UPLOAD = ["versions", "upload", "<entry>", "--no-bundle"];
const refusal = (n: number, verb = "deploy"): string =>
  `Error: refused to ${verb}: ${n} finding${n === 1 ? "" : "s"} above, so wrangler uploaded nothing`;
const SUMMARY = "nothing armed in the bundle wrangler built from `wrangler.jsonc`";
const config = (extra: Record<string, unknown>): Record<string, string> => ({
  "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", ...extra }),
});

describe("each deploy verb — only under Workers Builds", () => {
  const verbs = [
    ["deploy", createDeployCommand],
    ["upload", createUploadCommand],
    ["preview", createPreviewCommand],
  ] as const;

  for (const [verb, command] of verbs) {
    for (const value of [undefined, "", "0", "true"]) {
      it(`forge cf ${verb} refuses with WORKERS_CI ${JSON.stringify(value)}, spawning nothing and naming the build and --check`, async () => {
        if (verb === "preview") write(config({ previews: {} }));
        if (value === undefined) delete process.env.WORKERS_CI;
        else process.env.WORKERS_CI = value;
        process.env.CI = "true";
        const { err } = await run([], command);
        expect(calls()).toEqual([]);
        expect(err[0]).toBe(`\`forge cf ${verb}\` uploads only as a Workers Builds command (WORKERS_CI=1), and this process is not one`);
        expect(err.some((line) => line.includes("push the commit to the branch its Workers Builds connection deploys"))).toBe(true);
        expect(err.some((line) => line.includes(`forge cf ${verb} --check\` judges the bundle here and uploads nothing`))).toBe(true);
        expect(err.at(-1)).toBe(refusal(1, verb));
      });
    }

    it(`forge cf ${verb} --help says it uploads only under Workers Builds, and names no other deploy command`, async () => {
      const { out } = await run(["--help"], command);
      const help = out.join("\n");
      expect([help.includes("Workers Builds"), help.includes("wrangler versions deploy")]).toEqual([true, false]);
    });

    it(`forge cf ${verb} --check judges the bundle outside Workers Builds, uploading nothing`, async () => {
      if (verb === "preview") write(config({ previews: {} }));
      delete process.env.WORKERS_CI;
      const { exits, out } = await run(["--check"], command);
      expect([exits, out, argvs()]).toEqual([[], [SUMMARY], [DRY_RUN]]);
    });
  }
});

describe("forge cf deploy — a clean deploy", () => {
  it("builds once inside the app, then uploads that build unbundled with the same arguments from the Worker's directory", async () => {
    const { exits, out } = await run(["--env", "prod"]);
    const [built, uploaded] = calls();
    const tmp = dryRunDir();
    expect([exits, out, argvs(), spawn.mock.calls.map((call) => call[2].cwd), existsSync(tmp)]).toEqual([
      [],
      [SUMMARY],
      [
        [...DRY_RUN, "--env=prod"],
        [...DEPLOY, "--env=prod"],
      ],
      [root, root],
      false,
    ]);
    expect([dirname(tmp), uploaded?.[1]]).toEqual([join(root, ".wrangler", "tmp"), join(flagValue(built ?? [], "--outdir"), "index.js")]);
  });

  it("uploads the judged files without wrangler's README, and a source map without the build directory's path", async () => {
    const map = { version: 3, sourceRoot: "/build/dir", sources: ["../../../../src/index.ts"], mappings: "AAAA" };
    bundle.files = { "index.js": "export default {};\n", "index.js.map": JSON.stringify(map) };
    let uploaded: [string[], unknown] | undefined;
    spawn.mockImplementation((cmd, args, opts) => {
      if (args.includes("--dry-run")) return wranglerRun(cmd, args, opts);
      const dir = dirname(args[1] ?? "");
      uploaded = [readdirSync(dir).sort(), JSON.parse(readFileSync(join(dir, "index.js.map"), "utf-8"))];
      return { status: 0 };
    });
    await run([]);
    expect(uploaded).toEqual([["index.js", "index.js.map"], { ...map, sourceRoot: "" }]);
  });

  it("names no script for a Worker with assets and no code, whose only build is wrangler's own stand-in", async () => {
    write({ "wrangler.jsonc": JSON.stringify({ name: "t", assets: { directory: "public" } }) });
    bundle.entryPoint = "node_modules/wrangler/templates/no-op-worker.js";
    const { exits } = await run([]);
    expect([exits, argvs()]).toEqual([[], [DRY_RUN, ["deploy"]]]);
  });

  it("judges and stops under --check, deploying nothing", async () => {
    const { exits, out } = await run(["--check", "--env", "prod"]);
    expect([exits, out, argvs()]).toEqual([[], [SUMMARY], [[...DRY_RUN, "--env=prod"]]]);
  });

  it("passes a clean `.env` and a tree-shaken development module", async () => {
    write({ ".env": "WRANGLER_BUILD_CONDITIONS=workerd\n" });
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
  });

  it("passes the modules forge's asset build writes into `.forge/`", async () => {
    bundle.inputs = { "src/index.ts": 10, ".forge/assets.ts": 4, ".forge/faces.ts": 4 };
    write({ ".forge/assets.ts": `${BUILD_HEADER}\nx;\n`, ".forge/faces.ts": `${FACES_HEADER}\nx;\n` });
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
  });

  it("passes the assets module beside a config in a subfolder, under `forge cf upload --config`", async () => {
    bundle.inputs = { "src/index.ts": 10, ".forge/assets.ts": 4 };
    write({
      "packages/a/wrangler.jsonc": JSON.stringify({ name: "a", main: "src/index.ts" }),
      "packages/a/src/index.ts": "export default {};\n",
      "packages/a/.forge/assets.ts": `${BUILD_HEADER}\nx;\n`,
    });
    const { exits, err } = await run(["--config", "packages/a/wrangler.jsonc"], createUploadCommand);
    expect([exits, err, calls().length]).toEqual([[], [], 2]);
  });

  it("passes wrangler no --env for an empty --env=", async () => {
    const { exits } = await run(["--env="]);
    expect([exits, argvs()]).toEqual([[], [DRY_RUN, DEPLOY]]);
  });

  it("accepts a bare trailing `--`, passing wrangler nothing from it", async () => {
    const { exits } = await run(["--"]);
    expect([exits, argvs()]).toEqual([[], [DRY_RUN, DEPLOY]]);
  });

  it("passes a flag value as one token, so a value spelling a wrangler flag stays the value", async () => {
    const { exits } = await run(["--env=--name=evil"]);
    expect([exits, argvs()[1]]).toEqual([[], [...DEPLOY, "--env=--name=evil"]]);
  });
});

describe("forge cf upload", () => {
  for (const spelling of [["--preview-alias", "pr-1"], ["--preview-alias=pr-1"]]) {
    it(`dry-runs without \`${spelling.join(" ")}\`, then uploads a version with it`, async () => {
      const { exits } = await run(spelling, createUploadCommand);
      expect([exits, calls()[0]?.slice(8), argvs()[1]]).toEqual([[], [], [...UPLOAD, "--preview-alias=pr-1"]]);
    });
  }

  it("judges, dry-runs and uploads the config --config names", async () => {
    write({ "wrangler.preview.jsonc": JSON.stringify({ name: "p", main: "src/index.ts" }) });
    const { exits, out } = await run(["--config", "wrangler.preview.jsonc"], createUploadCommand);
    expect([exits, out, calls()[0]?.slice(8), argvs()[1]]).toEqual([
      [],
      ["nothing armed in the bundle wrangler built from `wrangler.preview.jsonc`"],
      ["--config=wrangler.preview.jsonc"],
      [...UPLOAD, "--config=wrangler.preview.jsonc"],
    ]);
  });

  it("passes --env and --config to both runs, and --preview-alias to the upload alone", async () => {
    write({ "c.jsonc": JSON.stringify({ name: "c", main: "src/index.ts" }) });
    const { exits } = await run(["--preview-alias", "a", "--config", "c.jsonc", "--env", "x"], createUploadCommand);
    expect([exits, calls()[0]?.slice(8), argvs()[1]]).toEqual([
      [],
      ["--env=x", "--config=c.jsonc"],
      [...UPLOAD, "--env=x", "--config=c.jsonc", "--preview-alias=a"],
    ]);
  });

  it("refuses an armed config --config names, naming it", async () => {
    write({ "other.jsonc": JSON.stringify({ name: "o", main: "src/index.ts", vars: { FORGE_DEV_ORIGINS: "x" } }) });
    const { exits, err } = await run(["--config", "other.jsonc"], createUploadCommand);
    expect([exits, err, calls()]).toEqual([
      [1],
      [
        "other.jsonc: `vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`",
        `  ${UNARMED_DETAIL}`,
        refusal(1, "upload"),
      ],
      [],
    ]);
  });

  it("refuses a config --config names that is missing, with nothing spawned", async () => {
    const { exits, err } = await run(["--config", "nope.jsonc"], createUploadCommand);
    expect([exits, err, calls()]).toEqual([[1], ["`nope.jsonc` not found", refusal(1, "upload")], []]);
  });

  it("refuses as an upload", async () => {
    write(config({ define: { __FORGE_DEV__: "true" } }));
    const { err } = await run([], createUploadCommand);
    expect([err.at(-1), calls().length]).toEqual([refusal(1, "upload"), 0]);
  });
});

describe("forge cf preview", () => {
  beforeEach(() => write(config({ previews: {} })));

  it("dry-runs with --env alone, then creates the preview named by --preview-name", async () => {
    write(config({ env: { x: { previews: {} } } }));
    const { exits } = await run(["--preview-name", "pr-1", "--env", "x"], createPreviewCommand);
    expect([exits, calls()[0]?.slice(8), argvs()[1]]).toEqual([[], ["--env=x"], ["preview", "--env=x", "--name=pr-1"]]);
  });

  it("judges and stops under --check", async () => {
    const { exits, out } = await run(["--check"], createPreviewCommand);
    expect([exits, out, argvs()]).toEqual([[], [SUMMARY], [DRY_RUN]]);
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
    expect([err.at(-1), argvs()]).toEqual([refusal(1, "preview"), [DRY_RUN]]);
  });
});

describe("forge cf preview — the `previews` block it requires", () => {
  const ADD_TOP = '  add a `previews` block, `"previews": {}` at the least, so the preview builds only with settings forge judges';
  const missing = (where = ""): string =>
    `wrangler.jsonc: no \`previews\` block${where}, so \`wrangler preview\` would build with the dashboard's Preview base config, which forge never judges`;

  for (const flags of [[], ["--check"]]) {
    it(`refuses a config with none${flags.length > 0 ? " under --check" : ""}, spawning nothing`, async () => {
      const { exits, err } = await run(flags, createPreviewCommand);
      expect([exits, err, calls().length]).toEqual([[1], [missing(), ADD_TOP, `  ${UNARMED_DETAIL}`, refusal(1, "preview")], 0]);
    });
  }

  it("refuses an --env environment with none of its own and none at the top level, naming the environment", async () => {
    write(config({ env: { staging: {}, production: { previews: {} } } }));
    const { err } = await run(["--env", "staging"], createPreviewCommand);
    expect([err.slice(0, 2), calls().length]).toEqual([
      [
        missing(" in `env.staging` or at the top level"),
        '  add a `previews` block to `env.staging`, `"previews": {}` at the least, so the preview builds only with settings forge judges',
      ],
      0,
    ]);
  });

  const runs: { name: string; extra: Record<string, unknown>; argv: string[]; cloudflareEnv?: string }[] = [
    { name: "an --env environment's own block", extra: { env: { staging: { previews: {} } } }, argv: ["--env", "staging"] },
    { name: "an `--env=` environment's own block", extra: { env: { staging: { previews: {} } } }, argv: ["--env=staging"] },
    { name: "the top-level block an --env environment inherits", extra: { previews: {}, env: { staging: {} } }, argv: ["--env", "staging"] },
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
      const { exits, err } = await run(argv, createPreviewCommand);
      const env = argv.length > 0 ? ["--env=staging"] : [];
      expect([exits, err, argvs()]).toEqual([
        [],
        [],
        [
          [...DRY_RUN, ...env],
          ["preview", ...env],
        ],
      ]);
    });
  }

  it("refuses an --env environment the config does not declare, naming it, spawning nothing", async () => {
    write(config({ env: { staging: { previews: {} } } }));
    const { err } = await run(["--env", "missing"], createPreviewCommand);
    expect([err[0], calls().length]).toEqual([
      "wrangler.jsonc: `missing` is not an environment the wrangler config declares, so `wrangler preview` has no `previews` block forge can judge",
      0,
    ]);
  });

  it("does not require one of `forge cf deploy` or `forge cf upload`", async () => {
    const deployed = await run([]);
    const uploaded = await run([], createUploadCommand);
    expect([deployed.err, uploaded.err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY, DRY_RUN, UPLOAD]]);
  });
});

describe("forge cf deploy — refused before anything is spawned", () => {
  const cases: { name: string; files?: Record<string, string>; env?: string; lines: string[]; findings?: number }[] = [
    {
      name: "`forge-dev` in the shell",
      env: "workerd,forge-dev",
      lines: [
        "`WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, so a deploy from this shell bundles every development module",
        "  `forge cf dev` sets `forge-dev` in its child process only, so an exported variable that carries it is one a deploy inherits",
        "  unset `WRANGLER_BUILD_CONDITIONS`, or drop `forge-dev` from it",
      ],
    },
    {
      name: "`forge-dev` in `.env`",
      files: { ".env": "A=1\nWRANGLER_BUILD_CONDITIONS=workerd,forge-dev\n" },
      lines: [
        ".env:2: `.env` sets `WRANGLER_BUILD_CONDITIONS` with `forge-dev`, and wrangler loads it into every deploy",
        "  wrangler reads `.env`, `.env.local` and `.env.<env>[.local]` into its own environment, so a deploy inherits the condition as it would an exported one",
        "  drop `forge-dev` from it",
      ],
    },
    {
      name: "`CLOUDFLARE_ENV` in `.env.local`",
      files: { ".env.local": "export CLOUDFLARE_ENV=staging\n" },
      lines: [
        ".env.local:1: `.env.local` sets `CLOUDFLARE_ENV`, which selects the Worker wrangler uploads without forge's checks reading it",
        "  drop it from `.env.local`, and set it in the shell, where forge's checks read it",
      ],
    },
    {
      name: "`WRANGLER_CI_OVERRIDE_NAME` in `.env`, judged against the config's Worker as wrangler would read it",
      files: { ".env": 'A=1\nWRANGLER_CI_OVERRIDE_NAME="other-worker"\n' },
      lines: [
        ".env:2: `.env` sets `WRANGLER_CI_OVERRIDE_NAME`, which selects the Worker wrangler uploads without forge's checks reading it",
        "  drop it from `.env`, and set it in the shell, where forge's checks read it",
        "wrangler.jsonc: `WRANGLER_CI_OVERRIDE_NAME` names the Worker `other-worker`, but the config deploys `t`, and wrangler would upload to `other-worker` in its place",
        "  Workers Builds sets it to the Worker the build is connected to: rename the config's Worker or reconnect the build, so the Worker wrangler uploads is the one forge judged and checked",
      ],
      findings: 2,
    },
    {
      name: "`WRANGLER_CI_OVERRIDE_NAME` in `.env` in dotenv's colon form",
      files: { ".env": "WRANGLER_CI_OVERRIDE_NAME: t\n" },
      lines: [
        ".env:1: `.env` sets `WRANGLER_CI_OVERRIDE_NAME`, which selects the Worker wrangler uploads without forge's checks reading it",
        "  drop it from `.env`, and set it in the shell, where forge's checks read it",
      ],
    },
    {
      name: "`forge-dev` in `.env` backtick-quoted, with a trailing comment",
      files: { ".env": "# WRANGLER_BUILD_CONDITIONS=forge-dev\nWRANGLER_BUILD_CONDITIONS: `workerd,forge-dev` # armed\n" },
      lines: [
        ".env:2: `.env` sets `WRANGLER_BUILD_CONDITIONS` with `forge-dev`, and wrangler loads it into every deploy",
        "  wrangler reads `.env`, `.env.local` and `.env.<env>[.local]` into its own environment, so a deploy inherits the condition as it would an exported one",
        "  drop `forge-dev` from it",
      ],
    },
    {
      name: "`__FORGE_DEV__` in the config's `define`",
      files: { "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", define: { __FORGE_DEV__: "true" } }) },
      lines: ["wrangler.jsonc: `define` sets `__FORGE_DEV__`, which arms every development module", `  ${UNARMED_DETAIL}`],
    },
  ];

  for (const { name, files, env, lines, findings = 1 } of cases) {
    it(`refuses ${name}`, async () => {
      if (files !== undefined) write(files);
      if (env !== undefined) process.env.WRANGLER_BUILD_CONDITIONS = env;
      const { exits, err } = await run([]);
      expect([exits, err, calls().length]).toEqual([[1], [...lines, refusal(findings)], 0]);
    });
  }
});

describe("forge cf deploy — the config it judges", () => {
  const refused: { name: string; files: Record<string, string>; drop?: boolean; lines: string[] }[] = [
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
        "  run it from the Worker's directory, or name the config with `--config <path>` where the command takes one",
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
  ];

  for (const { name, files, drop, lines } of refused) {
    it(`refuses ${name} with nothing spawned`, async () => {
      if (drop === true) rmSync(join(root, "wrangler.jsonc"));
      write(files);
      const { err } = await run([]);
      expect([err, calls().length]).toEqual([[...lines, refusal(1)], 0]);
    });
  }

  it("refuses a malformed `wrangler.jsonc` with nothing spawned", async () => {
    write({ "wrangler.jsonc": "{ not json" });
    const { err } = await run([]);
    expect([err[0]?.startsWith("`wrangler.jsonc` is not parseable: "), err.at(-1), calls().length]).toEqual([true, refusal(1), 0]);
  });

  it("prefers `wrangler.json` over `wrangler.jsonc`", async () => {
    write({ "wrangler.json": JSON.stringify({ name: "j", main: "src/index.ts" }) });
    const { out } = await run(["--check"]);
    expect(out).toEqual(["nothing armed in the bundle wrangler built from `wrangler.json`"]);
  });
});

describe("forge cf deploy — refused after the dry run", () => {
  const cases: { name: string; built?: Record<string, string>; inputs?: Record<string, number>; files?: Record<string, string>; line: string }[] = [
    { name: "a module ending in the banner", built: { "index.js": `x;\n${ARMED_BANNER}\n` }, line: "armed banner in the bundle module `index.js`" },
    {
      name: "an armed marker in the outdir",
      built: { "index.js": "x;\n", [ARMED_MARKER]: "" },
      line: `armed marker in the bundle — \`${ARMED_MARKER}\``,
    },
    { name: "a development module with bytes", inputs: { "src/x.dev.ts": 4 }, line: "development module in the bundle — `src/x.dev.ts`" },
    {
      name: "a relaxation from forge's own package",
      inputs: { "node_modules/@y-core/forge/src/relax/r.dev.ts": 4 },
      line: "development module in the bundle — `node_modules/@y-core/forge/src/relax/r.dev.ts`",
    },
    { name: "a file under `.forge/`", inputs: { ".forge/preview/index.js": 4 }, line: "armed artifact in the bundle — `.forge/preview/index.js`" },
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

  for (const { name, built, inputs, files, line } of cases) {
    it(`refuses ${name}, with no second spawn`, async () => {
      if (built !== undefined) bundle.files = built;
      if (inputs !== undefined) bundle.inputs = inputs;
      if (files !== undefined) write(files);
      const { exits, err } = await run([]);
      expect([exits, err, argvs(), existsSync(dryRunDir())]).toEqual([[1], [line, `  ${UNARMED_DETAIL}`, refusal(1)], [DRY_RUN], false]);
    });
  }

  const UNUSED = "  remove its import if nothing uses it: the build metadata cannot tell";

  it.each<[string, Record<string, number>, Record<string, string[]>, string[]]>([
    ["directly", { "src/x.dev.ts": 0, "src/loose.ts": 4 }, { "src/index.ts": ["src/x.dev.ts"], "src/x.dev.ts": ["src/loose.ts"] }, []],
    [
      "through another re-export, past a cycle and a module of no file",
      { "src/x.dev.ts": 0, "src/mid.ts": 0, "src/loose.ts": 4 },
      { "src/index.ts": ["src/x.dev.ts"], "src/x.dev.ts": ["cloudflare:workers", "src/mid.ts"], "src/mid.ts": ["src/x.dev.ts", "src/loose.ts"] },
      [],
    ],
    [
      "though no output lists it",
      { "src/loose.ts": 4 },
      { "src/index.ts": ["src/a.ts", "src/x.dev.ts"], "src/x.dev.ts": ["src/a.ts", "src/loose.ts"] },
      [],
    ],
    [
      "where production code imports the same file",
      { "src/x.dev.ts": 0, "src/a.ts": 4, "src/loose.ts": 4 },
      { "src/index.ts": ["src/a.ts", "src/x.dev.ts"], "src/a.ts": ["src/loose.ts"], "src/x.dev.ts": ["src/loose.ts"] },
      [UNUSED],
    ],
  ])("refuses a development module that adds no byte itself but re-exports one that does, %s", async (_name, inputs, imports, advice) => {
    bundle.inputs = { "src/index.ts": 10, ...inputs };
    bundle.imports = imports;
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([
      [1],
      [
        "development module in the bundle — `src/x.dev.ts`",
        "  it leads to `src/loose.ts`, which the bundle holds",
        ...advice,
        `  ${UNARMED_DETAIL}`,
        refusal(1),
      ],
      [DRY_RUN],
    ]);
  });

  it("names a development module with bytes once, whatever it imports", async () => {
    bundle.inputs = { "src/index.ts": 10, "src/x.dev.ts": 4, "src/loose.ts": 4 };
    bundle.imports = { "src/index.ts": ["src/x.dev.ts"], "src/x.dev.ts": ["src/loose.ts"] };
    const { err } = await run([]);
    expect(err).toEqual(["development module in the bundle — `src/x.dev.ts`", `  ${UNARMED_DETAIL}`, refusal(1)]);
  });

  it("passes a development module dropped whole, though production code imports what it imports", async () => {
    bundle.inputs = { "src/index.ts": 10, "src/a.ts": 4, "src/util.ts": 4 };
    bundle.imports = { "src/index.ts": ["src/a.ts", "src/x.dev.ts"], "src/a.ts": ["src/util.ts"], "src/x.dev.ts": ["src/util.ts"] };
    const { exits, err } = await run([]);
    expect([exits, err]).toEqual([[], []]);
  });

  it("passes a module esbuild names by a namespace, which is no file", async () => {
    bundle.inputs = { "src/index.ts": 10, "virtual:x.dev.ts": 4, "src/loose.ts": 4 };
    bundle.imports = { "src/index.ts": ["virtual:x.dev.ts"], "virtual:x.dev.ts": ["src/loose.ts"] };
    const { exits, err } = await run([]);
    expect([exits, err]).toEqual([[], []]);
  });

  it("passes a development module whose imports were all shaken out, and one only a dropped module leads on from", async () => {
    bundle.inputs = { "src/index.ts": 10, "src/x.dev.ts": 0, "src/none.ts": 0, "src/used.ts": 4 };
    bundle.imports = {
      "src/index.ts": ["src/x.dev.ts", "src/used.ts"],
      "src/x.dev.ts": ["src/none.ts", "src/gone.ts"],
      "src/gone.ts": ["src/used.ts"],
    };
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
  });

  it("refuses a types-only assets module, naming the build that replaces it", async () => {
    bundle.inputs = { ".forge/assets.ts": 4 };
    write({ ".forge/assets.ts": `${TYPES_HEADER}\nexport const assets = 1;\n` });
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([
      [1],
      [
        "types-only assets module in the bundle — `.forge/assets.ts`",
        "  its paths are unhashed and its viewBoxes empty: run `forge assets build --minify` before the deploy",
        refusal(1),
      ],
      [DRY_RUN],
    ]);
  });

  it("refuses a dry run that wrote no metafile as an unbundled deploy", async () => {
    bundle.inputs = null;
    const { err } = await run([]);
    expect([err, argvs()]).toEqual([
      [
        "wrangler wrote no build metadata, so it bundled nothing forge can read: an unbundled (`no_bundle`) deploy, which forge cf deploy refuses",
        "  forge judges the modules wrangler bundles, and a file uploaded unbundled is one it cannot see into",
        `  ${UNARMED_DETAIL}`,
        refusal(1),
      ],
      [DRY_RUN],
    ]);
  });

  it("refuses a build whose metafile names no entry point, rather than let wrangler build again", async () => {
    bundle.entryPoint = null;
    const { err } = await run([]);
    expect([err, argvs()]).toEqual([
      ["wrangler's build metadata names no entry point, so forge cannot tell which file to upload", `  ${UNARMED_DETAIL}`, refusal(1)],
      [DRY_RUN],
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

describe("forge cf deploy — refused because the upload would differ from the build", () => {
  const TEXT = "text/plain";
  const md = (globs: string[], rest = {}): Record<string, unknown> => ({ rules: [{ type: "Text", globs, ...rest }] });
  const cases: { name: string; extra?: Record<string, unknown>; build?: FakeBuild; line: string; fix: string }[] = [
    {
      name: "a rule that matches the source path and not the built file",
      extra: md(["src/templates/*.md"]),
      build: { files: { "index.js": "x;\n", "ab-page.md": "x" }, modules: { "./ab-page.md": TEXT } },
      line: "no module rule matches the built module `ab-page.md`, so the upload would leave it out",
      fix: "`**/*ab-page.md`",
    },
    {
      name: "a built module whose first matching rule has another type",
      extra: { rules: [{ type: "Data", globs: ["./raw/*.txt"] }] },
      build: { files: { "index.js": "x;\n", "ab-raw.txt": "x" }, modules: { "./ab-raw.txt": "application/octet-stream" } },
      line: "the built module `ab-raw.txt` is `Data`, but the first rule matching it would upload it as `Text`",
      fix: "the `Data` rule's glob as `**/*ab-raw.txt`",
    },
    {
      name: "a rule an earlier rule of its type closes, as wrangler drops it",
      extra: { rules: [{ type: "Text", globs: ["**/*.md"] }] },
      build: { files: { "index.js": "x;\n", "ab-note.txt": "x" }, modules: { "./ab-note.txt": TEXT } },
      line: "no module rule matches the built module `ab-note.txt`, so the upload would leave it out",
      fix: "`**/*ab-note.txt`",
    },
    {
      name: "a rule that would attach the source map as a module",
      extra: md(["**/*.map"]),
      build: { files: { "index.js": "x;\n", "index.js.map": "{}" } },
      line: "a `Text` module rule matches `index.js.map`, which is not one of the Worker's modules",
      fix: "narrow the rule's globs",
    },
    {
      name: "extra modules under `find_additional_modules: false`",
      extra: { find_additional_modules: false },
      build: { files: { "index.js": "x;\n", "ab-a.wasm": "x" }, modules: { "./ab-a.wasm": "application/wasm" } },
      line: "`find_additional_modules` is false, so the upload would leave out the module `ab-a.wasm`",
      fix: "remove `find_additional_modules`",
    },
    {
      name: "a module wrangler wrote outside the build",
      extra: { preserve_file_names: true },
      build: { modules: { "../a.wasm": "application/wasm" } },
      line: "wrangler wrote the module `../a.wasm` outside the build, where the upload cannot attach it",
      fix: "drop `preserve_file_names`",
    },
    {
      name: "a module linking a source map under `upload_source_maps: true`",
      extra: { upload_source_maps: true },
      build: { files: { "index.js": "x;\n", "ab-w.txt": "x;\n//# sourceMappingURL=w.txt.map\n" }, modules: { "./ab-w.txt": TEXT } },
      line: "the module `ab-w.txt` ends in a `sourceMappingURL` comment, and wrangler fails an upload whose map is not beside it",
      fix: "strip the comment",
    },
    {
      name: "a service-worker format Worker",
      build: { metadata: { body_part: "index.js" } },
      line: "the Worker is in the service-worker format, which forge cannot upload as built",
      fix: "export a default handler",
    },
  ];

  for (const { name, extra, build, line, fix } of cases) {
    it(`refuses ${name}, uploading nothing and keeping no build`, async () => {
      write(config(extra ?? {}));
      Object.assign(bundle, build);
      const { exits, err } = await run([]);
      expect([exits, err[0], err[1]?.includes(fix), err.at(-1), argvs(), existsSync(dryRunDir())]).toEqual([
        [1],
        line,
        true,
        refusal(1),
        [DRY_RUN],
        false,
      ]);
    });
  }

  it("deploys modules the rules match at the root and in a directory, and the asset manifest wrangler adds itself", async () => {
    write(config(md(["**/*.md"], { fallthrough: true })));
    bundle.files = { "index.js": "x;\n", "ab-page.md": "x", "deep/er/note.txt": "x", "ab-a.wasm": "x" };
    bundle.modules = { "./ab-page.md": TEXT, "deep/er/note.txt": TEXT, "./ab-a.wasm": "application/wasm", __STATIC_CONTENT_MANIFEST: TEXT };
    const { exits, err } = await run([]);
    expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
  });

  for (const [name, command, spawned] of [
    ["deploy", createDeployCommand, []],
    ["upload", createUploadCommand, []],
    ["preview", createPreviewCommand, [DRY_RUN, ["preview"]]],
  ] as const) {
    it(`${spawned.length === 0 ? "refuses" : "allows"} \`base_dir\` for forge cf ${name}, before any spawn`, async () => {
      write(config({ base_dir: "src", previews: {} }));
      const { err } = await run([], command);
      const refused = [
        "wrangler.jsonc: `base_dir` makes wrangler look for the Worker's modules in the source tree, not in the build forge judged",
        "  remove `base_dir`, which the upload of a judged build cannot honor",
        refusal(1, name),
      ];
      expect([err, argvs()]).toEqual([spawned.length === 0 ? refused : [], spawned.map((args) => [...args])]);
    });
  }
});

describe("forge cf deploy — exit and error paths", () => {
  it("exits with the dry run's code, deploying nothing and removing its outdir", async () => {
    bundle.status = 3;
    const { exits } = await run([]);
    expect([exits, argvs(), existsSync(dryRunDir())]).toEqual([[3], [DRY_RUN], false]);
  });

  it("removes the dry run's outdir before it exits with the dry run's failing code", async () => {
    bundle.status = 1;
    const { exits, outdirAtExit } = await run([]);
    expect([exits, outdirAtExit, argvs()]).toEqual([[1], [false], [DRY_RUN]]);
  });

  it("removes the build when the upload fails to start", async () => {
    spawn.mockImplementation((cmd, args, opts) =>
      args.includes("--dry-run") ? wranglerRun(cmd, args, opts) : { status: null, error: new Error("spawnSync wrangler ENOENT") },
    );
    const { exits } = await run([]);
    expect([exits, calls().length, existsSync(dryRunDir())]).toEqual([[1], 2, false]);
  });

  it("exits with the deploy's own code", async () => {
    spawn.mockImplementation((cmd, args, opts) => (args.includes("--dry-run") ? wranglerRun(cmd, args, opts) : { status: 4 }));
    const { exits } = await run([]);
    expect([exits, argvs()]).toEqual([[4], [DRY_RUN, DEPLOY]]);
  });

  it("fails naming the spawner's error when wrangler cannot be started", async () => {
    spawn.mockImplementation(() => ({ status: null, error: new Error("spawnSync wrangler ENOENT") }));
    const { exits, err } = await run([]);
    expect([exits, err]).toEqual([[1], ["Error: wrangler could not be started: spawnSync wrangler ENOENT"]]);
  });

  it("returns the deploy's own code to a caller running it in-process, without exiting", async () => {
    spawn.mockImplementation((cmd, args, opts) => (args.includes("--dry-run") ? wranglerRun(cmd, args, opts) : { status: 7 }));
    const exit = mock((_code: number): never => {
      throw new ExitSignal();
    });
    const ctx = { io: { stdout: () => {}, stderr: () => {}, exit }, out: stylePlain, err: stylePlain, width: 100 };
    const code = await runDeployVerb(
      { env: undefined, config: undefined, check: false, secrets: undefined, judgesSecrets: true, verbOnly: [], root, remote: {} },
      ctx,
      spawn,
    );
    expect([code, exit.mock.calls.length, argvs()]).toEqual([7, 0, [DRY_RUN, DEPLOY]]);
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");
const SECRETS_BLOCK = { secrets: { required: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };
const READ_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "read-token" };
const BUILDS_READ_ENV = { ...READ_ENV, WORKERS_CI: "1" };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";

describe("forge cf deploy — the deployed secrets pre-check", () => {
  function declare(module = "src/app/secrets.ts"): void {
    write({
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", ...SECRETS_BLOCK, env: { staging: SECRETS_BLOCK } }),
      [module]: `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};
export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`,
    });
  }

  function cloudflare(names: readonly string[]): { fetch: typeof globalThis.fetch; sent: string[] } {
    const sent: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push(`${(init?.method ?? "GET").toUpperCase()} ${String(input)}`);
      return Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
    }) as typeof globalThis.fetch;
    return { fetch, sent };
  }

  const deployWith = (remote: { fetch: typeof globalThis.fetch; env: Record<string, string> }) => (spawnFn?: SpawnSync, cwd?: string) =>
    createDeployCommand(spawnFn, cwd, { fetch: remote.fetch, env: { WORKERS_CI: "1", ...remote.env } });

  it("refuses before the dry run spawns while the Worker lacks a declared secret, printing the steps", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
    const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, calls(), sent, err.at(-1), err[0]?.split("\n").slice(-3)]).toEqual([
      [1],
      [],
      [`GET ${SCRIPTS}/t-staging/secrets`],
      "Error: refused to deploy: 1 secret row above not ready, so wrangler built and uploaded nothing",
      [
        "1. API_KEY — source: the provider's dashboard; then run `forge cf secret set API_KEY --env staging` on the host or in the dashboard, never in a workspace",
        "2. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
        "1 row stands between t-staging and a deploy, 1 of them only a person can settle",
      ],
    ]);
  });

  it("refuses outside Workers Builds before the secrets pre-check sends any request, and before any spawn", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: { ...READ_ENV, WORKERS_CI: "" } }));
    expect([exits, sent, calls(), err[0], err.at(-1)]).toEqual([
      [1],
      [],
      [],
      "`forge cf deploy` uploads only as a Workers Builds command (WORKERS_CI=1), and this process is not one",
      refusal(1),
    ]);
  });

  it("refuses on a missing slot too, which the chain's --check lets through to sync", async () => {
    declare();
    const { fetch } = cloudflare(["APP_KEY_A", "API_KEY"]);
    const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, calls(), err.at(-1)]).toEqual([
      [1],
      [],
      "Error: refused to deploy: 1 secret row above not ready, so wrangler built and uploaded nothing",
    ]);
  });

  it("deploys once every declared secret is set, a provided one counting though unverified", async () => {
    declare();
    const { fetch } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, err, calls().map((args) => args[0] === "deploy" && !args.includes("--dry-run"))]).toEqual([[], [], [false, true]]);
  });

  it("deploys beside a stale name and a stale key ring no declaration holds, which it reports and never waits on", async () => {
    declare();
    const { fetch } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY", "OLD_KEY", "APP_KEY_RING"]);
    const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, err, calls().map((args) => args[0] === "deploy" && !args.includes("--dry-run"))]).toEqual([[], [], [false, true]]);
  });

  it("checks the Worker CLOUDFLARE_ENV selects when no --env is passed", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    await run([], deployWith({ fetch, env: { ...READ_ENV, CLOUDFLARE_ENV: "staging" } }));
    expect(sent).toEqual([`GET ${SCRIPTS}/t-staging/secrets`]);
  });

  it("reads CLOUDFLARE_ENV for its hazard checks from the same source as its secrets check", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    const { exits, err } = await run(
      [],
      deployWith({ fetch, env: { ...READ_ENV, CLOUDFLARE_ENV: "staging", WRANGLER_CI_OVERRIDE_NAME: "t-staging" } }),
    );
    expect([exits, err, sent]).toEqual([[], [], [`GET ${SCRIPTS}/t-staging/secrets`]]);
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
      const { exits, err } = await run(["--env", "staging"], deployWith({ fetch, env: BUILDS_ENV }));
      expect([exits, err, sent.toSorted(), argvs()]).toEqual([
        [],
        [],
        [
          `GET ${API}/accounts/acct-built/workers/scripts/t-staging/secrets`,
          `GET ${API}/accounts?per_page=50&page=1`,
          `GET ${API}/memberships?per_page=50&page=1`,
        ],
        [
          [...DRY_RUN, "--env=staging"],
          [...DEPLOY, "--env=staging"],
        ],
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
      const { exits } = await run(["--env", "staging"], deployWith({ fetch, env: BUILDS_ENV }));
      expect([exits, sent]).toEqual([[], [`GET ${API}/accounts/acct-config/workers/scripts/t-staging/secrets`]]);
    });
  });

  it("runs no pre-check, and needs no credential, when no declaration sits beside the config", async () => {
    const { fetch, sent } = cloudflare([]);
    const { exits } = await run([], deployWith({ fetch, env: {} }));
    expect([exits, sent, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
  });

  it("checks against the declaration --secrets names, which the default path never finds", async () => {
    declare("src/secrets.ts");
    const named = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
    const refused = await run(["--secrets", "src/secrets.ts", "--env", "staging"], deployWith({ fetch: named.fetch, env: READ_ENV }));
    const refusedSpawns = calls();
    const unnamed = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
    const deployed = await run(["--env", "staging"], deployWith({ fetch: unnamed.fetch, env: READ_ENV }));
    expect([refused.exits, refusedSpawns, named.sent, refused.err.at(-1), deployed.exits, unnamed.sent, argvs()]).toEqual([
      [1],
      [],
      [`GET ${SCRIPTS}/t-staging/secrets`],
      "Error: refused to deploy: 1 secret row above not ready, so wrangler built and uploaded nothing",
      [],
      [],
      [
        [...DRY_RUN, "--env=staging"],
        [...DEPLOY, "--env=staging"],
      ],
    ]);
  });

  it("refuses a --secrets module that does not exist before any request or spawn, never falling back to the default declaration", async () => {
    declare();
    const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    const { exits, err } = await run(["--secrets", "src/missing.ts"], deployWith({ fetch, env: READ_ENV }));
    expect([exits, calls(), sent, err]).toEqual([
      [1],
      [],
      [],
      ["Error: No secrets declaration at `src/missing.ts` — --secrets names a module that does not exist."],
    ]);
  });
});

describe("forge cf upload and forge cf preview — the same secrets pre-check", () => {
  type Remote = { fetch: typeof globalThis.fetch; env: Record<string, string> };
  const verbs = [
    { word: "upload", create: createUploadCommand, published: UPLOAD },
    { word: "preview", create: createPreviewCommand, published: ["preview"] },
  ];
  const TOKEN = "read-token-never-printed";
  const PROVIDED_VALUE = "sk-live-never-printed";

  function declare(module = "src/app/secrets.ts"): void {
    write({
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", previews: {}, ...SECRETS_BLOCK, env: { staging: SECRETS_BLOCK } }),
      [module]: `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};
export const secrets = defineSecrets({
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

  const ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN, WORKERS_CI: "1" };
  const READY = ["APP_KEY_A", "APP_KEY_B", "API_KEY"];

  for (const { word, create, published } of verbs) {
    const using = (remote: Remote) => (spawnFn?: SpawnSync, cwd?: string) => create(spawnFn, cwd, remote);

    it(`forge cf ${word} refuses before wrangler spawns while the Worker lacks a declared secret, printing no value`, async () => {
      declare();
      const { fetch, sent } = cloudflare(["APP_KEY_A", "APP_KEY_B"]);
      const { exits, out, err } = await run(["--env", "staging"], using({ fetch, env: ENV }));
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
      const { exits, out, err } = await run(["--env", "staging"], using({ fetch, env: ENV }));
      const printed = [...out, ...err].join("\n");
      expect([exits, err, sent, argvs()[1]?.slice(0, published.length), printed.includes(TOKEN), printed.includes(PROVIDED_VALUE)]).toEqual([
        [],
        [],
        [`${SCRIPTS}/t-staging/secrets`],
        published,
        false,
        false,
      ]);
    });

    it(`forge cf ${word} spawns wrangler beside a stale name and a stale key ring no declaration holds`, async () => {
      declare();
      const { fetch } = cloudflare([...READY, "OLD_KEY", "APP_KEY_RING"]);
      const { exits, err } = await run(["--env", "staging"], using({ fetch, env: ENV }));
      expect([exits, err, argvs()[1]?.slice(0, published.length)]).toEqual([[], [], published]);
    });

    it(`forge cf ${word} checks the Worker CLOUDFLARE_ENV selects when no --env is passed, and the top level when none is`, async () => {
      declare();
      const selected = cloudflare(READY);
      await run([], using({ fetch: selected.fetch, env: { ...ENV, CLOUDFLARE_ENV: "staging" } }));
      const top = cloudflare(READY);
      await run([], using({ fetch: top.fetch, env: ENV }));
      expect([selected.sent, top.sent]).toEqual([[`${SCRIPTS}/t-staging/secrets`], [`${SCRIPTS}/t/secrets`]]);
    });

    it(`forge cf ${word} prefers --env over CLOUDFLARE_ENV`, async () => {
      declare();
      const { fetch, sent } = cloudflare(READY);
      await run(["--env", "staging"], using({ fetch, env: { ...ENV, CLOUDFLARE_ENV: "production" } }));
      expect(sent).toEqual([`${SCRIPTS}/t-staging/secrets`]);
    });

    it(`forge cf ${word} runs no pre-check, and needs no credential, when no declaration sits beside the config`, async () => {
      write(config({ previews: {} }));
      const { fetch, sent } = cloudflare([]);
      const { exits } = await run([], using({ fetch, env: { WORKERS_CI: "1" } }));
      expect([exits, sent, argvs()]).toEqual([[], [], [DRY_RUN, published]]);
    });

    it(`forge cf ${word} checks against the declaration --secrets names`, async () => {
      declare("src/secrets.ts");
      const { fetch, sent } = cloudflare(READY);
      const { exits } = await run(["--secrets", "src/secrets.ts"], using({ fetch, env: ENV }));
      expect([exits, sent, argvs()]).toEqual([[], [`${SCRIPTS}/t/secrets`], [DRY_RUN, published]]);
    });
  }
});

function declareForEveryVerb(): void {
  write({
    "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", previews: {}, ...SECRETS_BLOCK, env: { staging: SECRETS_BLOCK } }),
    "src/app/secrets.ts": `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};
export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`,
  });
}

function readyCloudflare(): { fetch: typeof globalThis.fetch; sent: string[] } {
  const sent: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    sent.push(String(input));
    return Response.json({
      success: true,
      errors: [],
      messages: [],
      result: ["APP_KEY_A", "APP_KEY_B", "API_KEY"].map((name) => ({ name, type: "secret_text" })),
    });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const VERBS = [
  { word: "deploy", create: createDeployCommand, published: DEPLOY },
  { word: "upload", create: createUploadCommand, published: UPLOAD },
  { word: "preview", create: createPreviewCommand, published: ["preview"] },
] as const;

type Verb = (typeof VERBS)[number]["word"];

const withRemote =
  (create: (typeof VERBS)[number]["create"], fetch: typeof globalThis.fetch, env: Record<string, string> = {}) =>
  (spawnFn?: SpawnSync, cwd?: string) =>
    create(spawnFn, cwd, { fetch, env: { ...BUILDS_READ_ENV, ...env } });

describe("each deploy verb — never reads `.forge/settings.json`", () => {
  const planted = [
    { name: "a settings file that is not JSON", text: "{ not json" },
    { name: "a settings file naming an env and a secret var", text: JSON.stringify({ dev: { env: "x", vars: { APP_KEY_A: "v" } } }) },
  ];
  const published: Record<Verb, string[]> = { deploy: DEPLOY, upload: UPLOAD, preview: ["preview"] };

  for (const { word, create } of VERBS) {
    for (const { name, text } of planted) {
      it(`forge cf ${word} runs as without it beside ${name}`, async () => {
        write({ ...config({ previews: {} }), ".forge/settings.json": text });
        const { exits, err } = await run([], create);
        expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, published[word]]]);
      });
    }
  }
});

describe("each deploy verb — the flags it takes", () => {
  const everyVerb = [
    "--name x",
    "--worker-name x",
    "--var A:1",
    "--define A:1",
    "--alias a:b",
    "--assets d",
    "--site d",
    "--secrets-file s.json",
    "--env-file e",
    "--dry-run",
    "--outdir x",
    "--metafile x",
    "--no-bundle",
    "--bundle false",
    "--cwd x",
    "-e prod",
    "-c x",
    "--port 1",
    "--with x",
    "--fixtures",
    "--tests",
  ];
  const rows: { word: Verb; argv: string }[] = [
    ...VERBS.flatMap(({ word }) => everyVerb.map((argv) => ({ word, argv }))),
    ...(["deploy", "preview"] as const).flatMap((word) => ["--config x", "--preview-alias x"].map((argv) => ({ word, argv }))),
    ...(["deploy", "upload"] as const).map((word) => ({ word, argv: "--preview-name x" })),
  ];

  for (const { word, argv } of rows) {
    it(`forge cf ${word} refuses \`${argv}\` before any request or spawn`, async () => {
      declareForEveryVerb();
      const { fetch, sent } = readyCloudflare();
      const create = VERBS.find((verb) => verb.word === word)?.create ?? createDeployCommand;
      const flag = argv.split(" ")[0] ?? "";
      const { exits, err } = await run(argv.split(" "), withRemote(create, fetch));
      expect([exits, err.length, err[0]?.startsWith(`Error: Unknown flag: ${flag}.`), calls(), sent]).toEqual([[1], 1, true, [], []]);
    });
  }

  for (const { word, create } of VERBS) {
    const cases = [
      { argv: ["--", "--env", "prod"], got: 2 },
      { argv: ["src/index.ts"], got: 1 },
      { argv: ["--check", "--", "--var", "FORGE_DEV_ORIGINS:x"], got: 2 },
    ];
    for (const { argv, got } of cases) {
      it(`forge cf ${word} refuses \`${argv.join(" ")}\` as arguments before any request or spawn`, async () => {
        declareForEveryVerb();
        const { fetch, sent } = readyCloudflare();
        const { exits, err } = await run(argv, withRemote(create, fetch));
        expect([exits, err, calls(), sent]).toEqual([[1], [`Error: Command "${word}" takes no arguments, got ${got}`], [], []]);
      });
    }
  }

  for (const { word, create, published } of VERBS) {
    it(`forge cf ${word} runs with its own flags once the same app is ready`, async () => {
      declareForEveryVerb();
      const { fetch, sent } = readyCloudflare();
      const { exits, err } = await run(["--env", "staging"], withRemote(create, fetch));
      expect([exits, err, argvs(), sent]).toEqual([
        [],
        [],
        [
          [...DRY_RUN, "--env=staging"],
          [...published, "--env=staging"],
        ],
        [`${SCRIPTS}/t-staging/secrets`],
      ]);
    });
  }
});

describe("each deploy verb — WRANGLER_CI_OVERRIDE_NAME", () => {
  const DETAIL =
    "  Workers Builds sets it to the Worker the build is connected to: rename the config's Worker or reconnect the build, so the Worker wrangler uploads is the one forge judged and checked";
  const elsewhere = (override: string, worker: string): string =>
    `wrangler.jsonc: \`WRANGLER_CI_OVERRIDE_NAME\` names the Worker \`${override}\`, but the config deploys \`${worker}\`, and wrangler would upload to \`${override}\` in its place`;

  for (const override of ["t", ""]) {
    it(`deploys under an override of ${JSON.stringify(override)}`, async () => {
      process.env.WRANGLER_CI_OVERRIDE_NAME = override;
      const { exits, err } = await run([]);
      expect([exits, err, argvs()]).toEqual([[], [], [DRY_RUN, DEPLOY]]);
    });
  }

  it("refuses an override naming another Worker before any request or spawn", async () => {
    declareForEveryVerb();
    const { fetch, sent } = readyCloudflare();
    const { exits, err } = await run([], withRemote(createDeployCommand, fetch, { WRANGLER_CI_OVERRIDE_NAME: "other" }));
    expect([exits, err, calls(), sent]).toEqual([[1], [elsewhere("other", "t"), DETAIL, refusal(1)], [], []]);
  });

  it("matches the override against the selected environment's Worker", async () => {
    write(config({ env: { staging: {} } }));
    process.env.WRANGLER_CI_OVERRIDE_NAME = "t-staging";
    const matched = await run(["--env", "staging"]);
    const matchedSpawns = calls().length;
    spawn.mockClear();
    process.env.WRANGLER_CI_OVERRIDE_NAME = "t";
    const refused = await run(["--env", "staging"]);
    expect([matched.exits, matchedSpawns, refused.exits, refused.err, calls()]).toEqual([
      [],
      2,
      [1],
      [elsewhere("t", "t-staging"), DETAIL, refusal(1)],
      [],
    ]);
  });

  it("matches the override against the Worker CLOUDFLARE_ENV selects", async () => {
    write(config({ env: { staging: {} } }));
    process.env.CLOUDFLARE_ENV = "staging";
    process.env.WRANGLER_CI_OVERRIDE_NAME = "t";
    const { exits, err } = await run([]);
    expect([exits, err, calls()]).toEqual([[1], [elsewhere("t", "t-staging"), DETAIL, refusal(1)], []]);
  });

  it.each([
    ["the top level for an empty CLOUDFLARE_ENV", "", [], "t"],
    ["the environment CLOUDFLARE_ENV selects under an empty --env", "staging", ["--env", ""], "t-staging"],
  ])("matches the override against %s, as wrangler does", async (_what, variable, argv, worker) => {
    write(config({ env: { staging: {} } }));
    process.env.CLOUDFLARE_ENV = variable;
    process.env.WRANGLER_CI_OVERRIDE_NAME = worker;
    const { exits, err } = await run(argv);
    expect([exits, err, calls().length]).toEqual([[], [], 2]);
  });

  it("refuses an override it cannot match, since the config declares no such environment", async () => {
    write(config({ env: { staging: {} } }));
    process.env.WRANGLER_CI_OVERRIDE_NAME = "x";
    const { exits, err } = await run(["--env", "nope"]);
    expect([exits, err, calls()]).toEqual([
      [1],
      [
        "wrangler.jsonc: `WRANGLER_CI_OVERRIDE_NAME` names the Worker `x`, but the config declares no environment `nope` to match it against",
        DETAIL,
        refusal(1),
      ],
      [],
    ]);
  });

  for (const { word, create } of [
    { word: "upload", create: createUploadCommand },
    { word: "preview", create: createPreviewCommand },
  ]) {
    it(`forge cf ${word} refuses an override naming another Worker`, async () => {
      write(config({ previews: {} }));
      process.env.WRANGLER_CI_OVERRIDE_NAME = "other";
      const { exits, err } = await run([], create);
      expect([exits, err, calls()]).toEqual([[1], [elsewhere("other", "t"), DETAIL, refusal(1, word)], []]);
    });
  }
});

for (const { local, serves } of [
  { local: "test", serves: "forge cf dev --tests" },
  { local: "dev", serves: "forge cf dev" },
]) {
  describe(`each deploy verb — the local ${local} environment`, () => {
    const LOCAL = [
      `wrangler.jsonc: \`env.${local}\` is the environment \`${serves}\` serves, and nothing deploys it`,
      "  deploy the top level or a deployed environment's --env",
    ];
    const declared = (): void => write(config({ previews: {}, env: { [local]: { previews: {} }, production: { previews: {} } } }));

    for (const { word, create, argv } of [
      { word: "deploy", create: createDeployCommand, argv: ["--env", local, "--check"] },
      { word: "upload", create: createUploadCommand, argv: ["--env", local] },
      { word: "preview", create: createPreviewCommand, argv: ["--env", local] },
    ]) {
      it(`forge cf ${word} ${argv.join(" ")} is refused, spawning no wrangler`, async () => {
        declared();
        const { exits, err } = await run(argv, create);
        expect([exits, err, calls()]).toEqual([[1], [...LOCAL, refusal(1, word)], []]);
      });
    }

    it(`refuses \`${local}\` selected by CLOUDFLARE_ENV the same way`, async () => {
      declared();
      process.env.CLOUDFLARE_ENV = local;
      const { exits, err } = await run([]);
      expect([exits, err, calls()]).toEqual([[1], [...LOCAL, refusal(1)], []]);
    });

    it("deploys --env production", async () => {
      declared();
      const { exits, err } = await run(["--env", "production"]);
      expect([exits, err, argvs()]).toEqual([
        [],
        [],
        [
          [...DRY_RUN, "--env=production"],
          [...DEPLOY, "--env=production"],
        ],
      ]);
    });

    it("names only the local environment under WRANGLER_CI_OVERRIDE_NAME, not an undeclared one", async () => {
      write(config({ env: { production: {} } }));
      process.env.WRANGLER_CI_OVERRIDE_NAME = "other";
      const { exits, err } = await run(["--env", local]);
      expect([exits, err, calls()]).toEqual([[1], [...LOCAL, refusal(1)], []]);
    });
  });
}
