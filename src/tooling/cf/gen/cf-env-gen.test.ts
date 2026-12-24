import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { experimental_generateTypes } from "wrangler";

import { validateCommentBudget } from "../../gate/checks/comment-budget-parse";
import {
  collectBindings,
  collectNamedEnvBindings,
  collectNamedEnvSchemas,
  collectNamedEnvVars,
  collectPolicyVars,
  collectRateLimits,
  collectSecretNames,
  collectVars,
  emit,
  refuseOptionalVars,
} from "./cf-env-gen";
import { DEFAULT_OPTIONS } from "./cf-env-registry";
import type { Entry, GenOptions } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const CHECK = '(x) => typeof x === "object" && x !== null';

const OPTIONS: GenOptions = { optional: new Set(["RATE_LIMITER"]), refinements: { SESSION_SECRET: { minLength: 32 } }, bindingCheck: CHECK };

describe("collectBindings", () => {
  const cfg = {
    kv_namespaces: [{ binding: "SETTINGS" }, { binding: "LOGS" }],
    r2_buckets: [{ binding: "DOCUMENTS" }],
    d1_databases: [{ binding: "DB" }],
    queues: { producers: [{ binding: "QUEUE" }] },
    k2: [{ binding: "EVENTS", stream: "events" }],
    ratelimits: [{ name: "RATE_LIMITER" }],
    browser: { binding: "BROWSER" },
    analytics: { binding: "ANALYTICS" },
    assets: { binding: "ASSETS" },
    pipelines: [{ binding: "INGEST", pipeline: "ingest" }],
    durable_objects: { bindings: [{ name: "COUNTER", class_name: "Counter" }] },
    services: [{ binding: "AUTH", service: "auth-worker" }],
  };

  it("walks bindingRegistry in order across list, dotted-path, and single-object kinds", () => {
    expect(collectBindings(cfg, OPTIONS).map((e) => e.name)).toEqual([
      "SETTINGS",
      "LOGS",
      "DOCUMENTS",
      "DB",
      "QUEUE",
      "EVENTS",
      "RATE_LIMITER",
      "BROWSER",
      "ANALYTICS",
      "ASSETS",
      "INGEST",
      "COUNTER",
      "AUTH",
    ]);
  });

  it("reads the correct name-field (`binding` vs `name`) and TS type per kind", () => {
    const byName = new Map(collectBindings(cfg, OPTIONS).map((e) => [e.name, e.expr]));
    expect(byName.get("DB")).toBe(`v.pipe(v.custom<D1Database>(() => true), createVouchedCheck(${CHECK}, "must be a D1 database binding"))`);
    expect(byName.get("QUEUE")).toBe(`v.pipe(v.custom<Queue>(() => true), createVouchedCheck(${CHECK}, "must be a Queue binding"))`);
    expect(byName.get("COUNTER")).toBe(
      `v.pipe(v.custom<DurableObjectNamespace>(() => true), createVouchedCheck(${CHECK}, "must be a Durable Object binding"))`,
    );
    expect(byName.get("AUTH")).toBe(`v.pipe(v.custom<Fetcher>(() => true), createVouchedCheck(${CHECK}, "must be a service binding"))`);
    expect(byName.get("ASSETS")).toBe(`v.pipe(v.custom<Fetcher>(() => true), createVouchedCheck(${CHECK}, "must be a Fetcher binding"))`);
  });

  it("types each federated credential by its own provider", () => {
    const federated_credentials = [
      { binding: "S3", provider: "aws" },
      { binding: "CLAUDE", provider: "anthropic" },
    ];
    expect(collectBindings({ federated_credentials }, OPTIONS).map((e) => /v\.custom<(\w+)>/.exec(e.expr)?.[1])).toEqual([
      "AwsCredentialBinding",
      "AnthropicCredentialBinding",
    ]);
  });

  it("types analytics, pipelines and k2 as wrangler types them", () => {
    const byName = new Map(collectBindings(cfg, OPTIONS).map((e) => [e.name, e.expr]));
    expect(byName.get("ANALYTICS")).toBe(
      `v.pipe(v.custom<AnalyticsSQLBinding>(() => true), createVouchedCheck(${CHECK}, "must be an Analytics SQL binding"))`,
    );
    expect(byName.get("INGEST")).toBe(
      `v.pipe(v.custom<import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>>(() => true), createVouchedCheck(${CHECK}, "must be a pipeline binding"))`,
    );
    expect(byName.get("EVENTS")).toBe(
      `v.pipe(v.custom<{ send(records: | { content: ArrayBuffer; headers?: Record<string, string> }[] | { content: Uint8Array; headers?: Record<string, string> }[] ): Promise< | { success: true } | { success: false; error: { code: number; message: string; retryable: boolean } } >; }>(() => true), createVouchedCheck(${CHECK}, "must be a K2 stream binding"))`,
    );
  });

  it("leaves the binding's name out of its message, which the issue path already names", () => {
    const [entry] = collectBindings({ kv_namespaces: [{ binding: 'A"B\\' }] }, OPTIONS);
    expect(entry?.expr).toBe(`v.pipe(v.custom<KVNamespace>(() => true), createVouchedCheck(${CHECK}, "must be a KV namespace binding"))`);
  });

  it("wraps a policy-optional binding in v.optional", () => {
    const byName = new Map(collectBindings(cfg, OPTIONS).map((e) => [e.name, e.expr]));
    expect(byName.get("RATE_LIMITER")).toBe(
      `v.optional(v.pipe(v.custom<RateLimit>(() => true), createVouchedCheck(${CHECK}, "must be a rate-limit binding")))`,
    );
  });

  it("returns an empty list for an empty config", () => {
    expect(collectBindings({}, OPTIONS)).toEqual([]);
  });

  it("types no logfwdr, unsafe or websearch binding", () => {
    const untyped = {
      logfwdr: { bindings: [{ name: "LOGFWDR_SCHEMA", destination: "x" }] },
      unsafe: { bindings: [{ name: "LIMITER", type: "ratelimit", namespace_id: "1001", simple: { limit: 1, period: 60 } }] },
      websearch: { binding: "SEARCH" },
    };
    expect(collectBindings(untyped, OPTIONS)).toEqual([]);
  });
});

