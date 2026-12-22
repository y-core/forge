import { describe, expect, it, mock } from "bun:test";

import { Forge } from "../app/forge-app";
import { getAppContext } from "../context/types";
import * as timing from "../crypto/primitives/timing";
import { mapHandler } from "../testing/route";
import { createSharedSecretCheck } from "./shared-secret";

const realTimingSafeEqual = timing.timingSafeEqual;
const timingSafeEqualSpy = mock((a: string, b: string) => realTimingSafeEqual(a, b));
// warden-allow libs-testing-no-security-mock — the spy delegates to the real comparison to record its calls
await mock.module("../crypto/primitives/timing", () => ({ ...timing, timingSafeEqual: timingSafeEqualSpy }));

type Env = { HEALTH_SECRET?: string };

const SECRET = "0123456789abcdef0123456789abcdef";
const OTHER_SECRET = "fedcba9876543210fedcba9876543210";

function probe(name = "x-health-secret") {
  const check = createSharedSecretCheck<Env>(name, (env) => env.HEALTH_SECRET ?? "");
  const app = new Forge<Env>();
  mapHandler(app, "GET", "/probe", (context) => new Response(String(check(getAppContext<Env>(context)))));
  return async (headers: HeadersInit, env: Env = { HEALTH_SECRET: SECRET }) => (await app.request("/probe", { headers }, env)).text();
}

function contextFor(secret: string | undefined, headers: HeadersInit = {}) {
  return { env: { HEALTH_SECRET: secret }, request: new Request("http://localhost/probe", { headers }) } as never;
}

describe("createSharedSecretCheck", () => {
  it("admits a request carrying the exact secret", async () => {
    expect(await probe()({ "x-health-secret": SECRET })).toBe("true");
  });

  it("matches the header name case-insensitively", async () => {
    expect(await probe("X-Health-Secret")({ "x-health-secret": SECRET })).toBe("true");
  });

  it("refuses a request without the header", async () => {
    expect(await probe()({})).toBe("false");
  });

  it("refuses a wrong value of the same length", async () => {
    expect(await probe()({ "x-health-secret": `${SECRET.slice(0, -1)}0` })).toBe("false");
  });

  it("refuses a wrong value of a different length", async () => {
    const ask = probe();
    expect([await ask({ "x-health-secret": SECRET.slice(0, 16) }), await ask({ "x-health-secret": `${SECRET}0` })]).toEqual(["false", "false"]);
  });

  it("compares through timingSafeEqual on both a match and a mismatch", async () => {
    const ask = probe();
    timingSafeEqualSpy.mockClear();
    expect(await ask({ "x-health-secret": SECRET })).toBe("true");
    expect(timingSafeEqualSpy).toHaveBeenCalledWith(SECRET, SECRET);
    timingSafeEqualSpy.mockClear();
    expect(await ask({ "x-health-secret": OTHER_SECRET })).toBe("false");
    expect(timingSafeEqualSpy).toHaveBeenCalledWith(OTHER_SECRET, SECRET);
  });

  it("refuses an empty header value", async () => {
    expect(await probe()({ "x-health-secret": "" })).toBe("false");
  });

  it("refuses a repeated header, which reads as both values joined", async () => {
    const headers = new Headers();
    headers.append("x-health-secret", SECRET);
    headers.append("x-health-secret", SECRET);
    expect(await probe()(headers)).toBe("false");
  });

  it("reads the secret from the request's env", async () => {
    const ask = probe();
    expect([
      await ask({ "x-health-secret": SECRET }, { HEALTH_SECRET: SECRET }),
      await ask({ "x-health-secret": SECRET }, { HEALTH_SECRET: OTHER_SECRET }),
      await ask({ "x-health-secret": OTHER_SECRET }, { HEALTH_SECRET: OTHER_SECRET }),
    ]).toEqual(["true", "false", "true"]);
  });

  describe("a weak secret", () => {
    const check = createSharedSecretCheck<Env>("x-health-secret", (env) => env.HEALTH_SECRET ?? "");

    it("throws on a request carrying the header and on one without it", () => {
      const short = SECRET.slice(0, 31);
      expect(() => check(contextFor(short, { "x-health-secret": short }))).toThrow(
        "createSharedSecretCheck: each secret must be at least 32 bytes (got 31)",
      );
      expect(() => check(contextFor(short))).toThrow("createSharedSecretCheck: each secret must be at least 32 bytes (got 31)");
    });

    it("throws on an empty or absent secret", () => {
      expect(() => check(contextFor(""))).toThrow("createSharedSecretCheck: each secret must be at least 32 bytes (got 0)");
      expect(() => check(contextFor(undefined))).toThrow("createSharedSecretCheck: each secret must be at least 32 bytes (got 0)");
    });

    it("throws on a secret of one repeated character", () => {
      const uniform = "a".repeat(32);
      expect(() => check(contextFor(uniform, { "x-health-secret": uniform }))).toThrow(
        "createSharedSecretCheck: a secret whose bytes are all the same value",
      );
    });
  });

  it("throws when built over a name that is not a header-name token", () => {
    for (const name of ["", "x health", "x:secret", "x\nsecret"]) {
      expect(() => createSharedSecretCheck(name, () => SECRET)).toThrow(`createSharedSecretCheck: ${JSON.stringify(name)} is not a header name`);
    }
  });
});
