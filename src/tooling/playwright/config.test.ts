import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { buildDevProfile, readDevSettings } from "../cf/dev/settings";
import { createBrowserStep, createCrossEngineStep, createWorkerdStep } from "../gate/builders";
import {
  createChromiumProject,
  createCrossEngineProjects,
  readPlaywrightServers,
  readTestServer,
  isWorkerdOnlyRun,
  createWorkerdProject,
} from "./config";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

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
const PRIMARY = { PW_TEST_CONNECT_WS_ENDPOINT: ENDPOINT, PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" };

describe("readPlaywrightServers", () => {
  for (const endpoint of [undefined, ""]) {
    it(`throws with PW_TEST_CONNECT_WS_ENDPOINT ${endpoint === undefined ? "unset" : "empty"}`, () => {
      expect(() => readPlaywrightServers({ ...PRIMARY, PW_TEST_CONNECT_WS_ENDPOINT: endpoint })).toThrow(
        "PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL",
      );
    });
  }

  for (const maxClients of [undefined, "", "six", "2.5", "0", "-1"]) {
    it(`throws with PLAYWRIGHT_SERVER_MAX_CLIENTS ${JSON.stringify(maxClients ?? null)}`, () => {
      expect(() => readPlaywrightServers({ ...PRIMARY, PLAYWRIGHT_SERVER_MAX_CLIENTS: maxClients })).toThrow(
        "PLAYWRIGHT_SERVER_MAX_CLIENTS must be the Playwright container's --max-clients, a positive integer",
      );
    });
  }

  it("reads the client limit as a number", () => {
    expect(readPlaywrightServers(PRIMARY).maxClients).toBe(6);
  });

  for (const compat of [undefined, ""]) {
    it(`names no compat server with PLAYWRIGHT_COMPAT_WS_ENDPOINT ${compat === undefined ? "unset" : "empty"}`, () => {
      expect(
        readPlaywrightServers({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: compat, PW_TEST_CONNECT_EXPOSE_NETWORK: "<loopback>" }).compat,
      ).toBe(undefined);
    });
  }

  it("connects to the compat endpoint alone when no network or headers are stated", () => {
    expect(readPlaywrightServers({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT }).compat).toEqual({ wsEndpoint: COMPAT });
  });

  it("restates the exposed network and the headers on the compat connection", () => {
    const compat = readPlaywrightServers({
      ...PRIMARY,
      PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT,
      PW_TEST_CONNECT_EXPOSE_NETWORK: "<loopback>",
      PW_TEST_CONNECT_HEADERS: '{"x-token":"abc"}',
    }).compat;
    expect(compat).toEqual({ wsEndpoint: COMPAT, exposeNetwork: "<loopback>", headers: { "x-token": "abc" } });
  });

  it("carries the network without headers, and headers without the network", () => {
    const env = { ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT };
    expect(readPlaywrightServers({ ...env, PW_TEST_CONNECT_EXPOSE_NETWORK: "<loopback>" }).compat).toEqual({
      wsEndpoint: COMPAT,
      exposeNetwork: "<loopback>",
    });
    expect(readPlaywrightServers({ ...env, PW_TEST_CONNECT_HEADERS: '{"a":"b"}' }).compat).toEqual({ wsEndpoint: COMPAT, headers: { a: "b" } });
  });

  for (const headers of ['["a"]', '{"a":1}', "null"]) {
    it(`throws on PW_TEST_CONNECT_HEADERS ${headers}, which is no map of header names to strings`, () => {
      expect(() => readPlaywrightServers({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_HEADERS: headers })).toThrow(
        "PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values",
      );
    });
  }

  it("throws the fixed message on PW_TEST_CONNECT_HEADERS that is not JSON, quoting none of the value", () => {
    const headers = "Authorization: Bearer s3cr3t-fragment";
    let thrown: unknown;
    try {
      readPlaywrightServers({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_HEADERS: headers });
    } catch (error) {
      thrown = error;
    }

    expect(thrown instanceof Error ? [thrown.name, thrown.message, thrown.cause] : thrown).toEqual([
      "Error",
      "PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values",
      undefined,
    ]);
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

describe("isWorkerdOnlyRun", () => {
  const cases: readonly [readonly string[], boolean][] = [
    [["node", "playwright", "test", "--project=workerd"], true],
    [["node", "playwright", "test", "--project", "workerd"], true],
    [["node", "playwright", "test", "--project=workerd", "tests/workerd/a.workerd.ts"], true],
    [["node", "playwright", "test", "--project=workerd", "--project", "workerd"], true],
    [["node", "playwright", "test"], false],
    [["node", "playwright", "test", "--project=chromium"], false],
    [["node", "playwright", "test", "--project=workerd", "--project=chromium"], false],
    [["node", "playwright", "test", "--project", "workerd", "--project", "firefox"], false],
    [["node", "playwright", "test", "--project"], false],
    [["node", "playwright", "test", "--project", "workerd", "chromium"], false],
    [["node", "playwright", "test", "--project", "workerd", "workerd", "--list"], true],
    [["node", "playwright", "test", "--list"], false],
  ];

  for (const [argv, expected] of cases) {
    it(`${expected ? "holds" : "does not hold"} for ${argv.slice(3).join(" ") || "a bare run"}`, () => {
      expect(isWorkerdOnlyRun(argv)).toBe(expected);
    });
  }
});

describe("readTestServer", () => {
  it("reports forge's tests profile when no settings file exists", () => {
    expect(readTestServer(appRoot())).toEqual({
      command: "forge cf dev --tests",
      port: 8788,
      baseURL: "https://127.0.0.1:8788",
      ignoreHTTPSErrors: true,
    });
  });

  it("reports the port and host a tests section sets", () => {
    expect(readTestServer(appRoot({ tests: { port: 9100, ip: "localhost" } }))).toEqual({
      command: "forge cf dev --tests",
      port: 9100,
      baseURL: "https://localhost:9100",
      ignoreHTTPSErrors: true,
    });
  });

  it("ignores a dev section", () => {
    expect(readTestServer(appRoot({ dev: { port: 9100, ip: "localhost" } }))).toEqual({
      command: "forge cf dev --tests",
      port: 8788,
      baseURL: "https://127.0.0.1:8788",
      ignoreHTTPSErrors: true,
    });
  });

  it("reports the loopback origin for a server listening on 0.0.0.0", () => {
    expect(readTestServer(appRoot({ tests: { ip: "0.0.0.0" } })).baseURL).toBe("https://127.0.0.1:8788");
  });

  it("reports the origin `forge cf dev --tests` passes as SITE_ORIGIN from the same file", () => {
    const dir = appRoot({ tests: { port: 9200, ip: "10.1.2.3" } });
    const settings = readDevSettings(dir);
    expect([readTestServer(dir).baseURL, settings.ok && buildDevProfile("tests", settings.data).origin]).toEqual([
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