async function wranglerBaseEnv(cfg: Record<string, unknown>, devVarsText: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "forge-cfgen-secrets-"));
  roots.push(dir);
  writeFileSync(join(dir, "index.ts"), "export default {};\n");
  writeFileSync(join(dir, ".dev.vars"), devVarsText);
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ name: "secrets", main: "index.ts", compatibility_date: "2025-01-01", ...cfg }));
  const { env } = await experimental_generateTypes({ config: join(dir, "wrangler.json"), includeRuntime: false });
  return /^interface __BaseEnv_Env \{\n(.*?)^\}/ms.exec(env ?? "")?.[1] ?? "";
}

async function wranglerRequiredStrings(cfg: Record<string, unknown>, devVarsText: string): Promise<string[]> {
  return [...(await wranglerBaseEnv(cfg, devVarsText)).matchAll(/^\t(\w+): string;$/gm)].map((match) => match[1]!);
}

async function wranglerOptionalNames(cfg: Record<string, unknown>, devVarsText: string): Promise<string[]> {
  return [...(await wranglerBaseEnv(cfg, devVarsText)).matchAll(/^\t(\w+)\?:/gm)].map((match) => match[1]!).toSorted();
}

describe("collectSecretNames", () => {
  const cases: { name: string; cfg: Record<string, unknown>; expected: string[] }[] = [
    { name: "no names when the config declares no secrets", cfg: {}, expected: [] },
    { name: "no names when environments exist but none declares secrets", cfg: { env: { staging: { vars: { MODE: "staging" } } } }, expected: [] },
    { name: "only `secrets.required` once the top level declares secrets", cfg: { secrets: { required: ["API_KEY"] } }, expected: ["API_KEY"] },
    { name: "no names for an empty `secrets` block", cfg: { secrets: {} }, expected: [] },
    { name: "no names for a null `secrets`", cfg: { secrets: null }, expected: [] },
    { name: "no names when `secrets.required` is not an array", cfg: { secrets: { required: "API_KEY" } }, expected: [] },
    {
      name: "no names when only env.staging declares secrets",
      cfg: { env: { staging: { secrets: { required: ["STAGING_KEY"] } } } },
      expected: [],
    },
    {
      name: "the string entries of `secrets.required`, dropping non-string and empty ones",
      cfg: { secrets: { required: ["API_KEY", 7, "", null, "TOKEN"] } },
      expected: ["API_KEY", "TOKEN"],
    },
  ];

  for (const { name, cfg, expected } of cases) {
    it(`returns ${name}`, () => {
      expect(collectSecretNames(cfg)).toEqual(expected);
    });
  }

  it("names the secrets wrangler types as required strings on the top-level Env, for each config that declares them", async () => {
    const shapes: Record<string, unknown>[] = [
      { secrets: { required: ["API_KEY"] } },
      { secrets: {} },
      { env: { staging: { secrets: { required: ["STAGING_KEY"] } } } },
    ];
    const wrangler = await Promise.all(shapes.map((cfg) => wranglerRequiredStrings(cfg, "")));

    expect(shapes.map((cfg) => collectSecretNames(cfg))).toEqual(wrangler);
  }, 30_000);
});

