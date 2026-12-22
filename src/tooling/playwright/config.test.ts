import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { composeDevProfile, readDevSettings } from "../cf/dev/settings";
import { createBrowserStep, createCrossEngineStep, createWorkerdStep } from "../gate/builders";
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
import { isPlaywrightProbe as isProbe } from "./probe";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { readPlaywrightServers as readServers } from "./servers";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function serverCommand(dir: string): string {
  return `'${join(dir, "node_modules", ".bin", "forge")}' cf dev --tests`;
}

function appRoot(settings?: unknown): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "forge-test-server-")));
  roots.push(dir);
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
    expect(readTestServer(dir)).toEqual({ command: serverCommand(dir), port: 8788, baseURL: "https://127.0.0.1:8788", ignoreHTTPSErrors: true });
  });

  it("reports the port and host a tests section sets", () => {
    const dir = appRoot({ tests: { port: 9100, ip: "localhost" } });
    expect(readTestServer(dir)).toEqual({ command: serverCommand(dir), port: 9100, baseURL: "https://localhost:9100", ignoreHTTPSErrors: true });
  });

  it("ignores a dev section", () => {
    const dir = appRoot({ dev: { origin: "https://app.devbox.test", liveReload: false } });
    expect(readTestServer(dir)).toEqual({ command: serverCommand(dir), port: 8788, baseURL: "https://127.0.0.1:8788", ignoreHTTPSErrors: true });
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

  it("quotes a root holding a space and a single quote, so the shell runs that root's forge whole", () => {
    const root = join(appRoot(), "my app's root");
    const bin = join(root, "node_modules", ".bin", "forge");
    mkdirSync(dirname(bin), { recursive: true });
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
