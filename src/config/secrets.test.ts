import { describe, expect, it } from "bun:test";

import { importAuthKeyRing } from "../auth/keys/ring";
import { importKeyRing } from "../crypto/keyring/ring";
import { ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT } from "../session/anonymous";
import { v } from "../validation/validation";
import { createConfig } from "./config";
import {
  checkSecretFixtures,
  defineSecrets,
  resolveSecret,
  SECRET_ROOT_MAX_AGE_MS,
  listRootSlots,
  listSecretBindingNames,
  assessSecretValues,
  nameRootSelector,
} from "./secrets";
import type { SecretDefinitions, SecretFixtures } from "./types";

const KEY_A = "0123456789abcdef".repeat(4);
const KEY_B = "fedcba9876543210".repeat(4);
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

const declared = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [60_000, 3_600_000] }] },
  TURNSTILE_SECRET_KEY: { kind: "provided", source: "the Turnstile widget's settings page", schema: v.pipe(v.string(), v.minLength(1)) },
  ACCOUNT_ID: { kind: "provided", source: "the provider's account page", schema: v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number)) },
});
const { secret } = declared;

const FULL_ENV = {
  APP_KEY_A: KEY_A,
  APP_KEY_B: KEY_B,
  APP_KEY_ACTIVE: "A",
  AUTH_KEY_A: KEY_A,
  AUTH_KEY_B: KEY_B,
  AUTH_KEY_ACTIVE: "B",
  TURNSTILE_SECRET_KEY: "turnstile-value",
  ACCOUNT_ID: "42",
};

function appConfig() {
  return createConfig(
    { appKey: secret("APP_KEY"), authKey: secret("AUTH_KEY"), turnstile: secret("TURNSTILE_SECRET_KEY"), accountId: secret("ACCOUNT_ID") },
    v.object({
      appKey: secret("APP_KEY").schema,
      authKey: secret("AUTH_KEY").schema,
      turnstile: secret("TURNSTILE_SECRET_KEY").schema,
      accountId: secret("ACCOUNT_ID").schema,
    }),
  );
}

const APPROVAL_CODE = "c".repeat(32);
const optionalDeclared = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the dashboard", schema: v.string() },
  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
});

function thrownBy(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a refusal, and nothing was thrown");
}

async function fingerprint(key: string): Promise<string> {
  return (await importKeyRing([key])).activeKeyId;
}

async function authFingerprint(key: string): Promise<string> {
  return (await importAuthKeyRing([key])).activeKeyId;
}

describe("listSecretBindingNames", () => {
  it("lists both slots of a root and each provided name in declaration order, and each root's selector", () => {
    expect(listSecretBindingNames(declared.definitions)).toEqual({
      required: ["APP_KEY_A", "APP_KEY_B", "AUTH_KEY_A", "AUTH_KEY_B", "TURNSTILE_SECRET_KEY", "ACCOUNT_ID"],
      optional: [],
      selectors: ["APP_KEY_ACTIVE", "AUTH_KEY_ACTIVE"],
    });
  });

  it("lists no selector for a declaration holding provided secrets alone", () => {
    const { definitions } = defineSecrets({ API_TOKEN: { kind: "provided", source: "the dashboard", schema: v.string() } });
    expect(listSecretBindingNames(definitions)).toEqual({ required: ["API_TOKEN"], optional: [], selectors: [] });
  });

  it("keeps an optional provided secret out of `required` and lists it as optional", () => {
    expect(listSecretBindingNames(optionalDeclared.definitions)).toEqual({
      required: ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"],
      optional: ["ADMIN_APPROVAL_CODE"],
      selectors: ["APP_KEY_ACTIVE"],
    });
  });
});

describe("listRootSlots() and nameRootSelector()", () => {
  it("name a root's slots and selector as its declared binding list does", () => {
    const { required, selectors } = listSecretBindingNames({ APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } });
    expect([listRootSlots("APP_KEY"), nameRootSelector("APP_KEY")]).toEqual([["APP_KEY_A", "APP_KEY_B"], "APP_KEY_ACTIVE"]);
    expect([[...listRootSlots("APP_KEY")], [nameRootSelector("APP_KEY")]]).toEqual([required, selectors]);
  });
});