describe("collectVars", () => {
  it("types wrangler `vars` by JS type, treats secret names as strings, and applies refinements", () => {
    const wranglerVars = { ENABLED: true, MAX_ITEMS: 5, LABEL: "hi" };
    expect(collectVars(["BASE_URL", "LOG_LEVEL", "SESSION_SECRET"], wranglerVars, OPTIONS)).toEqual([
      { name: "ENABLED", expr: "v.boolean()" },
      { name: "MAX_ITEMS", expr: "v.number()" },
      { name: "LABEL", expr: "v.string()" },
      { name: "BASE_URL", expr: "v.string()" },
      { name: "LOG_LEVEL", expr: "v.string()" },
      { name: "SESSION_SECRET", expr: "v.pipe(v.string(), v.minLength(32))" },
    ]);
  });

  it("reads a null `vars` or `env` as none, and a null var as no object", () => {
    expect([
      collectNamedEnvVars({ env: null }, new Set(), OPTIONS),
      collectNamedEnvVars({ env: { dev: { vars: null } } }, new Set(), OPTIONS),
    ]).toEqual([[], []]);
    expect([...collectNamedEnvSchemas({ env: null }, OPTIONS), ...collectNamedEnvSchemas({ env: { dev: { vars: null } } }, OPTIONS)]).toEqual([]);
    expect(collectVars([], { EMPTY: null }, OPTIONS)).toEqual([{ name: "EMPTY", expr: "v.string()" }]);
  });

  it("puts no minLength on a refined name whose var holds a number", () => {
    expect(collectVars([], { SESSION_SECRET: 5 }, OPTIONS)).toEqual([{ name: "SESSION_SECRET", expr: "v.number()" }]);
  });

  it("reads no binding from an entry whose name is empty", () => {
    expect(collectBindings({ kv_namespaces: [{ binding: "", id: "x" }] }, OPTIONS)).toEqual([]);
  });

  it("types a JSON object or array var as the parsed value the Worker receives, never as a string", () => {
    const wranglerVars = { FLAGS: { beta: true }, ORIGINS: ["https://a.example"] };
    const entries = collectVars([], wranglerVars, OPTIONS);
    expect(entries).toEqual([
      { name: "FLAGS", expr: "v.record(v.string(), v.unknown())" },
      { name: "ORIGINS", expr: "v.array(v.unknown())" },
    ]);
    expect(collectNamedEnvVars({ env: { dev: { vars: wranglerVars } } }, new Set(), OPTIONS).map((entry) => entry.expr)).toEqual([
      "v.optional(v.record(v.string(), v.unknown()))",
      "v.optional(v.array(v.unknown()))",
    ]);
  });

  it("wraps each optional secret name in v.optional, keeping its refinement", () => {
    expect(collectVars(["API_KEY", "SESSION_SECRET"], {}, OPTIONS, new Map(), new Set(["SESSION_SECRET"]))).toEqual([
      { name: "API_KEY", expr: "v.string()" },
      { name: "SESSION_SECRET", expr: "v.optional(v.pipe(v.string(), v.minLength(32)))" },
    ]);
  });

  it("a secret name wins over a colliding wrangler var", () => {
    const result = collectVars(["BASE_URL"], { BASE_URL: "from-wrangler" }, OPTIONS);
    expect(result).toEqual([{ name: "BASE_URL", expr: "v.string()" }]);
  });

  it("types a secret as a string though a colliding var holds a number", () => {
    expect(collectVars(["PORT"], { PORT: 8080 }, OPTIONS)).toEqual([{ name: "PORT", expr: "v.string()" }]);
  });

  it("lists a secret name given twice once", () => {
    expect(collectVars(["API_KEY", "API_KEY"], {}, OPTIONS)).toEqual([{ name: "API_KEY", expr: "v.string()" }]);
  });

  it("types a top-level var a named environment gives another type as the union, so validation passes in that environment too", () => {
    const cfg = { vars: { PORT: "8080" }, env: { production: { vars: { PORT: 8080 } } } };
    expect(collectVars([], cfg.vars, DEFAULT_OPTIONS, collectNamedEnvSchemas(cfg, OPTIONS))).toEqual([
      { name: "PORT", expr: "v.union([v.string(), v.number()])" },
    ]);
  });

  it("keeps one schema, refined, when every environment gives a name the same type", () => {
    const cfg = { secrets: { required: ["SESSION_SECRET"] }, env: { production: { secrets: { required: ["SESSION_SECRET"] } } } };
    expect(collectVars(collectSecretNames(cfg), {}, OPTIONS, collectNamedEnvSchemas(cfg, OPTIONS))).toEqual([
      { name: "SESSION_SECRET", expr: "v.pipe(v.string(), v.minLength(32))" },
    ]);
  });

  it("returns no entries for empty inputs", () => {
    expect(collectVars([], {}, OPTIONS)).toEqual([]);
  });
});

