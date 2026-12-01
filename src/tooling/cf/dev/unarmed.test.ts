import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { DeployHazard, WranglerConfig } from "../types";
import { ARMED_BANNER, ARMED_MARKER } from "./armed";
import { configHazards, environmentHazards, UNARMED_DETAIL } from "./unarmed";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-unarmed-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function readable(file: string): boolean {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}

const messages = (hazards: readonly DeployHazard[]): string[] => hazards.map((hazard) => hazard.message);

const SHELL = "`WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, so a deploy from this shell bundles every development module";

const fileMessage = (rel: string): string =>
  `\`${rel}\` sets \`WRANGLER_BUILD_CONDITIONS\` with \`forge-dev\`, and wrangler loads it into every deploy`;

describe("environmentHazards — the deploying shell", () => {
  for (const conditions of ["forge-dev", "workerd,worker,browser,forge-dev", " workerd , forge-dev "]) {
    it(`refuses a shell whose \`WRANGLER_BUILD_CONDITIONS\` is \`${conditions}\`, naming the variable`, () => {
      expect(environmentHazards(fixture(), { WRANGLER_BUILD_CONDITIONS: conditions }, [])).toEqual([
        {
          message: SHELL,
          rule: "forge-cf-no-ambient-dev-condition",
          detail: [
            "`forge cf dev` sets `forge-dev` in its child process only, so an exported variable that carries it is one a deploy inherits",
            "unset `WRANGLER_BUILD_CONDITIONS`, or drop `forge-dev` from it",
          ],
        },
      ]);
    });
  }

  for (const env of [{}, { WRANGLER_BUILD_CONDITIONS: "workerd,worker" }, { WRANGLER_BUILD_CONDITIONS: "workerd,forge-devtools" }]) {
    it(`passes a shell with ${JSON.stringify(env)}`, () => {
      expect(environmentHazards(fixture(), env, [])).toEqual([]);
    });
  }
});

describe("environmentHazards — the env files wrangler loads", () => {
  it("refuses a root `.env` carrying `forge-dev`, naming the file and the line", () => {
    const root = fixture({ ".env": "A=1\nWRANGLER_BUILD_CONDITIONS=workerd,forge-dev\n" });
    expect(environmentHazards(root, {}, [])).toEqual([
      {
        message: fileMessage(".env"),
        file: ".env",
        line: 2,
        rule: "forge-cf-no-ambient-dev-condition",
        detail: [
          "wrangler reads `.env`, `.env.local` and `.env.<env>[.local]`, or each `--env-file`, into its own environment, so a deploy inherits the condition as it would an exported one",
          "drop `forge-dev` from it",
        ],
      },
    ]);
  });

  it("reads `.env.production.local`, an exported line and a quoted value, in sorted order", () => {
    const root = fixture({
      ".env.production.local": "export WRANGLER_BUILD_CONDITIONS=forge-dev\n",
      ".env": 'WRANGLER_BUILD_CONDITIONS="workerd,forge-dev"\n',
    });
    expect(environmentHazards(root, {}, []).map((hazard) => [hazard.file, hazard.line])).toEqual([
      [".env", 1],
      [".env.production.local", 1],
    ]);
  });

  it("reads an explicit env file first, and a root one it names only once", () => {
    const root = fixture({ "conf/x.env": "WRANGLER_BUILD_CONDITIONS=forge-dev\n", ".env": "WRANGLER_BUILD_CONDITIONS=forge-dev\n" });
    expect(messages(environmentHazards(root, {}, ["conf/x.env", ".env"]))).toEqual([fileMessage("conf/x.env"), fileMessage(".env")]);
  });

  it("passes an env file without `forge-dev`, and skips a missing or unreadable one", () => {
    const root = fixture({ ".env": "WRANGLER_BUILD_CONDITIONS=workerd,forge-devtools\n", ".env.local": "WRANGLER_BUILD_CONDITIONS=forge-dev\n" });
    chmodSync(join(root, ".env.local"), 0o000);
    mkdirSync(join(root, ".env.d"));
    // A superuser reads a file whatever its mode, so the expectation follows what this process can read.
    const unreadable = readable(join(root, ".env.local")) ? [fileMessage(".env.local")] : [];
    expect(messages(environmentHazards(root, {}, ["missing.env"]))).toEqual(unreadable);
  });
});

const judge = (keys: object, files: Record<string, string> = {}): DeployHazard[] =>
  configHazards(fixture(files), "wrangler.jsonc", { name: "app", main: "src/index.ts", ...keys } as WranglerConfig);

describe("configHazards — F, the `__FORGE_DEV__` define", () => {
  for (const value of ["true", "false"]) {
    it(`refuses \`__FORGE_DEV__\` defined as ${value}, at the top level and under an environment`, () => {
      expect(messages(judge({ define: { __FORGE_DEV__: value }, env: { staging: { define: { __FORGE_DEV__: value } } } }))).toEqual([
        "`define` sets `__FORGE_DEV__`, which arms every development module",
        "`env.staging.define` sets `__FORGE_DEV__`, which arms every development module",
      ]);
    });
  }

  it("passes another define", () => {
    expect(judge({ define: { OTHER: "1" } })).toEqual([]);
  });
});