describe("an optional provided secret", () => {
  const { secret: optionalSecret } = optionalDeclared;
  const env = { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, APP_KEY_ACTIVE: "A", API_TOKEN: "token" };
  const config = () =>
    createConfig({ code: optionalSecret("ADMIN_APPROVAL_CODE") }, v.object({ code: optionalSecret("ADMIN_APPROVAL_CODE").schema }));

  it("resolves to undefined when its binding is absent", () => {
    // @ts-expect-error — an optional secret resolves to `string | undefined`, never `string` alone
    const code: string = config().get(env).code;
    expect(code).toBeUndefined();
  });

  it("resolves to undefined when its binding is the empty string, as Workers delivers an unset secret", () => {
    expect(config().get({ ...env, ADMIN_APPROVAL_CODE: "" }).code).toBeUndefined();
  });

  it("resolves a present value through its schema", () => {
    expect(config().get({ ...env, ADMIN_APPROVAL_CODE: APPROVAL_CODE }).code).toBe(APPROVAL_CODE);
  });

  it("refuses a present value its schema refuses, naming the binding and never the value", () => {
    const message = thrownBy(() => config().get({ ...env, ADMIN_APPROVAL_CODE: "too-short" }));
    expect([message.includes("ADMIN_APPROVAL_CODE"), message.includes("too-short")]).toEqual([true, false]);
  });

  it("leaves a required provided secret refusing the empty string as missing", () => {
    const ref = optionalDeclared.secret("API_TOKEN");
    expect(thrownBy(() => resolveSecret({ API_TOKEN: "" }, ref))).toContain("API_TOKEN: missing");
  });

  it("refuses an `optional` other than `true`", () => {
    const definitions = {
      CODE: { kind: "provided", source: "the dashboard", schema: v.string(), optional: false },
    } as unknown as SecretDefinitions;
    expect(() => defineSecrets(definitions)).toThrow(
      new Error('defineSecrets: CODE sets `optional` to "false"; only `true` or leaving it out is allowed'),
    );
  });

  it("needs no fixture, and checks one it is given", () => {
    const fixtures: SecretFixtures<typeof optionalDeclared.definitions> = { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, API_TOKEN: "token" };
    expect([
      checkSecretFixtures(optionalDeclared, fixtures),
      checkSecretFixtures(optionalDeclared, { ...fixtures, ADMIN_APPROVAL_CODE: "too-short" }),
    ]).toEqual([
      { ok: true, data: undefined },
      { ok: false, error: ["ADMIN_APPROVAL_CODE: min_length"] },
    ]);
  });
});

describe("secret() through Config.get — resolution", () => {
  it("resolves a provided secret to its schema's typed output", () => {
    const accountId: number = appConfig().get(FULL_ENV).accountId;
    expect([accountId, appConfig().get(FULL_ENV).turnstile]).toEqual([42, "turnstile-value"]);
  });

  const selections = [
    { selector: "A", expected: [KEY_A, KEY_B] },
    { selector: "B", expected: [KEY_B, KEY_A] },
  ];
  for (const { selector, expected } of selections) {
    it(`resolves a root to its two slots led by the one ${selector} selects`, () => {
      expect(appConfig().get({ ...FULL_ENV, APP_KEY_ACTIVE: selector }).appKey).toEqual(expected);
    });
  }

  it("resolves an app root to slots importKeyRing builds into a ring signing with the selected slot and holding both", async () => {
    const ring = await importKeyRing(appConfig().get({ ...FULL_ENV, APP_KEY_ACTIVE: "B" }).appKey);
    expect({ active: ring.activeKeyId, held: Object.keys(ring.keys).toSorted() }).toEqual({
      active: await fingerprint(KEY_B),
      held: [await fingerprint(KEY_A), await fingerprint(KEY_B)].toSorted(),
    });
  });

  it("resolves an auth root to slots importAuthKeyRing builds into a ring signing with the selected slot and holding both", async () => {
    const ring = await importAuthKeyRing(appConfig().get({ ...FULL_ENV, AUTH_KEY_ACTIVE: "A" }).authKey);
    expect({ active: ring.activeKeyId, held: Object.keys(ring.keys).toSorted() }).toEqual({
      active: await authFingerprint(KEY_A),
      held: [await authFingerprint(KEY_A), await authFingerprint(KEY_B)].toSorted(),
    });
  });

  it("returns slots a caller cannot reorder", () => {
    expect(Object.isFrozen(appConfig().get(FULL_ENV).appKey)).toBe(true);
  });
});