describe("collectNamedEnvVars", () => {
  const cases: { name: string; cfg: Record<string, unknown>; declared: string[]; expected: Entry[] }[] = [
    {
      name: "types a var only env.dev declares by its value, optional",
      cfg: { env: { dev: { vars: { SITE_ORIGIN: "http://localhost", PORT: 8787, DEBUG: true } } } },
      declared: [],
      expected: [
        { name: "SITE_ORIGIN", expr: "v.optional(v.string())" },
        { name: "PORT", expr: "v.optional(v.number())" },
        { name: "DEBUG", expr: "v.optional(v.boolean())" },
      ],
    },
    {
      name: "types a required secret only env.dev declares as an optional string",
      cfg: { env: { dev: { secrets: { required: ["DEV_KEY"] } } } },
      declared: [],
      expected: [{ name: "DEV_KEY", expr: "v.optional(v.string())" }],
    },
    {
      name: "skips a name the top level already declares",
      cfg: { vars: { LOG_LEVEL: "info" }, env: { dev: { vars: { LOG_LEVEL: "debug", SITE_ORIGIN: "http://localhost" } } } },
      declared: ["LOG_LEVEL"],
      expected: [{ name: "SITE_ORIGIN", expr: "v.optional(v.string())" }],
    },
    {
      name: "types a name that is a var in one env and a secret in another as the union of both, as wrangler types it",
      cfg: { env: { dev: { vars: { TOKEN: 7 } }, prod: { secrets: { required: ["TOKEN"] } } } },
      declared: [],
      expected: [{ name: "TOKEN", expr: "v.optional(v.union([v.number(), v.string()]))" }],
    },
    { name: "returns nothing when `env` is null", cfg: { env: null }, declared: [], expected: [] },
    {
      name: "skips a null environment entry and reads the rest",
      cfg: { env: { staging: null, dev: { vars: { SITE_ORIGIN: "http://localhost" } } } },
      declared: [],
      expected: [{ name: "SITE_ORIGIN", expr: "v.optional(v.string())" }],
    },
    {
      name: "drops non-string and empty secret names",
      cfg: { env: { dev: { secrets: { required: ["DEV_KEY", 7, "", null] } } } },
      declared: [],
      expected: [{ name: "DEV_KEY", expr: "v.optional(v.string())" }],
    },
    { name: "returns nothing for a config without environments", cfg: { vars: { A: "a" } }, declared: ["A"], expected: [] },
  ];

  for (const { name, cfg, declared, expected } of cases) {
    it(name, () => {
      expect(collectNamedEnvVars(cfg, new Set(declared), DEFAULT_OPTIONS)).toEqual(expected);
    });
  }

  it("applies a refinement inside the optional wrapper", () => {
    const cfg = { env: { dev: { secrets: { required: ["SESSION_SECRET"] } } } };
    expect(collectNamedEnvVars(cfg, new Set(), OPTIONS)).toEqual([
      { name: "SESSION_SECRET", expr: "v.optional(v.pipe(v.string(), v.minLength(32)))" },
    ]);
  });

  it("names exactly the names wrangler types as optional on the top-level Env", async () => {
    const DEV_VARS = "";
    const shapes: Record<string, unknown>[] = [
      { env: { dev: { vars: { SITE_ORIGIN: "http://localhost" } } } },
      { env: { dev: { secrets: { required: ["DEV_KEY"] } } } },
      { env: { dev: { vars: { SITE_ORIGIN: "http://localhost", LOG_LEVEL: "debug" }, secrets: { required: ["DEV_KEY"] } } } },
      {
        vars: { LOG_LEVEL: "info" },
        secrets: { required: ["API_KEY"] },
        env: { dev: { vars: { LOG_LEVEL: "debug", SITE_ORIGIN: "http://localhost" }, secrets: { required: ["API_KEY", "DEV_KEY"] } } },
      },
    ];
    const wrangler = await Promise.all(shapes.map((cfg) => wranglerOptionalNames(cfg, DEV_VARS)));

    const ours = shapes.map((cfg) => {
      const declared = collectVars(collectSecretNames(cfg), (cfg.vars ?? {}) as Record<string, unknown>, DEFAULT_OPTIONS);
      return collectNamedEnvVars(cfg, new Set(declared.map((entry) => entry.name)), DEFAULT_OPTIONS)
        .map((entry) => entry.name)
        .toSorted();
    });
    expect(ours).toEqual(wrangler);
  }, 30_000);
});