describe("configHazards — G, a development alias", () => {
  it("refuses an alias to a `*.dev.ts` module, once", () => {
    expect(messages(judge({ alias: { x: "./src/x.dev.ts" }, env: { staging: {} } }))).toEqual([
      "`alias.x` substitutes the development module `./src/x.dev.ts`",
    ]);
  });

  it("refuses one an environment states for itself", () => {
    expect(messages(judge({ env: { staging: { alias: { x: "./src/x.dev.ts" } } } }))).toEqual([
      "`env.staging.alias.x` substitutes the development module `./src/x.dev.ts`",
    ]);
  });

  it("passes an alias to a strict module", () => {
    expect(judge({ alias: { x: "./src/x.ts" } })).toEqual([]);
  });
});

describe("configHazards — J, an armed build command", () => {
  it("refuses a `build.command` that builds armed", () => {
    expect(messages(judge({ build: { command: "forge cf build --dev --outdir .forge/p" } }))).toEqual(["`build.command` builds the Worker armed"]);
  });

  it("passes a plain build command", () => {
    expect(judge({ build: { command: "forge assets build" } })).toEqual([]);
  });
});

describe("configHazards — H, an armed artifact a deploy reads", () => {
  const failing: { name: string; keys: object; files?: Record<string, string>; message: string }[] = [
    {
      name: "a `main` under `.forge/`",
      keys: { main: ".forge/preview/index.js" },
      message: "`main` reads an armed artifact — `.forge/preview/index.js`",
    },
    {
      name: "a `main` in a marked directory",
      keys: { main: "dist/index.js" },
      files: { "dist/index.js": "export default {};\n", [`dist/${ARMED_MARKER}`]: "" },
      message: "`main` reads an armed artifact — `dist/index.js`",
    },
    {
      name: "a `main` below a marked directory",
      keys: { main: "dist/w/index.js" },
      files: { "dist/w/index.js": "export default {};\n", [`dist/${ARMED_MARKER}`]: "" },
      message: "`main` reads an armed artifact — `dist/w/index.js`",
    },
    {
      name: "a `main` carrying the banner with no marker",
      keys: { main: "dist/worker.js" },
      files: { "dist/worker.js": `export default {};\n${ARMED_BANNER}\n` },
      message: "`main` reads an armed artifact — `dist/worker.js`",
    },
    {
      name: "an asset directory holding a marker",
      keys: { assets: { directory: "public" } },
      files: { [`public/p/${ARMED_MARKER}`]: "" },
      message: "`assets.directory` holds an armed artifact",
    },
    {
      name: "an asset directory under `.forge/`",
      keys: { assets: { directory: ".forge/site" } },
      message: "`assets.directory` holds an armed artifact",
    },
  ];

  for (const { name, keys, files, message } of failing) {
    it(`refuses ${name}`, () => {
      expect(messages(judge(keys, files))).toEqual([message]);
    });
  }

  it("passes a source `main`, and a built one with neither marker nor banner", () => {
    expect([
      judge({}),
      judge({ main: "dist/index.js", assets: { directory: "public" } }, { "dist/index.js": "export default {};\n", "public/a.txt": "a" }),
    ]).toEqual([[], []]);
  });

  it("reports an inherited `main` once, at the top level", () => {
    expect(messages(judge({ main: ".forge/x/index.js", env: { x: {} } }))).toEqual(["`main` reads an armed artifact — `.forge/x/index.js`"]);
  });

  it("names the config each hazard is about, with the rule that permits no option", () => {
    expect(judge({ main: ".forge/x/index.js" })).toEqual([
      {
        message: "`main` reads an armed artifact — `.forge/x/index.js`",
        file: "wrangler.jsonc",
        rule: "forge-cf-armed-never-deployed",
        detail: [UNARMED_DETAIL],
      },
    ]);
  });
});

describe("configHazards — K, a development-only binding as a var", () => {
  it("refuses `FORGE_DEV_ORIGINS` in the top-level vars and in an environment's", () => {
    expect(messages(judge({ vars: { FORGE_DEV_ORIGINS: "x" }, env: { prod: { vars: { FORGE_DEV_ORIGINS: "y" } } } }))).toEqual([
      "`vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`",
      "`env.prod.vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`",
    ]);
  });

  it("passes another var", () => {
    expect(judge({ vars: { SITE_ORIGIN: "https://example.com" } })).toEqual([]);
  });
});

describe("configHazards — the `previews` block `wrangler preview` builds from", () => {
  it("refuses `__FORGE_DEV__` in its define and `FORGE_DEV_ORIGINS` in its vars, at the top level and in an environment", () => {
    const previews = { define: { __FORGE_DEV__: "true" }, vars: { FORGE_DEV_ORIGINS: "x" } };
    expect(messages(judge({ previews, env: { staging: { previews } } }))).toEqual([
      "`previews.define` sets `__FORGE_DEV__`, which arms every development module",
      "`previews.vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`",
      "`env.staging.previews.define` sets `__FORGE_DEV__`, which arms every development module",
      "`env.staging.previews.vars.FORGE_DEV_ORIGINS` deploys the development-only binding `FORGE_DEV_ORIGINS`",
    ]);
  });

  it("passes a plain `previews` block", () => {
    expect(judge({ previews: { define: { A: "1" }, vars: { SITE_ORIGIN: "x" } } })).toEqual([]);
  });
});

describe("UNARMED_DETAIL", () => {
  it("says no option permits an armed deploy", () => {
    expect(UNARMED_DETAIL).toBe("no deploy may carry a development setting or an armed artifact, and no option permits one");
  });
});
