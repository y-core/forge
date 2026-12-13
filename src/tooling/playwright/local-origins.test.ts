import { describe, expect, it } from "bun:test";

import { enableLocalOriginsWith } from "./local-origins";
import type { LocalOrigin, LocalOriginNetwork, PlaywrightEnv } from "./types";

const ENDPOINT = "ws://playwright.test:3000/";
const COMPAT = "ws://compat.test:3000/";
const PRIMARY = { PW_TEST_CONNECT_WS_ENDPOINT: ENDPOINT, PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" };

function enable(env: PlaywrightEnv, origins: readonly LocalOrigin[] = []): { network: LocalOriginNetwork; installs: number } {
  let installs = 0;
  const network = enableLocalOriginsWith(env, origins, () => void installs++);
  return { network, installs };
}

function refusal(env: PlaywrightEnv, origins: readonly LocalOrigin[]): { message: string; installs: number } {
  let installs = 0;
  try {
    enableLocalOriginsWith(env, origins, () => void installs++);
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error), installs };
  }
  return { message: "did not throw", installs };
}

const notLocal = (origin: string): string =>
  `\`${origin}\` is not a local origin: name a serialized https origin on a \`*.localhost\` host, with its port`;

describe("enableLocalOriginsWith — the primary connection", () => {
  const exposed: { given: string | undefined; expected: string }[] = [
    { given: undefined, expected: "<loopback>" },
    { given: "", expected: "<loopback>" },
    { given: "*.test", expected: "*.test,<loopback>" },
    { given: "<loopback>", expected: "<loopback>" },
    { given: "*", expected: "*" },
    { given: "*.test,<loopback>", expected: "*.test,<loopback>" },
  ];
  for (const { given, expected } of exposed) {
    it(`exposes ${JSON.stringify(expected)} when PW_TEST_CONNECT_EXPOSE_NETWORK is ${JSON.stringify(given ?? null)}`, () => {
      expect(enable({ ...PRIMARY, PW_TEST_CONNECT_EXPOSE_NETWORK: given }).network.connectOptions).toEqual({
        wsEndpoint: ENDPOINT,
        exposeNetwork: expected,
      });
    });
  }

  it("carries the primary's headers", () => {
    expect(enable({ ...PRIMARY, PW_TEST_CONNECT_HEADERS: '{"x-token":"abc"}' }).network.connectOptions).toEqual({
      wsEndpoint: ENDPOINT,
      exposeNetwork: "<loopback>",
      headers: { "x-token": "abc" },
    });
  });

  it("throws readPlaywrightServers' message with PW_TEST_CONNECT_WS_ENDPOINT unset, installing nothing", () => {
    expect(refusal({ PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" }, [])).toEqual({
      message: "PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL",
      installs: 0,
    });
  });
});

describe("enableLocalOriginsWith — the compat connection", () => {
  it("is undefined with no compat endpoint", () => {
    expect(enable(PRIMARY).network.compat).toBe(undefined);
  });

  const exposed: { given: string | undefined; expected: string }[] = [
    { given: undefined, expected: "<loopback>" },
    { given: "*.test", expected: "*.test,<loopback>" },
    { given: "<loopback>", expected: "<loopback>" },
    { given: "*", expected: "*" },
  ];
  for (const { given, expected } of exposed) {
    it(`exposes ${JSON.stringify(expected)} when PW_TEST_CONNECT_EXPOSE_NETWORK is ${JSON.stringify(given ?? null)}`, () => {
      expect(enable({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_EXPOSE_NETWORK: given }).network.compat).toEqual({
        wsEndpoint: COMPAT,
        exposeNetwork: expected,
      });
    });
  }

  it("carries the headers", () => {
    expect(enable({ ...PRIMARY, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_HEADERS: '{"a":"b"}' }).network.compat).toEqual({
      wsEndpoint: COMPAT,
      exposeNetwork: "<loopback>",
      headers: { a: "b" },
    });
  });
});

describe("enableLocalOriginsWith — the web servers", () => {
  it("starts one server per origin, in order, on its port and in its cwd", () => {
    const origins: LocalOrigin[] = [
      { origin: "https://app.localhost:8790", command: "forge cf dev --port 8790", cwd: "apps/app" },
      { origin: "https://auth.localhost:8791", command: "forge cf dev --port 8791" },
      { origin: "https://api.localhost:8792", command: "serve" },
    ];
    expect(enable(PRIMARY, origins).network.webServer).toEqual([
      { command: "forge cf dev --port 8790", port: 8790, cwd: "apps/app" },
      { command: "forge cf dev --port 8791", port: 8791 },
      { command: "serve", port: 8792 },
    ]);
  });

  it("installs the loopback lookup once with origins", () => {
    expect(enable(PRIMARY, [{ origin: "https://app.localhost:8790", command: "x" }]).installs).toBe(1);
  });

  it("installs the loopback lookup once with none", () => {
    expect(enable(PRIMARY, [])).toEqual({
      network: { connectOptions: { wsEndpoint: ENDPOINT, exposeNetwork: "<loopback>" }, compat: undefined, webServer: [] },
      installs: 1,
    });
  });
});

describe("enableLocalOriginsWith — an origin it refuses", () => {
  const refused: { name: string; origin: string }[] = [
    { name: "an http scheme", origin: "http://app.localhost:8790" },
    { name: "a host outside localhost", origin: "https://app.example.test:8790" },
    { name: "a bare localhost host", origin: "https://localhost:8790" },
    { name: "an empty label before localhost", origin: "https://.localhost:8790" },
    { name: "a host ending in localhost without the dot", origin: "https://applocalhost:8790" },
    { name: "a missing port", origin: "https://app.localhost" },
    { name: "a path", origin: "https://app.localhost:8790/app" },
    { name: "a trailing slash", origin: "https://app.localhost:8790/" },
    { name: "an upper-case host", origin: "https://App.localhost:8790" },
    { name: "a value that is no URL", origin: "app.localhost:8790" },
  ];
  for (const { name, origin } of refused) {
    it(`throws naming ${origin}, ${name}, installing nothing`, () => {
      expect(refusal(PRIMARY, [{ origin, command: "x" }])).toEqual({ message: notLocal(origin), installs: 0 });
    });
  }

  it("throws naming the second origin on a repeated host, installing nothing", () => {
    const origins = [
      { origin: "https://app.localhost:8790", command: "a" },
      { origin: "https://app.localhost:8791", command: "b" },
    ];
    expect(refusal(PRIMARY, origins)).toEqual({
      message: "`https://app.localhost:8791` repeats the host `app.localhost`: give each Worker its own host",
      installs: 0,
    });
  });

  it("throws naming the second origin on a repeated port, installing nothing", () => {
    const origins = [
      { origin: "https://app.localhost:8790", command: "a" },
      { origin: "https://auth.localhost:8790", command: "b" },
    ];
    expect(refusal(PRIMARY, origins)).toEqual({
      message: "`https://auth.localhost:8790` repeats the port 8790: give each Worker its own port",
      installs: 0,
    });
  });
});