describe("collectNamedEnvBindings", () => {
  it("types and validates a binding only a named environment declares, optional as wrangler types it", () => {
    const cfg = {
      kv_namespaces: [{ binding: "TOP", id: "y" }],
      env: {
        production: {
          kv_namespaces: [
            { binding: "PROD_KV", id: "x" },
            { binding: "TOP", id: "z" },
          ],
        },
        staging: { kv_namespaces: [{ binding: "PROD_KV", id: "w" }] },
      },
    };
    const declared = new Set(collectBindings(cfg, OPTIONS).map((entry) => entry.name));
    expect(collectNamedEnvBindings(cfg, declared, OPTIONS)).toEqual([
      {
        name: "PROD_KV",
        expr: `v.optional(v.pipe(v.custom<KVNamespace>(() => true), createVouchedCheck(${CHECK}, "must be a KV namespace binding")))`,
      },
    ]);
  });

  it("returns nothing for a config without environments", () => {
    expect(collectNamedEnvBindings({ kv_namespaces: [{ binding: "TOP", id: "y" }] }, new Set(["TOP"]), OPTIONS)).toEqual([]);
  });
});

describe("a name whose type differs between environments", () => {
  const vouched = (type: string, message: string) => `v.pipe(v.custom<${type}>(() => true), createVouchedCheck(${CHECK}, "${message}"))`;
  const KV = vouched("KVNamespace", "must be a KV namespace binding");
  const R2 = vouched("R2Bucket", "must be an R2 bucket binding");
  const kv = (binding: string) => ({ kv_namespaces: [{ binding, id: "x" }] });
  const r2 = (binding: string) => ({ r2_buckets: [{ binding, bucket_name: "x" }] });

  function entriesOf(cfg: Record<string, unknown>, opts: GenOptions = OPTIONS): Entry[] {
    const vars = (cfg.vars ?? {}) as Record<string, unknown>;
    const declared = [...collectBindings(cfg, opts), ...collectVars([], vars, opts, collectNamedEnvSchemas(cfg, opts))];
    const bound = [...declared, ...collectNamedEnvBindings(cfg, new Set(declared.map((entry) => entry.name)), opts)];
    return [...bound, ...collectNamedEnvVars(cfg, new Set(bound.map((entry) => entry.name)), opts)];
  }

  const cases: { name: string; cfg: Record<string, unknown>; expr: string }[] = [
    {
      name: "a top-level binding one environment redeclares as another kind",
      cfg: { ...kv("STORE"), env: { production: r2("STORE"), staging: kv("STORE") } },
      expr: `v.union([${KV}, ${R2}])`,
    },
    {
      name: "a binding two environments type differently",
      cfg: { env: { production: r2("STORE"), staging: kv("STORE") } },
      expr: `v.optional(v.union([${R2}, ${KV}]))`,
    },
    {
      name: "a top-level binding that is a var in an environment",
      cfg: { ...kv("STORE"), env: { staging: { vars: { STORE: "none" } } } },
      expr: `v.union([${KV}, v.string()])`,
    },
    {
      name: "a top-level var that is a binding in an environment",
      cfg: { vars: { STORE: "none" }, env: { staging: kv("STORE") } },
      expr: `v.union([v.string(), ${KV}])`,
    },
  ];

  for (const { name, cfg, expr } of cases) {
    it(`takes the union for ${name}`, () => {
      expect(entriesOf(cfg)).toEqual([{ name: "STORE", expr }]);
    });
  }

  it("keeps a policy-optional binding's union inside v.optional", () => {
    const cfg = { ...kv("STORE"), env: { production: r2("STORE") } };
    expect(entriesOf(cfg, { ...OPTIONS, optional: new Set(["STORE"]) })).toEqual([{ name: "STORE", expr: `v.optional(v.union([${KV}, ${R2}]))` }]);
  });
});