describe("secret() through Config.get — caching", () => {
  it("answers the same env object with the identical resolution", () => {
    const config = appConfig();
    const env = { ...FULL_ENV };
    expect(config.get(env)).toBe(config.get(env));
  });

  it("resolves a new env object afresh, so a selector flipped between them takes effect", () => {
    const config = appConfig();
    const first = config.get({ ...FULL_ENV, APP_KEY_ACTIVE: "A" }).appKey;
    const second = config.get({ ...FULL_ENV, APP_KEY_ACTIVE: "B" }).appKey;
    expect([first, second]).toEqual([
      [KEY_A, KEY_B],
      [KEY_B, KEY_A],
    ]);
  });
});

describe("secret() through Config.get — refusals name the binding and never its value", () => {
  const G_KEY = "9".repeat(63) + "g";
  const cases: { name: string; env: Record<string, unknown>; expected: string; values: string[] }[] = [
    {
      name: "an absent provided secret",
      env: { ...FULL_ENV, TURNSTILE_SECRET_KEY: undefined },
      expected: "Invalid environment: TURNSTILE_SECRET_KEY: missing",
      values: [],
    },
    {
      name: "a provided secret holding the empty string an unset Workers secret arrives as",
      env: { ...FULL_ENV, TURNSTILE_SECRET_KEY: "" },
      expected: "Invalid environment: TURNSTILE_SECRET_KEY: missing",
      values: [],
    },
    {
      name: "a provided secret its schema refuses",
      env: { ...FULL_ENV, ACCOUNT_ID: "acct-value-42" },
      expected: "Invalid environment: ACCOUNT_ID: regex",
      values: ["acct-value-42"],
    },
    { name: "a missing slot", env: { ...FULL_ENV, APP_KEY_B: undefined }, expected: "Invalid environment: APP_KEY_B: missing", values: [KEY_A] },
    {
      name: "a slot holding a non-hex character",
      env: { ...FULL_ENV, APP_KEY_A: G_KEY },
      expected:
        "Invalid environment: APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
      values: [G_KEY, KEY_B],
    },
    {
      name: "a slot one byte short of a key",
      env: { ...FULL_ENV, APP_KEY_A: KEY_A.slice(2) },
      expected:
        "Invalid environment: APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
      values: [KEY_A.slice(2), KEY_B],
    },
    {
      name: "a slot of one repeated byte",
      env: { ...FULL_ENV, APP_KEY_A: "0".repeat(64) },
      expected:
        "Invalid environment: APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
      values: ["0".repeat(64), KEY_B],
    },
    {
      name: "a slot of seven distinct byte values",
      env: { ...FULL_ENV, APP_KEY_A: "01020304050607".repeat(5) },
      expected:
        "Invalid environment: APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
      values: ["01020304050607".repeat(5), KEY_B],
    },
    {
      name: "a missing selector",
      env: { ...FULL_ENV, APP_KEY_ACTIVE: undefined },
      expected: "Invalid environment: APP_KEY_ACTIVE: missing",
      values: [KEY_A, KEY_B],
    },
    {
      name: 'a selector of "C"',
      env: { ...FULL_ENV, APP_KEY_ACTIVE: "C" },
      expected: 'Invalid environment: APP_KEY_ACTIVE: must be "A" or "B"',
      values: [KEY_A, KEY_B],
    },
    {
      name: "a lower-case selector",
      env: { ...FULL_ENV, APP_KEY_ACTIVE: "a" },
      expected: 'Invalid environment: APP_KEY_ACTIVE: must be "A" or "B"',
      values: [KEY_A, KEY_B],
    },
    {
      name: "two equal slots",
      env: { ...FULL_ENV, APP_KEY_B: KEY_A },
      expected: "Invalid environment: APP_KEY_B: must hold a different key from APP_KEY_A",
      values: [KEY_A],
    },
    {
      name: "two slots holding one key spelled in different case",
      env: { ...FULL_ENV, APP_KEY_B: KEY_A.toUpperCase() },
      expected: "Invalid environment: APP_KEY_B: must hold a different key from APP_KEY_A",
      values: [KEY_A, KEY_A.toUpperCase()],
    },
  ];

  for (const { name, env, expected, values } of cases) {
    it(`refuses ${name}`, () => {
      const message = thrownBy(() => appConfig().get(env));
      expect([message, values.filter((value) => message.includes(value))]).toEqual([expected, []]);
    });
  }

  it("refuses an undeclared name when the reference is built, before any env is read", () => {
    // @ts-expect-error — NOPE is not a declared secret
    expect(() => secret("NOPE")).toThrow(new Error('secret: "NOPE" is not a declared secret'));
  });

  it("refuses a name only the object prototype carries", () => {
    expect(() => (secret as (name: string) => unknown)("toString")).toThrow(new Error('secret: "toString" is not a declared secret'));
  });
});

