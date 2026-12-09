import { describe, expect, it } from "bun:test";

import { createTestContext } from "../testing/context";
import { v } from "../validation/validation";
import { createBindingSchema, createBindingSetSchema, validateBindings, validateEnv } from "./env-validation";

const KV = { get: () => undefined, put: () => undefined };

describe("createBindingSchema()", () => {
  it("accepts an env whose binding carries every named method", () => {
    expect(validateEnv({ LOGS_KV: KV }, createBindingSchema("LOGS_KV", ["get", "put"], "a KV namespace binding"))).toEqual({ LOGS_KV: KV });
  });

  it("fails a required binding that is absent", () => {
    expect(() => validateEnv({}, createBindingSchema("LOGS_KV", ["get", "put"], "a KV namespace binding"))).toThrow(
      "Invalid environment: LOGS_KV: missing",
    );
  });

  it("passes an optional binding that is absent", () => {
    expect(validateEnv({}, createBindingSchema("LOGS_KV", ["get", "put"], "a KV namespace binding", { optional: true }))).toEqual({});
  });

  it("still fails an optional binding that is present with the wrong shape", () => {
    expect(() =>
      validateEnv(
        { LOGS_KV: { get: () => undefined } },
        createBindingSchema("LOGS_KV", ["get", "put"], "a KV namespace binding", { optional: true }),
      ),
    ).toThrow("Invalid environment: LOGS_KV: must be a KV namespace binding");
  });

  it("fails a required binding present with the wrong shape", () => {
    expect(() => validateEnv({ LOGS_KV: {} }, createBindingSchema("LOGS_KV", ["get", "put"], "a KV namespace binding"))).toThrow(
      "Invalid environment: LOGS_KV: must be a KV namespace binding",
    );
  });
});

describe("createBindingSetSchema()", () => {
  const SPECS = [
    { name: "DB", methods: ["prepare"], label: "a D1 database binding" },
    { name: "LOGS_KV", methods: ["get", "put"], label: "a KV namespace binding", optional: true },
  ];

  it("validates several bindings in one pass, the optional one absent", () => {
    const db = { prepare: () => undefined };

    expect(validateEnv({ DB: db }, createBindingSetSchema(SPECS))).toEqual({ DB: db });
  });

  it("fails on the required binding while the optional one is absent", () => {
    expect(() => validateEnv({}, createBindingSetSchema(SPECS))).toThrow("Invalid environment: DB: missing");
  });

  it("fails on the optional binding when it is present with the wrong shape", () => {
    expect(() => validateEnv({ DB: { prepare: () => undefined }, LOGS_KV: {} }, createBindingSetSchema(SPECS))).toThrow(
      "Invalid environment: LOGS_KV: must be a KV namespace binding",
    );
  });
});

describe("validateBindings()", () => {
  const next = async (): Promise<Response> => new Response("ok");

  function createCountingSchema(): { schema: v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>; checks: () => number } {
    let count = 0;
    const schema = v.pipe(
      v.unknown(),
      v.check((env) => {
        count += 1;
        return typeof env === "object" && env !== null && "DB" in env;
      }),
    );
    return { schema, checks: () => count };
  }

  const run = (middleware: ReturnType<typeof validateBindings>, env: object) =>
    middleware(createTestContext(new Request("http://test/"), { env }), next);

  it("fails every request on an env that failed, never caching the failure", async () => {
    const { schema, checks } = createCountingSchema();
    const middleware = validateBindings(schema);
    const broken = {};
    await expect(run(middleware, broken)).rejects.toThrow("Invalid environment: root: check");
    await expect(run(middleware, broken)).rejects.toThrow("Invalid environment: root: check");
    expect(checks()).toBe(2);
  });

  it("checks one env once across repeated requests", async () => {
    const { schema, checks } = createCountingSchema();
    const middleware = validateBindings(schema);
    const env = { DB: {} };
    await run(middleware, env);
    await run(middleware, env);
    expect(checks()).toBe(1);
  });

  it("checks again when the env reference changes", async () => {
    const { schema, checks } = createCountingSchema();
    const middleware = validateBindings(schema);
    await run(middleware, { DB: {} });
    await expect(run(middleware, {})).rejects.toThrow("Invalid environment: root: check");
    expect(checks()).toBe(2);
  });
});