describe("collectPolicyVars", () => {
  const policy = (optional: string[]): GenOptions => ({ ...OPTIONS, optional: new Set(optional) });

  it("makes an optional name nothing declares an optional string", () => {
    expect(collectPolicyVars(new Set(), policy(["TURNSTILE_SITE_KEY"]))).toEqual([{ name: "TURNSTILE_SITE_KEY", expr: "v.optional(v.string())" }]);
  });

  it("skips an optional name something already declares", () => {
    expect(collectPolicyVars(new Set(["RATE_LIMITER"]), policy(["RATE_LIMITER", "TURNSTILE_SITE_KEY"]))).toEqual([
      { name: "TURNSTILE_SITE_KEY", expr: "v.optional(v.string())" },
    ]);
  });

  it("applies a refinement inside the optional wrapper", () => {
    expect(collectPolicyVars(new Set(), policy(["SESSION_SECRET"]))).toEqual([
      { name: "SESSION_SECRET", expr: "v.optional(v.pipe(v.string(), v.minLength(32)))" },
    ]);
  });

  it("returns nothing when the policy names no optional", () => {
    expect(collectPolicyVars(new Set(), DEFAULT_OPTIONS)).toEqual([]);
  });
});

describe("refuseOptionalVars", () => {
  const policy = (optional: string[]): GenOptions => ({ ...OPTIONS, optional: new Set(optional) });

  it("throws on every optional name a top-level var also sets, naming each", () => {
    expect(() => refuseOptionalVars({ ANALYTICS_ID: "x", HOST: "y", LOG_LEVEL: "info" }, policy(["ANALYTICS_ID", "HOST", "RATE_LIMITER"]))).toThrow(
      `optional "ANALYTICS_ID", "HOST" also in wrangler.jsonc's top-level vars`,
    );
  });

  it("passes an optional binding or dashboard-only name that no top-level var sets", () => {
    expect(() => refuseOptionalVars({ LOG_LEVEL: "info" }, policy(["RATE_LIMITER", "ANALYTICS_ID"]))).not.toThrow();
  });
});