describe("resolveSecret", () => {
  it("reads only the bindings of the secret it resolves, so another root's bad selector does not refuse it", () => {
    expect(resolveSecret({ ...FULL_ENV, AUTH_KEY_ACTIVE: "C" }, secret("APP_KEY"))).toEqual([KEY_A, KEY_B]);
  });
});

describe("defineSecrets — declaration refusals", () => {
  const cases: { name: string; definitions: unknown; expected: string }[] = [
    {
      name: "a root without a domain",
      definitions: { APP_KEY: { kind: "root", guards: [{ kind: "at-rest" }] } },
      expected: "defineSecrets: APP_KEY declares no `domain`",
    },
    {
      name: "a root whose domain is neither app nor auth",
      definitions: { APP_KEY: { kind: "root", domain: "other", guards: [{ kind: "at-rest" }] } },
      expected: 'defineSecrets: APP_KEY declares an unknown domain "other", not "app" or "auth"',
    },
    {
      name: "a root without a rotation guard",
      definitions: { APP_KEY: { kind: "root", domain: "app" } },
      expected: "defineSecrets: APP_KEY declares no rotation guard",
    },
    {
      name: "a root with an empty guard list",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [] } },
      expected: "defineSecrets: APP_KEY declares no rotation guard",
    },
    {
      name: "a root listing one guard kind twice",
      definitions: {
        APP_KEY: {
          kind: "root",
          domain: "app",
          guards: [
            { kind: "ttl", ttlMs: [60_000] },
            { kind: "ttl", ttlMs: [3_600_000] },
          ],
        },
      },
      expected: 'defineSecrets: APP_KEY lists the rotation guard "ttl" twice',
    },
    {
      name: "an invalid guard among valid ones",
      definitions: {
        APP_KEY: {
          kind: "root",
          domain: "app",
          guards: [{ kind: "at-rest" }, { kind: "ttl", ttlMs: [60_000] }, { kind: "pseudonym", reindexed: true }],
        },
      },
      expected: "defineSecrets: APP_KEY declares a `pseudonym` guard whose `reindexed` is not an object of Worker name to instant",
    },
    {
      name: "a root with an unknown guard",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "never" }] } },
      expected: 'defineSecrets: APP_KEY declares an unknown rotation guard "never"',
    },
    {
      name: "a `ttl` guard listing no TTL",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [] }] } },
      expected: "defineSecrets: APP_KEY lists no TTL in its `ttl` guard",
    },
    {
      name: "a `ttl` guard listing a zero TTL",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [60_000, 0] }] } },
      expected: "defineSecrets: APP_KEY lists a TTL that is not a positive finite number of milliseconds",
    },
    {
      name: "a `ttl` guard listing an infinite TTL",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [Infinity] }] } },
      expected: "defineSecrets: APP_KEY lists a TTL that is not a positive finite number of milliseconds",
    },
    {
      name: "a `pseudonym` guard with a boolean `reindexed`",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "pseudonym", reindexed: true }] } },
      expected: "defineSecrets: APP_KEY declares a `pseudonym` guard whose `reindexed` is not an object of Worker name to instant",
    },
    {
      name: "a maxAgeMs one millisecond over a year",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }], maxAgeMs: ONE_YEAR_MS + 1 } },
      expected: `defineSecrets: APP_KEY sets maxAgeMs to ${ONE_YEAR_MS + 1}, outside (0, ${ONE_YEAR_MS}]`,
    },
    {
      name: "a maxAgeMs of zero",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }], maxAgeMs: 0 } },
      expected: `defineSecrets: APP_KEY sets maxAgeMs to 0, outside (0, ${ONE_YEAR_MS}]`,
    },
    {
      name: "a `ttl` guard whose longest TTL is the default maxAgeMs",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [60_000, ONE_YEAR_MS] }] } },
      expected: `defineSecrets: APP_KEY lists a TTL of ${ONE_YEAR_MS} ms, over 28908000000 ms (eleven twelfths of its maxAgeMs, ${ONE_YEAR_MS} ms), which leaves no time to rotate before the root is overdue`,
    },
    {
      name: "a `ttl` guard one millisecond over eleven twelfths of a declared maxAgeMs",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [11_000_001] }], maxAgeMs: 12_000_000 } },
      expected:
        "defineSecrets: APP_KEY lists a TTL of 11000001 ms, over 11000000 ms (eleven twelfths of its maxAgeMs, 12000000 ms), which leaves no time to rotate before the root is overdue",
    },
    {
      name: "a provided secret without a source",
      definitions: { API_TOKEN: { kind: "provided", schema: v.string() } },
      expected: "defineSecrets: API_TOKEN declares no `source` saying where its value comes from",
    },
    {
      name: "a provided secret whose source is blank",
      definitions: { API_TOKEN: { kind: "provided", source: "  ", schema: v.string() } },
      expected: "defineSecrets: API_TOKEN declares no `source` saying where its value comes from",
    },
    {
      name: "a provided secret without a schema",
      definitions: { API_TOKEN: { kind: "provided", source: "the dashboard" } },
      expected: "defineSecrets: API_TOKEN declares no `schema`",
    },
    {
      name: "a secret of an unknown kind",
      definitions: { API_TOKEN: { kind: "derived" } },
      expected: 'defineSecrets: API_TOKEN has an unknown kind "derived"',
    },
    {
      name: "a name that is not UPPER_SNAKE_CASE",
      definitions: { appKey: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } },
      expected: 'defineSecrets: "appKey" is not an UPPER_SNAKE_CASE binding name',
    },
    {
      name: "a provided secret named like a root's slot",
      definitions: {
        APP_KEY_A: { kind: "provided", source: "the dashboard", schema: v.string() },
        APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
      },
      expected: "defineSecrets: APP_KEY_A is a provided secret named like a key root's slot or selector",
    },
    {
      name: "a provided secret named like a root's selector",
      definitions: {
        APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
        APP_KEY_ACTIVE: { kind: "provided", source: "the dashboard", schema: v.string() },
      },
      expected: "defineSecrets: APP_KEY_ACTIVE is a provided secret named like a key root's slot or selector",
    },
  ];

  for (const { name, definitions, expected } of cases) {
    it(`refuses ${name}`, () => {
      expect(() => defineSecrets(definitions as SecretDefinitions)).toThrow(new Error(expected));
    });
  }
});

