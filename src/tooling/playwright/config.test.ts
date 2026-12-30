import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

// warden-allow libs-testing-no-config-test — the subject is the repository's specs, which the table's push rows must all run
import { stepsConfig } from "../../../config/steps.config";
import { composeDevProfile, readDevSettings } from "../cf/dev/settings";
import { createBrowserStep, createCrossEngineStep, createWorkerdStep } from "../gate/builders";
import { findPlaywrightEntries } from "../gate/checks/reachable-files-parse";
import { collectFiles } from "../gate/checks/source-scan";
import type { PlaywrightEntryConfig } from "../gate/checks/types";
import { flattenStepTiers } from "../gate/tiers";
import {
  createChromiumProject,
  createCrossEngineProjects,
  enableLocalOrigins,
  readPlaywrightServers,
  readTestServer,
  isProjectOnlyRun,
  isPlaywrightProbe,
  isWorkerdOnlyRun,
  createWorkerdProject,
} from "./config";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { enableLocalOrigins as enableOrigins } from "./local-origins";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { isPlaywrightProbe as isProbe, PLAYWRIGHT_PROBE_VAR } from "./probe";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { readPlaywrightServers as readServers } from "./servers";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function serverCommand(dir: string): string {
  return `'${join(dir, "node_modules", ".bin", "forge")}' cf dev --tests`;
}

function writeWranglerConfig(dir: string, dev?: Record<string, unknown>): void {
  writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify({ name: "app", env: { test: {} }, ...(dev === undefined ? {} : { dev }) }));
}