describe("collectRateLimits", () => {
  const TWO = {
    ratelimits: [
      { name: "LOGIN_LIMITER", namespace_id: "1001", simple: { limit: 5, period: 60 } },
      { name: "API_LIMITER", namespace_id: "1002", simple: { limit: 100, period: 10 } },
    ],
  };

  it("reads each entry's name and simple window", () => {
    expect(collectRateLimits(TWO)).toEqual({ LOGIN_LIMITER: { limit: 5, period: 60 }, API_LIMITER: { limit: 100, period: 10 } });
  });

  it("keeps a binding named after a prototype member as its own entry", () => {
    const table = collectRateLimits({ ratelimits: [{ name: "__proto__", simple: { limit: 2, period: 10 } }] });
    expect([Object.keys(table), Object.getPrototypeOf(table) === Object.prototype]).toEqual([["__proto__"], true]);
  });

  it("refuses an env's period change on a binding named after a prototype member, and ignores one the top level lacks", () => {
    const named = (name: string, period: number) => ({ name, simple: { limit: 1, period } });
    const cfg = { ratelimits: [named("constructor", 10)], env: { staging: { ratelimits: [named("constructor", 60), named("toString", 60)] } } };
    expect(() => collectRateLimits(cfg)).toThrow('ratelimits "constructor": env.staging declares period 60, the top level 10');
    expect(collectRateLimits({ env: { staging: { ratelimits: [named("toString", 60)] } } })).toEqual({});
  });

  const empty: { name: string; cfg: Record<string, unknown> }[] = [
    { name: "a config with no ratelimits", cfg: {} },
    { name: "an empty ratelimits list", cfg: { ratelimits: [] } },
    { name: "a null env", cfg: { env: null } },
    { name: "entries that are no object", cfg: { ratelimits: [null, "LOGIN_LIMITER", 7] } },
    {
      name: "entries whose name is missing, empty or no string",
      cfg: { ratelimits: [{}, { name: "" }, { name: 7 }].map((entry) => ({ ...entry, simple: { limit: 1, period: 10 } })) },
    },
    {
      name: "a binding declared only inside a named env",
      cfg: { env: { staging: { ratelimits: [{ name: "STAGING_ONLY", simple: { limit: 1, period: 10 } }] } } },
    },
  ];
  for (const { name, cfg } of empty) {
    it(`returns an empty table for ${name}`, () => {
      expect(collectRateLimits(cfg)).toEqual({});
    });
  }

  it("fails a missing simple.period, naming the binding", () => {
    expect(() => collectRateLimits({ ratelimits: [{ name: "LOGIN_LIMITER", simple: { limit: 5 } }] })).toThrow(
      'ratelimits "LOGIN_LIMITER": simple.period must be 10 or 60, got undefined',
    );
  });

  it("fails an entry with no simple block at all, naming the binding", () => {
    expect(() => collectRateLimits({ ratelimits: [{ name: "LOGIN_LIMITER", namespace_id: "1001" }] })).toThrow(
      'ratelimits "LOGIN_LIMITER": simple.period must be 10 or 60',
    );
  });

  const badPeriods: { period: unknown; shown: string }[] = [
    { period: 30, shown: "30" },
    { period: 0, shown: "0" },
    { period: "60", shown: '"60"' },
  ];
  for (const { period, shown } of badPeriods) {
    it(`fails a simple.period of ${shown}, naming the binding and the value`, () => {
      expect(() => collectRateLimits({ ratelimits: [{ name: "API_LIMITER", simple: { limit: 100, period } }] })).toThrow(
        new Error(`ratelimits "API_LIMITER": simple.period must be 10 or 60, got ${shown}`),
      );
    });
  }

  const badLimits: { limit: unknown; shown: string }[] = [
    { limit: undefined, shown: "undefined" },
    { limit: 0, shown: "0" },
    { limit: -1, shown: "-1" },
    { limit: 1.5, shown: "1.5" },
    { limit: "100", shown: '"100"' },
  ];
  for (const { limit, shown } of badLimits) {
    it(`fails a simple.limit of ${shown}, naming the binding`, () => {
      expect(() => collectRateLimits({ ratelimits: [{ name: "API_LIMITER", simple: { limit, period: 60 } }] })).toThrow(
        `ratelimits "API_LIMITER": simple.limit must be a positive integer`,
      );
    });
  }

  it("accepts a limit of 1, the smallest positive integer", () => {
    expect(collectRateLimits({ ratelimits: [{ name: "API_LIMITER", simple: { limit: 1, period: 60 } }] })).toEqual({
      API_LIMITER: { limit: 1, period: 60 },
    });
  });

  it("fails a named env that changes a binding's period, naming the binding and the environment", () => {
    const simple = { limit: 5, period: 10 };
    const cfg = { ...TWO, env: { staging: { ratelimits: [{ name: "LOGIN_LIMITER", namespace_id: "1001", simple }] } } };
    expect(() => collectRateLimits(cfg)).toThrow('ratelimits "LOGIN_LIMITER": env.staging declares');
  });

  it("generates a named env that sets its own limit, keeping each binding's top-level limit", () => {
    const cfg = { ...TWO, env: { dev: { ratelimits: [{ name: "LOGIN_LIMITER", namespace_id: "1001", simple: { limit: 500, period: 60 } }] } } };
    expect(collectRateLimits(cfg)).toEqual({ LOGIN_LIMITER: { limit: 5, period: 60 }, API_LIMITER: { limit: 100, period: 10 } });
  });

  it("fails an env.dev that changes a binding's period, with the whole message naming the binding, the env and both periods", () => {
    const cfg = { ...TWO, env: { dev: { ratelimits: [{ name: "LOGIN_LIMITER", namespace_id: "1001", simple: { limit: 500, period: 10 } }] } } };
    expect(() => collectRateLimits(cfg)).toThrow(
      new Error('ratelimits "LOGIN_LIMITER": env.dev declares period 10, the top level 60 — a binding has one period across environments'),
    );
  });

  it("names the environment that drifts, not the first one declared", () => {
    const same = { ratelimits: [{ name: "LOGIN_LIMITER", simple: { limit: 5, period: 60 } }] };
    const cfg = { ...TWO, env: { staging: same, production: { ratelimits: [{ name: "LOGIN_LIMITER", simple: { limit: 5, period: 10 } }] } } };
    expect(() => collectRateLimits(cfg)).toThrow('ratelimits "LOGIN_LIMITER": env.production declares');
  });

  it("passes a named env that restates every binding's window unchanged", () => {
    const cfg = { ...TWO, env: { staging: { ratelimits: TWO.ratelimits }, production: { ratelimits: [TWO.ratelimits[1]] } } };
    expect(collectRateLimits(cfg)).toEqual({ LOGIN_LIMITER: { limit: 5, period: 60 }, API_LIMITER: { limit: 100, period: 10 } });
  });
});