describe("defineSecrets — declarations it takes", () => {
  const cases: { name: string; definitions: SecretDefinitions }[] = [
    {
      name: "a root whose maxAgeMs is exactly one year",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }], maxAgeMs: ONE_YEAR_MS } },
    },
    { name: "a root with no maxAgeMs", definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } } },
    { name: "a `ttl` guard", definitions: { AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [1] }] } } },
    {
      name: "a root listing two guards",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [60_000] }, { kind: "at-rest" }] } },
    },
    {
      name: "a `ttl` guard at eleven twelfths of its maxAgeMs",
      definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [11_000_000] }], maxAgeMs: 12_000_000 } },
    },
    {
      name: "a `ttl` guard listing the anonymous session's default maxAge",
      definitions: {
        APP_KEY: {
          kind: "root",
          domain: "app",
          guards: [{ kind: "ttl", ttlMs: [ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT * 1000] }, { kind: "at-rest" }],
        },
      },
    },
    { name: "a `pseudonym` guard not yet re-indexed", definitions: { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "pseudonym" }] } } },
  ];

  for (const { name, definitions } of cases) {
    it(`takes ${name}`, () => {
      expect(defineSecrets(definitions).definitions).toBe(definitions);
    });
  }

  it("holds one year as the longest maxAgeMs a root may declare", () => {
    expect(SECRET_ROOT_MAX_AGE_MS).toBe(ONE_YEAR_MS);
  });
});

