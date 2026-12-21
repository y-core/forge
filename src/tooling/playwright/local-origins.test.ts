import { describe, expect, it } from "bun:test";

import { enableLocalOriginsWith } from "./local-origins";
import { PROBE_WS_ENDPOINT } from "./probe";
import type { LocalOrigin, LocalOriginNetwork, LocalOriginsOptions, PlaywrightEnv } from "./types";

const ENDPOINT = "ws://playwright.test:3000/";
const COMPAT = "ws://compat.test:3000/";
const PRIMARY = { PW_TEST_CONNECT_WS_ENDPOINT: ENDPOINT, PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" };

const REGISTRY = "/tmp/registry-1";

interface Effects {
  readonly counts: { installs: number; claims: number };
  readonly install: () => void;
  readonly claimRegistry: () => string;
}

function countingEffects(): Effects {
  const counts = { installs: 0, claims: 0 };
  return {
    counts,
    install: () => void counts.installs++,
    claimRegistry: () => {
      counts.claims++;
      return REGISTRY;
    },
  };
}

function enable(
  env: PlaywrightEnv,
  origins: readonly LocalOrigin[] = [],
  options: LocalOriginsOptions = {},
): { network: LocalOriginNetwork; installs: number; claims: number } {
  const effects = countingEffects();
  const network = enableLocalOriginsWith(env, origins, options, effects);
  return { network, ...effects.counts };
}

function refusal(
  env: PlaywrightEnv,
  origins: readonly LocalOrigin[],
  options: LocalOriginsOptions = {},
): { message: string; installs: number; claims: number } {
  const effects = countingEffects();
  try {
    enableLocalOriginsWith(env, origins, options, effects);
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error), ...effects.counts };
  }
  return { message: "did not throw", ...effects.counts };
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
      claims: 0,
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
      claims: 0,
    });
  });

  it("carries an origin's env to its server and adds no env to one without", () => {
    const origins: LocalOrigin[] = [
      { origin: "https://app.localhost:8790", command: "a", env: { A: "1" } },
      { origin: "https://auth.localhost:8791", command: "b" },
    ];
    expect(enable(PRIMARY, origins).network.webServer).toEqual([
      { command: "a", port: 8790, env: { A: "1" } },
      { command: "b", port: 8791 },
    ]);
  });

  it("claims no registry and sets no WRANGLER_REGISTRY_PATH without `registry`", () => {
    const { network, claims } = enable(PRIMARY, [{ origin: "https://app.localhost:8790", command: "a" }], { registry: false });
    expect([network.webServer, claims]).toEqual([[{ command: "a", port: 8790 }], 0]);
  });

  it("claims one registry with `registry` and sets it on every server, over each origin's env", () => {
    const origins: LocalOrigin[] = [
      { origin: "https://app.localhost:8790", command: "a", env: { A: "1" } },
      { origin: "https://auth.localhost:8791", command: "b", cwd: "../auth" },
    ];
    const { network, claims } = enable(PRIMARY, origins, { registry: true });
    expect([network.webServer, claims]).toEqual([
      [
        { command: "a", port: 8790, env: { A: "1", WRANGLER_REGISTRY_PATH: REGISTRY } },
        { command: "b", port: 8791, cwd: "../auth", env: { WRANGLER_REGISTRY_PATH: REGISTRY } },
      ],
      1,
    ]);
  });

  it("claims no registry with `registry` and no origins", () => {
    const { network, installs, claims } = enable(PRIMARY, [], { registry: true });
    expect([network.webServer, installs, claims]).toEqual([[], 1, 0]);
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
      expect(refusal(PRIMARY, [{ origin, command: "x" }])).toEqual({ message: notLocal(origin), installs: 0, claims: 0 });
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
      claims: 0,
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
      claims: 0,
    });
  });

  it("throws with `registry` naming an origin whose env sets WRANGLER_REGISTRY_PATH, installing and claiming nothing", () => {
    const origins: LocalOrigin[] = [
      { origin: "https://auth.localhost:8791", command: "b" },
      { origin: "https://app.localhost:8790", command: "a", env: { WRANGLER_REGISTRY_PATH: "/elsewhere" } },
    ];
    expect(refusal(PRIMARY, origins, { registry: true })).toEqual({
      message: "`https://app.localhost:8790` sets WRANGLER_REGISTRY_PATH in its `env`, which `registry` sets for every server: drop one",
      installs: 0,
      claims: 0,
    });
  });

  it("passes an origin's own WRANGLER_REGISTRY_PATH through without `registry`", () => {
    const origins: LocalOrigin[] = [{ origin: "https://app.localhost:8790", command: "a", env: { WRANGLER_REGISTRY_PATH: "/elsewhere" } }];
    expect(enable(PRIMARY, origins).network.webServer).toEqual([{ command: "a", port: 8790, env: { WRANGLER_REGISTRY_PATH: "/elsewhere" } }]);
  });

  it("claims nothing with `registry` for an origin it refuses as not local", () => {
    const origin = "https://app.example.test:8790";
    expect(refusal(PRIMARY, [{ origin, command: "x" }], { registry: true })).toEqual({ message: notLocal(origin), installs: 0, claims: 0 });
  });
});

describe("enableLocalOriginsWith — under FORGE_PLAYWRIGHT_PROBE", () => {
  const PROBE = { FORGE_PLAYWRIGHT_PROBE: "1" };

  it("answers placeholder connections and the origin's server, installing and claiming nothing even with `registry`", () => {
    const connect = { wsEndpoint: PROBE_WS_ENDPOINT, exposeNetwork: "<loopback>" };
    expect(enable(PROBE, [{ origin: "https://app.localhost:8790", command: "a" }], { registry: true })).toEqual({
      network: { connectOptions: connect, compat: connect, webServer: [{ command: "a", port: 8790 }] },
      installs: 0,
      claims: 0,
    });
  });

  it("answers the placeholder connections over the servers the env names", () => {
    const connect = { wsEndpoint: PROBE_WS_ENDPOINT, exposeNetwork: "<loopback>" };
    const env = { ...PRIMARY, ...PROBE, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_EXPOSE_NETWORK: "*.test" };
    expect(enable(env)).toEqual({ network: { connectOptions: connect, compat: connect, webServer: [] }, installs: 0, claims: 0 });
  });

  it("still throws on an origin that is not local", () => {
    const origin = "http://app.localhost:8790";
    expect(refusal(PROBE, [{ origin, command: "x" }], { registry: true })).toEqual({ message: notLocal(origin), installs: 0, claims: 0 });
  });

  it("reads the env, installs the lookup and claims the registry as usual with FORGE_PLAYWRIGHT_PROBE set to 0", () => {
    const { network, installs, claims } = enable(
      { ...PRIMARY, FORGE_PLAYWRIGHT_PROBE: "0" },
      [{ origin: "https://app.localhost:8790", command: "a" }],
      { registry: true },
    );
    expect([network.connectOptions.wsEndpoint, network.webServer, installs, claims]).toEqual([
      ENDPOINT,
      [{ command: "a", port: 8790, env: { WRANGLER_REGISTRY_PATH: REGISTRY } }],
      1,
      1,
    ]);
  });

  it("throws readPlaywrightServers' message with FORGE_PLAYWRIGHT_PROBE set to 0 and PW_TEST_CONNECT_WS_ENDPOINT unset, installing nothing", () => {
    expect(refusal({ FORGE_PLAYWRIGHT_PROBE: "0", PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" }, [], { registry: true })).toEqual({
      message: "PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL",
      installs: 0,
      claims: 0,
    });
  });
});