describe("emit", () => {
  it("imports `v` alone for a schema that holds no binding, so the module carries no unused import", () => {
    expect(emit([{ name: "BASE_URL", expr: "v.string()" }], "forge cf gen env")).toContain(`import { v } from "@y-core/forge/validation";`);
  });

  const COMMAND = "forge cf gen env --out src/app/env-schema.ts";

  it("renders the header, the import of what the schema uses, the type, the schema, and the DeclaredEnv augmentation", () => {
    const entries: Entry[] = [
      { name: "SETTINGS", expr: `v.pipe(v.custom<KVNamespace>(() => true), createVouchedCheck(${CHECK}, "must be a KV namespace binding"))` },
      { name: "BASE_URL", expr: "v.string()" },
    ];
    expect(emit(entries, COMMAND)).toBe(`// GENERATED — do not edit; run \`forge cf gen env --out src/app/env-schema.ts\`.

import { createVouchedCheck, v } from "@y-core/forge/validation";

/** The Worker's binding/var surface as a type — inferred from \`EnvSchema\`. */
export type Env = v.InferOutput<typeof EnvSchema>;

/** The Worker's binding/var surface as a runtime valibot schema. */
export const EnvSchema = v.object({
  SETTINGS: v.pipe(v.custom<KVNamespace>(() => true), createVouchedCheck(${CHECK}, "must be a KV namespace binding")),
  BASE_URL: v.string(),
});

declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
`);
  });

  const commands = ["forge cf gen env", COMMAND, "forge cf gen env --wrangler wrangler.prod.jsonc --config config/prod.env.ts"];
  for (const command of commands) {
    it(`names \`${command}\` on the first line`, () => {
      expect(emit([], command).split("\n")[0]).toBe(`// GENERATED — do not edit; run \`${command}\`.`);
    });
  }

  it("declares the Env type before the EnvSchema const", () => {
    const lines = emit([{ name: "BASE_URL", expr: "v.string()" }], COMMAND).split("\n");
    const declarations = lines.filter((line) => line.startsWith("export ")).map((line) => line.split(" ").slice(0, 3).join(" "));
    expect(declarations).toEqual(["export type Env", "export const EnvSchema"]);
  });

  it("ends with the block that merges Env into the config namespace's DeclaredEnv", () => {
    const source = emit([{ name: "BASE_URL", expr: "v.string()" }], COMMAND);
    expect(source.slice(source.indexOf("declare module"))).toBe(`declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
`);
  });

  it("writes a module the comment budget passes", () => {
    const source = emit([{ name: "BASE_URL", expr: "v.string()" }], COMMAND);
    expect(validateCommentBudget("src/app/env.schema.ts", source)).toEqual([]);
  });

  it("quotes a key that is not a valid identifier, so the generated module still parses", () => {
    expect(emit([{ name: "WEIRD-KEY", expr: "v.string()" }], COMMAND)).toContain(`  "WEIRD-KEY": v.string(),`);
  });

  const WINDOWS = { LOGIN_LIMITER: { limit: 5, period: 60 }, API_LIMITER: { limit: 100, period: 10 } } as const;

  it("renders RATELIMITS between EnvSchema and the DeclaredEnv augmentation, one row per binding", () => {
    expect(emit([{ name: "BASE_URL", expr: "v.string()" }], COMMAND, WINDOWS))
      .toBe(`// GENERATED — do not edit; run \`forge cf gen env --out src/app/env-schema.ts\`.

import { v } from "@y-core/forge/validation";

/** The Worker's binding/var surface as a type — inferred from \`EnvSchema\`. */
export type Env = v.InferOutput<typeof EnvSchema>;

/** The Worker's binding/var surface as a runtime valibot schema. */
export const EnvSchema = v.object({
  BASE_URL: v.string(),
});

/** Each rate-limit binding's top-level window from \`wrangler.jsonc\`'s \`ratelimits\`; an environment may set its own \`limit\`, never its \`period\`. */
export const RATELIMITS = {
  LOGIN_LIMITER: { limit: 5, period: 60 },
  API_LIMITER: { limit: 100, period: 10 },
} as const;

declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
`);
  });

  it("renders no RATELIMITS for an empty table, byte-identical to a module given none", () => {
    const entries: Entry[] = [{ name: "BASE_URL", expr: "v.string()" }];
    expect(emit(entries, COMMAND, {})).toBe(emit(entries, COMMAND));
    expect(emit(entries, COMMAND)).not.toContain("RATELIMITS");
  });

  it("writes a module with a rate-limit table the comment budget passes", () => {
    const source = emit([{ name: "BASE_URL", expr: "v.string()" }], COMMAND, WINDOWS);
    expect(validateCommentBudget("src/app/env.schema.ts", source)).toEqual([]);
  });

  it("quotes a rate-limit name that is not a valid identifier", () => {
    expect(emit([], COMMAND, { "LOGIN-LIMITER": { limit: 5, period: 60 } })).toContain(`  "LOGIN-LIMITER": { limit: 5, period: 60 },`);
  });
});