describe("defineSecrets — a guard's per-Worker instants", () => {
  const guarded = (kind: "at-rest" | "pseudonym", assertions: unknown): SecretDefinitions =>
    ({
      APP_KEY: { kind: "root", domain: "app", guards: [kind === "at-rest" ? { kind, swept: assertions } : { kind, reindexed: assertions }] },
    }) as unknown as SecretDefinitions;

  const fields = [
    { kind: "at-rest", field: "swept" },
    { kind: "pseudonym", field: "reindexed" },
  ] as const;

  const taken: { name: string; assertions: unknown }[] = [
    { name: "no map at all", assertions: undefined },
    { name: "an empty map", assertions: {} },
    { name: "an instant in UTC", assertions: { "app-staging": "2027-03-01T09:00:00Z" } },
    { name: "an instant with milliseconds and a zone offset", assertions: { app_prod: "2027-03-01T09:00:00.125+02:00" } },
    { name: "the 29th of February in a leap year", assertions: { app: "2028-02-29T09:00:00Z" } },
    { name: "a negative zone offset", assertions: { app: "2027-03-01T09:00:00-05:30" } },
    { name: "several Workers", assertions: { app: "2027-03-01T09:00:00Z", "app-staging": "2027-03-02T09:00:00Z" } },
    { name: "a script name of 63 characters", assertions: { [`a${"b".repeat(62)}`]: "2027-03-01T09:00:00Z" } },
  ];
  for (const { kind, field } of fields) {
    for (const { name, assertions } of taken) {
      it(`takes a \`${kind}\` guard whose \`${field}\` is ${name}`, () => {
        const definitions = guarded(kind, assertions);
        expect(defineSecrets(definitions).definitions).toBe(definitions);
      });
    }
  }

  const ZONELESS_INSTANT = "2027-03-01T09:00:00";
  const refused: { name: string; assertions: unknown; problem: (kind: string, field: string) => string }[] = [
    {
      name: "a boolean",
      assertions: true,
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` is not an object of Worker name to instant`,
    },
    {
      name: "null",
      assertions: null,
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` is not an object of Worker name to instant`,
    },
    {
      name: "an array",
      assertions: ["2027-03-01T09:00:00Z"],
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` is not an object of Worker name to instant`,
    },
    {
      name: "a bare instant",
      assertions: "2027-03-01T09:00:00Z",
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` is not an object of Worker name to instant`,
    },
    {
      name: "keyed by a name with capitals",
      assertions: { "App-Staging": "2027-03-01T09:00:00Z" },
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` names "App-Staging", which is not a Worker script name`,
    },
    {
      name: "keyed by a name starting with a dash",
      assertions: { "-app": "2027-03-01T09:00:00Z" },
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` names "-app", which is not a Worker script name`,
    },
    {
      name: "keyed by the empty name",
      assertions: { "": "2027-03-01T09:00:00Z" },
      problem: (k, f) => `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` names "", which is not a Worker script name`,
    },
    {
      name: "keyed by a script name of 64 characters",
      assertions: { [`a${"b".repeat(63)}`]: "2027-03-01T09:00:00Z" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` names "a${"b".repeat(63)}", which is not a Worker script name`,
    },
    {
      name: "an instant with no zone",
      assertions: { app: ZONELESS_INSTANT },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "a date with no time",
      assertions: { app: "2027-03-01" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "a word, not an instant",
      assertions: { app: "yesterday" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "a month that does not exist",
      assertions: { app: "2027-13-01T09:00:00Z" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "the 31st of April",
      assertions: { app: "2027-04-31T09:00:00Z" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "the 29th of February in a common year",
      assertions: { app: "2027-02-29T09:00:00Z" },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "epoch milliseconds",
      assertions: { app: 1_803_945_600_000 },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app" something other than an ISO-8601 instant with a zone`,
    },
    {
      name: "a valid instant beside an invalid one",
      assertions: { app: "2027-03-01T09:00:00Z", "app-staging": ZONELESS_INSTANT },
      problem: (k, f) =>
        `${k === "at-rest" ? "an" : "a"} \`${k}\` guard whose \`${f}\` gives "app-staging" something other than an ISO-8601 instant with a zone`,
    },
  ];
  for (const { kind, field } of fields) {
    for (const { name, assertions, problem } of refused) {
      it(`refuses a \`${kind}\` guard whose \`${field}\` is ${name}, naming the Worker and never the value`, () => {
        expect(() => defineSecrets(guarded(kind, assertions))).toThrow(new Error(`defineSecrets: APP_KEY declares ${problem(kind, field)}`));
      });
    }
  }

  it("refuses a swept date that is not on the calendar (bug-261206-06)", () => {
    expect(() => defineSecrets(guarded("at-rest", { app: "2027-02-30T00:00:00Z" }))).toThrow(
      new Error(
        'defineSecrets: APP_KEY declares an `at-rest` guard whose `swept` gives "app" something other than an ISO-8601 instant with a zone',
      ),
    );
  });
});

