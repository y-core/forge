import { describe, expect, it } from "bun:test";

import { PROBE_SERVERS } from "./probe";
import { parseHeaders, readPlaywrightServers, readWsEndpoint } from "./servers";

const ENDPOINT = "ws://playwright.test:3000/";
const COMPAT = "ws://compat.test:3000/";
const PRIMARY = { PW_TEST_CONNECT_WS_ENDPOINT: ENDPOINT, PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" };
const BAD_HEADERS = "PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values";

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

describe("readPlaywrightServers — under FORGE_PLAYWRIGHT_PROBE", () => {
  const PROBE = { FORGE_PLAYWRIGHT_PROBE: "1" };

  it("answers the probe's servers with the env otherwise empty", () => {
    expect(readPlaywrightServers(PROBE)).toEqual(PROBE_SERVERS);
  });

  it("answers the probe's servers over a primary and a compat server the env names", () => {
    expect(readPlaywrightServers({ ...PRIMARY, ...PROBE, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT })).toEqual(PROBE_SERVERS);
  });

  it("does not throw on malformed PW_TEST_CONNECT_HEADERS", () => {
    expect(readPlaywrightServers({ ...PROBE, PLAYWRIGHT_COMPAT_WS_ENDPOINT: COMPAT, PW_TEST_CONNECT_HEADERS: "not json" })).toEqual(PROBE_SERVERS);
  });

  it("reads the env as usual with FORGE_PLAYWRIGHT_PROBE set to 0", () => {
    expect(() => readPlaywrightServers({ FORGE_PLAYWRIGHT_PROBE: "0", PLAYWRIGHT_SERVER_MAX_CLIENTS: "6" })).toThrow(
      "PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL",
    );
    expect(() => readPlaywrightServers({ ...PRIMARY, FORGE_PLAYWRIGHT_PROBE: "0", PLAYWRIGHT_SERVER_MAX_CLIENTS: "" })).toThrow(
      "PLAYWRIGHT_SERVER_MAX_CLIENTS must be the Playwright container's --max-clients, a positive integer",
    );
  });
});

describe("parseHeaders", () => {
  it("reads a JSON object of string values", () => {
    expect(parseHeaders('{"x-token":"abc","x-other":""}')).toEqual({ "x-token": "abc", "x-other": "" });
  });

  it("reads an empty object", () => {
    expect(parseHeaders("{}")).toEqual({});
  });

  for (const raw of ['["a"]', '{"a":1}', '{"a":null}', "null", '"a"', "1", "", "not json"]) {
    it(`throws on ${JSON.stringify(raw)}`, () => {
      expect(() => parseHeaders(raw)).toThrow(new Error(BAD_HEADERS));
    });
  }
});

describe("readWsEndpoint", () => {
  it("answers the primary server's URL", () => {
    expect(readWsEndpoint(PRIMARY)).toBe(ENDPOINT);
  });

  for (const endpoint of [undefined, ""]) {
    it(`throws with PW_TEST_CONNECT_WS_ENDPOINT ${endpoint === undefined ? "unset" : "empty"}`, () => {
      expect(() => readWsEndpoint({ PW_TEST_CONNECT_WS_ENDPOINT: endpoint })).toThrow(
        new Error("PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL"),
      );
    });
  }
});