function appRoot(settings?: unknown, dev?: Record<string, unknown>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "forge-test-server-")));
  roots.push(dir);
  writeWranglerConfig(dir, dev);
  if (settings !== undefined) {
    mkdirSync(join(dir, ".forge"));
    writeFileSync(join(dir, ".forge", "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  }
  return dir;
}

const ENDPOINT = "ws://playwright.test:3000/";
const COMPAT = "ws://compat.test:3000/";

describe("the barrel", () => {
  it("re-exports readPlaywrightServers and enableLocalOrigins from their modules", () => {
    expect([readPlaywrightServers === readServers, enableLocalOrigins === enableOrigins]).toEqual([true, true]);
  });

  it("re-exports isPlaywrightProbe from its module", () => {
    expect(isPlaywrightProbe).toBe(isProbe);
  });

  it("exports isPlaywrightProbe from the built config.node.mjs", async () => {
    const bundle: { isPlaywrightProbe?: typeof isProbe } = await import(pathToFileURL(resolve(import.meta.dir, "config.node.mjs")).href);
    expect([bundle.isPlaywrightProbe?.({ FORGE_PLAYWRIGHT_PROBE: "1" }), bundle.isPlaywrightProbe?.({})]).toEqual([true, false]);
  });
});

describe("the projects", () => {
  const compat = { wsEndpoint: COMPAT };

  it("runs Chromium on the full browser rather than the headless shell, with the caller's use and fields on top", () => {
    const project = createChromiumProject({ baseURL: "https://127.0.0.1:8788" }, { testDir: "tests/browser" });
    expect([project.name, project.testDir, project.use?.channel, project.use?.baseURL]).toEqual([
      "chromium",
      "tests/browser",
      "chromium",
      "https://127.0.0.1:8788",
    ]);
    expect(project.use?.userAgent).toContain("Chrome");
  });

  it("declares Firefox and WebKit on the compat connection, which the caller's use cannot displace", () => {
    const projects = createCrossEngineProjects(
      compat,
      { connectOptions: { wsEndpoint: ENDPOINT }, baseURL: "https://x.test" },
      { grep: /@cross-engine/ },
    );
    expect(projects.map((project) => [project.name, project.use?.connectOptions, project.use?.baseURL, project.grep])).toEqual([
      ["firefox", compat, "https://x.test", /@cross-engine/],
      ["webkit", compat, "https://x.test", /@cross-engine/],
    ]);
    expect(projects.map((project) => project.use?.defaultBrowserType)).toEqual(["firefox", "webkit"]);
  });

  it("declares no cross-engine project when no compat server is named", () => {
    expect(createCrossEngineProjects(undefined, { baseURL: "https://x.test" })).toEqual([]);
  });

  it("runs the workerd set one spec at a time from tests/workerd, unless the caller moves it", () => {
    expect(createWorkerdProject()).toEqual({ name: "workerd", testDir: "tests/workerd", testMatch: "**/*.workerd.ts", fullyParallel: false });
    expect(createWorkerdProject({ timeout: 60_000 }).timeout).toBe(60_000);
  });

  it("names each project as the gate's Playwright rows select it", () => {
    const selected = [createBrowserStep(), createCrossEngineStep(), createWorkerdStep()].flatMap((step) =>
      (step.cmd ?? []).filter((arg) => arg.startsWith("--project=")).map((arg) => arg.slice("--project=".length)),
    );
    const declared = [createChromiumProject(), ...createCrossEngineProjects(compat), createWorkerdProject()].map((project) => project.name);
    expect(declared).toEqual(selected);
  });
});

describe("forge's push rows over its own specs", () => {
  type Project = NonNullable<PlaywrightEntryConfig["projects"]>[number] & { name?: string; grep?: unknown };

  const root = resolve(import.meta.dir, "../../..");
  const SPEC_PATTERNS = [/^src\/.*\.browser\.ts$/, /^tests\/workerd\/.*\.workerd\.ts$/];

  async function loadConfigUnderProbe(): Promise<Omit<PlaywrightEntryConfig, "projects"> & { projects: readonly Project[] }> {
    const before = process.env[PLAYWRIGHT_PROBE_VAR];
    process.env[PLAYWRIGHT_PROBE_VAR] = "1";
    try {
      const loaded = (await import(pathToFileURL(join(root, "playwright.config.ts")).href)) as { default: PlaywrightEntryConfig };
      return { ...loaded.default, projects: loaded.default.projects ?? [] };
    } finally {
      if (before === undefined) delete process.env[PLAYWRIGHT_PROBE_VAR];
      else process.env[PLAYWRIGHT_PROBE_VAR] = before;
    }
  }

  const projectsAndExtraArgs = flattenStepTiers({ push: stepsConfig.tiers.push ?? [] })
    .flatMap((step) => (step.cmd?.[0] === "playwright" ? step.cmd.slice(2) : []))
    .map((arg) => arg.replace(/^--project=/, ""));

  const files = ["src", "tests", "warden", "config", "scripts"].flatMap((dir) => collectFiles(root, dir, (name) => /\.[cm]?[jt]sx?$/.test(name)));

  function registersPlaywrightTests(file: string): boolean {
    const source = readFileSync(join(root, file), "utf-8");
    return /^\s*test(?:\.describe(?:\.\w+)?)?\(/m.test(source) && !source.includes('from "bun:test"');
  }

  it("select each project playwright.config.ts declares exactly once", async () => {
    const { projects } = await loadConfigUnderProbe();

    expect([...projectsAndExtraArgs].sort()).toEqual(projects.map((project) => project.name ?? "").sort());
  });

  it.each(SPEC_PATTERNS)("run every spec matching %p whole, in a project that keeps no case back by its tag", async (pattern) => {
    const config = await loadConfigUnderProbe();
    const whole = config.projects.filter((project) => projectsAndExtraArgs.includes(project.name ?? "") && project.grep === undefined);
    const run = new Set(
      findPlaywrightEntries(root, "playwright.config.ts", { ...config, projects: whole }, new Set(files)).map((entry) => entry.file),
    );
    const specs = files.filter((file) => pattern.test(file));

    expect(specs).not.toEqual([]);
    expect(specs.filter((file) => !run.has(file))).toEqual([]);
  });

  it("miss no Playwright spec under another name or directory", () => {
    const specs = files.filter(registersPlaywrightTests);

    expect(specs).not.toEqual([]);
    expect(specs.filter((file) => !SPEC_PATTERNS.some((pattern) => pattern.test(file)))).toEqual([]);
  });
});

const OTHER = "chromium";

function projectRunCases(project: string): readonly [readonly string[], boolean][] {
  const run = (...tail: string[]): string[] => ["node", "playwright", "test", ...tail];
  return [
    [run(`--project=${project}`), true],
    [run("--project", project), true],
    [run(`--project=${project}`, "tests/x.ts"), true],
    [run(`--project=${project}`, "--project", project), true],
    [run(), false],
    [run(`--project=${OTHER}`), false],
    [run(`--project=${project}`, `--project=${OTHER}`), false],
    [run("--project", project, "--project", OTHER), false],
    [run("--project"), false],
    [run("--project", project, OTHER), false],
    [run("--project", project, project, "--list"), true],
    [run("--list"), false],
    [run(`--project=${project},${OTHER}`), false],
    [run(`--project=${project},${project}`), false],
    [run(`--project=${project}-extra`), false],
    [run(`--project=${project.toUpperCase()}`), true],
    [run("--project", `${project[0]?.toUpperCase()}${project.slice(1)}`, project), true],
    [run(`--project=${project.slice(0, 4)}*`), false],
    [run(`--project=${project}*`), false],
    [run("--project=*"), false],
    [run(`--project=${project}`, `--project=${project.slice(0, 4)}*`), false],
  ];
}

describe("isProjectOnlyRun", () => {
  for (const project of ["workerd", "integration"]) {
    for (const [argv, expected] of projectRunCases(project)) {
      it(`${expected ? "holds" : "does not hold"} for ${project} with ${argv.slice(3).join(" ") || "a bare run"}`, () => {
        expect(isProjectOnlyRun(argv, project)).toBe(expected);
      });
    }
  }
});

describe("isWorkerdOnlyRun", () => {
  it("answers as isProjectOnlyRun for the workerd project", () => {
    const cases = projectRunCases("workerd");
    expect(cases.map(([argv]) => isWorkerdOnlyRun(argv))).toEqual(cases.map(([argv]) => isProjectOnlyRun(argv, "workerd")));
  });
});

describe("readTestServer", () => {
  it("reports forge's tests profile when no settings file exists", () => {
    const dir = appRoot();
    expect(readTestServer(dir)).toEqual({
      command: serverCommand(dir),
      port: 8788,
      baseURL: "https://127.0.0.1:8788",
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
    });
  });

  it("reports the port and host a tests section sets", () => {
    const dir = appRoot({ tests: { port: 9100, ip: "localhost" } });
    expect(readTestServer(dir)).toEqual({
      command: serverCommand(dir),
      port: 9100,
      baseURL: "https://localhost:9100",
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
    });
  });

  it("ignores a dev section", () => {
    const dir = appRoot({ dev: { origin: "https://app.devbox.test", liveReload: false } });
    expect(readTestServer(dir)).toEqual({
      command: serverCommand(dir),
      port: 8788,
      baseURL: "https://127.0.0.1:8788",
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
    });
  });

  it("runs each root's own forge, by its absolute path", () => {
    const app = appRoot();
    const auth = appRoot({ tests: { port: 9100 } });
    expect([readTestServer(app).command, readTestServer(auth).command]).toEqual([serverCommand(app), serverCommand(auth)]);
  });

  it("names a relative root's forge by its absolute path", () => {
    const dir = appRoot();
    const before = process.cwd();
    try {
      process.chdir(dirname(dir));
      expect(readTestServer(basename(dir)).command).toBe(serverCommand(dir));
    } finally {
      process.chdir(before);
    }
  });

  it("runs forgeRoot's forge for a fixture root with no install, still reading and refusing the fixture's own config", () => {
    const app = appRoot();
    const fixture = join(app, "tests", "fixture");
    mkdirSync(fixture, { recursive: true });
    writeWranglerConfig(fixture);
    expect(readTestServer(fixture, { forgeRoot: app }).command).toBe(serverCommand(app));

    const clashing = join(app, "tests", "clashing");
    mkdirSync(clashing, { recursive: true });
    writeWranglerConfig(clashing, { port: 8788, local_protocol: "https" });
    expect(() => readTestServer(clashing, { forgeRoot: app })).toThrow("`dev` and `tests` would both serve port 8788");

    const insecure = appRoot({ tests: { origin: "http://app.devbox.test" } });
    expect(() => readTestServer(insecure, { forgeRoot: app })).toThrow("`tests.origin` must be an https origin");
  });

  it("serves the fixture's own tests profile and the override's flags while running forgeRoot's forge", () => {
    const app = appRoot({ tests: { port: 9200 } });
    const fixture = join(app, "tests", "relying");
    mkdirSync(join(fixture, ".forge"), { recursive: true });
    writeWranglerConfig(fixture);
    writeFileSync(join(fixture, ".forge", "settings.json"), JSON.stringify({ tests: { port: 9100, ip: "localhost" } }));
    expect([
      readTestServer(fixture, { forgeRoot: app }),
      readTestServer(fixture, { forgeRoot: app, origin: "https://rp.localhost:8791", port: 8791 }),
    ]).toEqual([
      { command: serverCommand(app), port: 9100, baseURL: "https://localhost:9100", ignoreHTTPSErrors: true, reuseExistingServer: false },
      {
        command: `${serverCommand(app)} --origin 'https://rp.localhost:8791' --port 8791`,
        port: 8791,
        baseURL: "https://rp.localhost:8791",
        ignoreHTTPSErrors: true,
        reuseExistingServer: false,
      },
    ]);
  });

  it("names a relative forgeRoot's forge by its absolute path", () => {
    const app = appRoot();
    const fixture = join(app, "tests", "fixture");
    mkdirSync(fixture, { recursive: true });
    writeWranglerConfig(fixture);
    const before = process.cwd();
    try {
      process.chdir(dirname(app));
      expect(readTestServer(fixture, { forgeRoot: basename(app) }).command).toBe(serverCommand(app));
    } finally {
      process.chdir(before);
    }
  });

  it("quotes a root holding a space and a single quote, so the shell runs that root's forge whole", () => {
    const root = join(appRoot(), "my app's root");
    const bin = join(root, "node_modules", ".bin", "forge");
    mkdirSync(dirname(bin), { recursive: true });
    writeWranglerConfig(root);
    writeFileSync(bin, '#!/bin/sh\necho "ran $*"\n');
    chmodSync(bin, 0o755);
    const run = spawnSync("sh", ["-c", readTestServer(root).command], { encoding: "utf-8" });
    expect([run.status, run.stdout]).toEqual([0, "ran cf dev --tests\n"]);
  });

  it("reports the loopback origin for a server listening on 0.0.0.0", () => {
    expect(readTestServer(appRoot({ tests: { ip: "0.0.0.0" } })).baseURL).toBe("https://127.0.0.1:8788");
  });

  it("reports the origin `forge cf dev --tests` passes as SITE_ORIGIN from the same file", () => {
    const dir = appRoot({ tests: { port: 9200, ip: "10.1.2.3" } });
    const settings = readDevSettings(dir);
    expect([readTestServer(dir).baseURL, settings.ok && composeDevProfile("tests", settings.data).origin]).toEqual([
      "https://10.1.2.3:9200",
      "https://10.1.2.3:9200",
    ]);
  });

  it("reports a tests section's origin as baseURL and the port served on as port", () => {
    const server = readTestServer(appRoot({ tests: { port: 9200, origin: "https://app.devbox.test" } }));
    expect([server.port, server.baseURL]).toEqual([9200, "https://app.devbox.test"]);
  });

  it("reports a tests section's origin normalized as forge cf dev normalizes it", () => {
    expect(readTestServer(appRoot({ tests: { origin: "https://App.Devbox.Test:443/" } })).baseURL).toBe("https://app.devbox.test");
  });

  it("throws forge cf dev's refusal on a tests origin that is not https", () => {
    expect(() => readTestServer(appRoot({ tests: { origin: "http://app.devbox.test" } }))).toThrow(
      new Error(
        [
          "`.forge/settings.json` holds settings forge cf dev cannot use:",
          "  `tests.origin` must be an https origin, with no path, query, fragment or userinfo",
          "fix them, or delete the file to serve forge's defaults",
        ].join("\n"),
      ),
    );
  });

  it("throws forge cf dev's refusal on a dev.port, which the wrangler config's `dev` block holds", () => {
    expect(() => readTestServer(appRoot({ dev: { port: 8788 } }))).toThrow(
      new Error(
        "`.forge/settings.json` holds settings forge cf dev cannot use:\n  `dev.port` is not a setting: set `port` in the wrangler config's `dev` block, which devctl routes by\nfix them, or delete the file to serve forge's defaults",
      ),
    );
  });

  it("throws forge cf dev's refusal on a settings file that is not JSON", () => {
    expect(() => readTestServer(appRoot("{ not json"))).toThrow(
      new Error("`.forge/settings.json` cannot be read as JSON: fix it, or delete it to serve forge's defaults"),
    );
  });

  it("throws naming the refused key and never its value", () => {
    expect(() => readTestServer(appRoot({ tests: { port: "secret-sentinel" } }))).toThrow(
      new Error(
        [
          "`.forge/settings.json` holds settings forge cf dev cannot use:",
          "  `tests.port` must be a whole number from 1 to 65535",
          "fix them, or delete the file to serve forge's defaults",
        ].join("\n"),
      ),
    );
  });

  it("throws forge cf dev's refusal on a tests port that forge's default dev port holds", () => {
    expect(() => readTestServer(appRoot({ tests: { port: 8787 } }))).toThrow(
      new Error(
        "`dev` and `tests` would both serve port 8787 (`dev` from forge's default, `tests` from `.forge/settings.json`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ),
    );
  });

  it("serves an override's port and origin past a `dev` block holding the default tests port, and passes them in `command`", () => {
    const dir = appRoot(undefined, { port: 8788, local_protocol: "https" });
    expect(() => readTestServer(dir)).toThrow("`dev` and `tests` would both serve port 8788");
    expect(readTestServer(dir, { origin: "https://auth.localhost:8790", port: 8790 })).toEqual({
      command: `${serverCommand(dir)} --origin 'https://auth.localhost:8790' --port 8790`,
      port: 8790,
      baseURL: "https://auth.localhost:8790",
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
    });
  });

  it("throws forge cf dev's `--port` and `--origin` refusals for flags it would refuse", () => {
    expect(() => readTestServer(appRoot(), { origin: "http://a.localhost:8790/path", port: 70000 })).toThrow(
      "`--port` must be a whole number from 1 to 65535\n`--origin` must be an https origin, with no path, query, fragment or userinfo",
    );
  });

  it("normalizes an override origin, as forge cf dev does, for `baseURL` and `--origin`", () => {
    const dir = appRoot();
    const server = readTestServer(dir, { origin: "https://a.localhost:8790/", port: 8790 });
    expect([server.baseURL, server.command]).toEqual([
      "https://a.localhost:8790",
      `${serverCommand(dir)} --origin 'https://a.localhost:8790' --port 8790`,
    ]);
  });

  it("throws forge cf dev's refusal on an override port the `dev` block holds", () => {
    expect(() => readTestServer(appRoot(undefined, { port: 8790, local_protocol: "https" }), { port: 8790 })).toThrow(
      "`dev` and `tests` would both serve port 8790",
    );
  });

  it("throws forge cf dev's refusal on a tests port the wrangler config's `dev` block holds", () => {
    expect(() => readTestServer(appRoot({ tests: { port: 9100 } }, { port: 9100, local_protocol: "https" }))).toThrow(
      new Error(
        "`dev` and `tests` would both serve port 9100 (`dev` from the wrangler config's `dev` block, `tests` from `.forge/settings.json`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
      ),
    );
  });

  it("throws forge cf dev's refusal on an http `dev` block", () => {
    expect(() => readTestServer(appRoot(undefined, { port: 8787, local_protocol: "http" }))).toThrow(
      new Error(
        'the wrangler config\'s `dev.local_protocol` must be `"https"`: forge cf dev serves only https, and devctl dials the scheme the block names',
      ),
    );
  });

  it("throws forge cf dev's refusal on a wrangler config that declares no env.test", () => {
    const dir = appRoot();
    writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify({ name: "app" }));
    expect(() => readTestServer(dir)).toThrow(
      new Error(
        "`forge cf dev --tests` serves `env.test`, which the wrangler config does not declare: declare `env.test` with the bindings and `vars` a test run needs, each root's selector among them, and a `secrets.required` listing every declared secret, the optional ones included",
      ),
    );
  });

  it("throws forge cf dev's refusal on a wrangler config a build tool redirects to", () => {
    const dir = appRoot();
    mkdirSync(join(dir, ".wrangler", "deploy"), { recursive: true });
    writeFileSync(join(dir, ".wrangler", "deploy", "config.json"), "{}");
    expect(() => readTestServer(dir)).toThrow("`.wrangler/deploy/config.json` redirects wrangler");
  });

  it("throws forge cf dev's refusal on a root with no wrangler config", () => {
    const dir = appRoot();
    rmSync(join(dir, "wrangler.jsonc"));
    expect(() => readTestServer(dir)).toThrow(
      "no `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` here, so there is no deploy config to judge",
    );
  });

  it("reads under the working directory when given no root", () => {
    const dir = appRoot({ tests: { port: 9300 } });
    const before = process.cwd();
    try {
      process.chdir(dir);
      expect(readTestServer().port).toBe(9300);
    } finally {
      process.chdir(before);
    }
  });
});