describe("defineSecrets — a provided secret's host", () => {
  const provided = (host: unknown): SecretDefinitions =>
    ({ API_TOKEN: { kind: "provided", source: "the dashboard", schema: v.string(), host } }) as unknown as SecretDefinitions;

  const refused: { name: string; host: unknown; shown: string }[] = [
    { name: "an IPv4 address", host: "192.0.2.10", shown: '"192.0.2.10"' },
    { name: "an IPv6 address", host: "2001:db8::1", shown: '"2001:db8::1"' },
    { name: "a bracketed IPv6 address", host: "[2001:db8::1]", shown: '"[2001:db8::1]"' },
    { name: "a single-label host", host: "localhost", shown: '"localhost"' },
    { name: "a single-label service name", host: "egress", shown: '"egress"' },
    { name: "a URL rather than a host", host: "https://api.example.com", shown: '"https://api.example.com"' },
    { name: "a host with a port", host: "api.example.com:443", shown: '"api.example.com:443"' },
    { name: "a host with a path", host: "api.example.com/v1", shown: '"api.example.com/v1"' },
    { name: "a wildcard host", host: "*.example.com", shown: '"*.example.com"' },
    { name: "a label starting with a hyphen", host: "-api.example.com", shown: '"-api.example.com"' },
    { name: "a trailing dot", host: "api.example.com.", shown: '"api.example.com."' },
    { name: "an empty host", host: "", shown: '""' },
    { name: "a label over 63 characters", host: `${"a".repeat(64)}.example.com`, shown: `"${"a".repeat(64)}.example.com"` },
    { name: "a host that is not a string", host: 443, shown: '"443"' },
  ];

  for (const { name, host, shown } of refused) {
    it(`refuses ${name}`, () => {
      expect(() => defineSecrets(provided(host))).toThrow(
        new Error(`defineSecrets: API_TOKEN declares a \`host\` that is not a hostname: ${shown}`),
      );
    });
  }

  const taken: { name: string; host: string }[] = [
    { name: "a two-label hostname", host: "example.com" },
    { name: "a multi-label hostname", host: "challenges.cloudflare.com" },
    { name: "a hostname with hyphens and digits", host: "api-2.eu-west-1.example.io" },
    { name: "an upper-case hostname", host: "API.Example.COM" },
    { name: "a label of exactly 63 characters", host: `${"a".repeat(63)}.example.com` },
  ];

  for (const { name, host } of taken) {
    it(`takes ${name}`, () => {
      const definitions = provided(host);
      expect(defineSecrets(definitions).definitions).toBe(definitions);
    });
  }

  it("takes a provided secret that declares no host", () => {
    const definitions: SecretDefinitions = { API_TOKEN: { kind: "provided", source: "the dashboard", schema: v.string() } };
    expect(defineSecrets(definitions).definitions).toBe(definitions);
  });
});

describe("assessSecretValues", () => {
  const ROOT_AND_PROVIDED: SecretDefinitions = {
    APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
    ACCOUNT_ID: { kind: "provided", source: "the provider's account page", schema: v.pipe(v.string(), v.regex(/^\d+$/)) },
  };

  const cases: { name: string; values: Record<string, string | undefined>; expected: [string, string][] }[] = [
    {
      name: "every value set and valid",
      values: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "ok"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "nothing set",
      values: {},
      expected: [
        ["APP_KEY_A", "missing"],
        ["APP_KEY_B", "missing"],
        ["ACCOUNT_ID", "missing"],
      ],
    },
    {
      name: "empty strings and explicit undefined",
      values: { APP_KEY_A: "", APP_KEY_B: undefined, ACCOUNT_ID: "" },
      expected: [
        ["APP_KEY_A", "missing"],
        ["APP_KEY_B", "missing"],
        ["ACCOUNT_ID", "missing"],
      ],
    },
    {
      name: "a slot that is not hex",
      values: { APP_KEY_A: "z".repeat(64), APP_KEY_B: KEY_B, ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "invalid"],
        ["APP_KEY_B", "ok"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "a slot of one repeated byte",
      values: { APP_KEY_A: "0".repeat(64), APP_KEY_B: KEY_B, ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "invalid"],
        ["APP_KEY_B", "ok"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "a slot of 62 hex characters, one byte short",
      values: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B.slice(0, 62), ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "invalid"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "a slot of an odd number of hex characters",
      values: { APP_KEY_A: `${KEY_A}0`, APP_KEY_B: KEY_B, ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "invalid"],
        ["APP_KEY_B", "ok"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "B equal to A, which faults B alone",
      values: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_A, ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "invalid"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "B equal to A but for case",
      values: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_A.toUpperCase(), ACCOUNT_ID: "42" },
      expected: [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "invalid"],
        ["ACCOUNT_ID", "ok"],
      ],
    },
    {
      name: "a provided value its schema refuses",
      values: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, ACCOUNT_ID: "forty-two" },
      expected: [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "ok"],
        ["ACCOUNT_ID", "invalid"],
      ],
    },
  ];

  for (const { name, values, expected } of cases) {
    it(`judges ${name}`, () => {
      expect([...assessSecretValues(ROOT_AND_PROVIDED, values)]).toEqual(expected);
    });
  }

  it("judges a root's slots apart from another root's, in declaration order", () => {
    const definitions: SecretDefinitions = {
      AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] },
      APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
    };
    expect([...assessSecretValues(definitions, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, AUTH_KEY_A: KEY_A, AUTH_KEY_B: KEY_B })]).toEqual([
      ["AUTH_KEY_A", "ok"],
      ["AUTH_KEY_B", "ok"],
      ["APP_KEY_A", "ok"],
      ["APP_KEY_B", "ok"],
    ]);
  });

  it("judges no key the declaration does not hold, selectors included", () => {
    expect([...assessSecretValues(ROOT_AND_PROVIDED, { APP_KEY_ACTIVE: "A", OTHER: "x" }).keys()]).toEqual([
      "APP_KEY_A",
      "APP_KEY_B",
      "ACCOUNT_ID",
    ]);
  });
});

describe("checkSecretFixtures", () => {
  const VALID: SecretFixtures<typeof declared.definitions> = {
    APP_KEY_A: KEY_A,
    APP_KEY_B: KEY_B,
    AUTH_KEY_A: KEY_B,
    AUTH_KEY_B: KEY_A,
    TURNSTILE_SECRET_KEY: "turnstile-fixture",
    ACCOUNT_ID: "7",
  };

  it("passes a fixture for every binding, each passing its check", () => {
    expect(checkSecretFixtures(declared, VALID)).toEqual({ ok: true, data: undefined });
  });

  it("refuses at typecheck a fixtures module missing a binding", () => {
    // @ts-expect-error — APP_KEY_B is missing, so the fixtures do not cover the declaration
    const missing: SecretFixtures<typeof declared.definitions> = {
      APP_KEY_A: KEY_A,
      AUTH_KEY_A: KEY_B,
      AUTH_KEY_B: KEY_A,
      TURNSTILE_SECRET_KEY: "turnstile-fixture",
      ACCOUNT_ID: "7",
    };
    expect(checkSecretFixtures(declared, missing)).toEqual({ ok: false, error: ["APP_KEY_B: missing"] });
  });

  const cases: { name: string; fixtures: Record<string, string>; expected: string[] }[] = [
    {
      name: "a slot that is no hex key",
      fixtures: { ...VALID, APP_KEY_B: "short" },
      expected: ["APP_KEY_B: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values"],
    },
    {
      name: "a slot fixture of one repeated byte",
      fixtures: { ...VALID, APP_KEY_B: "a".repeat(64) },
      expected: ["APP_KEY_B: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values"],
    },
    {
      name: "two equal slots",
      fixtures: { ...VALID, AUTH_KEY_B: VALID.AUTH_KEY_A },
      expected: ["AUTH_KEY_B: must hold a different key from AUTH_KEY_A"],
    },
    { name: "a provided value its schema refuses", fixtures: { ...VALID, ACCOUNT_ID: "seven" }, expected: ["ACCOUNT_ID: regex"] },
    {
      name: "each binding that fails, across secrets",
      fixtures: { ...VALID, APP_KEY_A: "short", TURNSTILE_SECRET_KEY: "" },
      expected: [
        "APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
        "TURNSTILE_SECRET_KEY: missing",
      ],
    },
  ];

  for (const { name, fixtures, expected } of cases) {
    it(`names ${name}, never the value`, () => {
      const result = checkSecretFixtures(declared, fixtures);
      const printed = JSON.stringify(result);
      expect([result, [KEY_A, KEY_B, "short", "seven", "a".repeat(64)].filter((value) => printed.includes(value))]).toEqual([
        { ok: false, error: expected },
        [],
      ]);
    });
  }
});
