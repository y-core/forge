import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import type { AppContext } from "../../context/types";
import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { collectExecutionContext } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { mapHandler } from "../../testing/route";
import {
  checkSchemaHealth,
  createSchemaHealthMemo,
  createSchemaHealthCheck,
  buildSchemaHealthCheck,
  createSchemaHealthMonitor,
  buildSchemaHealthMonitor,
} from "./health";
import { INVENTORY_SELECT, RECORDED_FINGERPRINT_SELECT } from "./schema";
import type { D1DatabaseLike } from "./types";

const USERS_FINGERPRINT = "046121e94a6c7bc85d1b4f8a42890e238cd64a5ed53cf02e1e108c876021940e";
const EMPTY_FINGERPRINT = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const USERS_ROW = { type: "table", name: "users", tbl_name: "users", sql: "CREATE TABLE users (id)" };

function db(rows: Record<string, unknown>[] | null, inventory: Record<string, unknown>[] = [USERS_ROW]) {
  const reads: string[] = [];
  const database = createFakeD1(
    (sql) => {
      reads.push(sql);
      if (sql === RECORDED_FINGERPRINT_SELECT) return rows ?? [];
      if (sql === INVENTORY_SELECT) return inventory;
      throw new Error(`unexpected statement: ${sql}`);
    },
    {
      failOn: (sql) => {
        if (rows === null && sql === RECORDED_FINGERPRINT_SELECT) {
          reads.push(sql);
          return new Error("D1_ERROR: no such table: _forge_migrations");
        }
        return null;
      },
    },
  );
  return Object.assign(database, { reads });
}

function heldOpen(database: D1DatabaseLike) {
  const prepared: string[] = [];
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gated: D1DatabaseLike = {
    ...database,
    prepare: (query) => {
      prepared.push(query);
      const statement = database.prepare(query);
      return { ...statement, all: async <T>() => gate.then(() => statement.all<T>()) };
    },
  };
  return { db: gated, prepared, release };
}

function locked() {
  return createFakeD1(() => [], { failOn: () => new Error("D1_ERROR: database is locked") });
}

function capturingLogger() {
  const records: { level: string; message: string; data: Record<string, unknown> | undefined }[] = [];
  const logger = createLogger("storage/db", {
    channels: [{ write: (record: LogRecord) => void records.push({ level: record.level, message: record.message, data: record.data }) }],
  });
  return { logger, records };
}

type Env = { DB?: D1DatabaseLike };

describe("checkSchemaHealth()", () => {
  it("reports unavailable without reading the inventory when _forge_migrations does not exist", async () => {
    const database = db(null);
    expect(await checkSchemaHealth(database)).toEqual({ state: "unavailable", recorded: null, actual: null });
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT]);
  });

  it("reports unrecorded when the migrations table has no rows", async () => {
    expect(await checkSchemaHealth(db([]))).toEqual({ state: "unrecorded", recorded: null, actual: USERS_FINGERPRINT });
  });

  it("reports unrecorded when the latest row's fingerprint is NULL", async () => {
    expect(await checkSchemaHealth(db([{ fingerprint: null }]))).toEqual({ state: "unrecorded", recorded: null, actual: USERS_FINGERPRINT });
  });

  it("reports match when the recorded fingerprint is what the schema hashes to now", async () => {
    expect(await checkSchemaHealth(db([{ fingerprint: USERS_FINGERPRINT }]))).toEqual({
      state: "match",
      recorded: USERS_FINGERPRINT,
      actual: USERS_FINGERPRINT,
    });
  });

  it("reports mismatch when the recorded fingerprint differs from what the schema hashes to now", async () => {
    expect(await checkSchemaHealth(db([{ fingerprint: EMPTY_FINGERPRINT }]))).toEqual({
      state: "mismatch",
      recorded: EMPTY_FINGERPRINT,
      actual: USERS_FINGERPRINT,
    });
  });

  it("hashes the empty string for a database with nothing of the app's in it", async () => {
    expect(await checkSchemaHealth(db([{ fingerprint: EMPTY_FINGERPRINT }], []))).toEqual({
      state: "match",
      recorded: EMPTY_FINGERPRINT,
      actual: EMPTY_FINGERPRINT,
    });
  });

  it("propagates any error other than a missing migrations table", async () => {
    const database = createFakeD1(() => [], { failOn: () => new Error("D1_ERROR: database is locked") });
    await expect(checkSchemaHealth(database)).rejects.toThrow("D1_ERROR: database is locked");
  });
});

describe("createSchemaHealthCheck()", () => {
  const context = (DB?: D1DatabaseLike) => ({ env: { DB } }) as unknown as AppContext<Env>;
  const check = createSchemaHealthCheck<Env>((c) => c.env.DB);

  it("passes on match, unrecorded and unavailable", async () => {
    expect(await check(context(db([{ fingerprint: USERS_FINGERPRINT }])))).toBe(true);
    expect(await check(context(db([])))).toBe(true);
    expect(await check(context(db(null)))).toBe(true);
  });

  it("fails only on mismatch", async () => {
    expect(await check(context(db([{ fingerprint: EMPTY_FINGERPRINT }])))).toBe(false);
  });

  it("fails when the binding is absent", async () => {
    expect(await check(context(undefined))).toBe(false);
  });

  it("reads the schema once per env reference, so an unauthenticated health route costs two statements and not two per request", async () => {
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const cached = createSchemaHealthCheck<Env>((c) => c.env.DB);
    const env = { env: { DB: database } } as unknown as AppContext<Env>;

    expect([await cached(env), await cached(env), await cached(env)]).toEqual([true, true, true]);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);

    expect(await cached({ env: { DB: database } } as unknown as AppContext<Env>)).toBe(true);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT, RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
  });

  it("recovers once a migration repairs the schema, without waiting for the isolate to recycle", async () => {
    const reads: string[] = [];
    let recorded = EMPTY_FINGERPRINT;
    const database = createFakeD1((sql) => {
      reads.push(sql);
      if (sql === RECORDED_FINGERPRINT_SELECT) return [{ fingerprint: recorded }];
      if (sql === INVENTORY_SELECT) return [USERS_ROW];
      throw new Error(`unexpected statement: ${sql}`);
    });
    const recovering = createSchemaHealthCheck<Env>((c) => c.env.DB);
    const env = { env: { DB: database } } as unknown as AppContext<Env>;

    expect(await recovering(env)).toBe(false);
    expect(reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);

    recorded = USERS_FINGERPRINT;

    expect(await recovering(env)).toBe(true);
    expect(reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT, RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
  });

  it("forgets a rejected probe, so the next request under the same env reads again rather than failing for the isolate's life", async () => {
    const reads: string[] = [];
    let failures = 1;
    const database = createFakeD1(
      (sql) => {
        reads.push(sql);
        if (sql === RECORDED_FINGERPRINT_SELECT) return [{ fingerprint: USERS_FINGERPRINT }];
        if (sql === INVENTORY_SELECT) return [USERS_ROW];
        throw new Error(`unexpected statement: ${sql}`);
      },
      {
        failOn: (sql) => {
          if (sql !== RECORDED_FINGERPRINT_SELECT || failures === 0) return null;
          failures -= 1;
          reads.push(sql);
          return new Error("D1_ERROR: database is locked");
        },
      },
    );
    const retried = createSchemaHealthCheck<Env>((c) => c.env.DB);
    const env = { env: { DB: database } } as unknown as AppContext<Env>;

    await expect(retried(env)).rejects.toThrow("D1_ERROR: database is locked");
    expect(await retried(env)).toBe(true);
    expect(reads).toEqual([RECORDED_FINGERPRINT_SELECT, RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
  });

  it("keeps the newer check cached when an older one settles on a mismatch, so no third check starts", async () => {
    const interleaved = createSchemaHealthCheck<Env>((c) => c.env.DB);
    const older = heldOpen(db([{ fingerprint: EMPTY_FINGERPRINT }]));
    const newer = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const newerEnv = context(newer.db);

    const first = interleaved(context(older.db));
    const second = interleaved(newerEnv);
    older.release();
    expect(await first).toBe(false);

    const third = interleaved(newerEnv);
    newer.release();
    expect([await second, await third]).toEqual([true, true]);
    expect([older.prepared, newer.prepared]).toEqual([
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
    ]);
  });

  it("keeps the newer check cached when an older one rejects, so no third check starts", async () => {
    const interleaved = createSchemaHealthCheck<Env>((c) => c.env.DB);
    const older = heldOpen(locked());
    const newer = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const newerEnv = context(newer.db);

    const first = interleaved(context(older.db));
    const second = interleaved(newerEnv);
    older.release();
    await expect(first).rejects.toThrow("D1_ERROR: database is locked");

    const third = interleaved(newerEnv);
    newer.release();
    expect([await second, await third]).toEqual([true, true]);
    expect([older.prepared, newer.prepared]).toEqual([[RECORDED_FINGERPRINT_SELECT], [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]]);
  });
});

describe("createSchemaHealthMemo()", () => {
  const fingerprintReads = (reads: string[]) => reads.filter((read) => read === RECORDED_FINGERPRINT_SELECT).length;

  it("reuses a settled match under the same env until recheckMs has passed, and reads again at exactly recheckMs or on an env change", async () => {
    for (const reuseMismatch of [true, false]) {
      const database = db([{ fingerprint: USERS_FINGERPRINT }]);
      const memo = createSchemaHealthMemo(100);
      const [a, b] = [{}, {}];
      const after: number[] = [];
      for (const [env, at] of [
        [a, 0],
        [a, 99],
        [a, 100],
        [a, 199],
        [b, 199],
      ] as const) {
        await memo.read(database, env, at, reuseMismatch);
        after.push(fingerprintReads(database.reads));
      }
      expect([reuseMismatch, after]).toEqual([reuseMismatch, [1, 1, 2, 2, 3]]);
    }
  });

  it("reuses a cached mismatch only for a caller that accepts one, and then serves both callers the new read", async () => {
    let recorded = EMPTY_FINGERPRINT;
    const reads: string[] = [];
    const database = createFakeD1((sql) => {
      reads.push(sql);
      return sql === RECORDED_FINGERPRINT_SELECT ? [{ fingerprint: recorded }] : [USERS_ROW];
    });
    const memo = createSchemaHealthMemo(100);
    const env = {};

    const mismatch = memo.read(database, env, 0, true);
    expect((await mismatch).state).toBe("mismatch");
    expect((await memo.read(database, env, 1, true)).state).toBe("mismatch");
    expect(fingerprintReads(reads)).toBe(1);

    recorded = USERS_FINGERPRINT;
    const reread = memo.read(database, env, 2, false);
    expect([reread === mismatch, (await reread).state, fingerprintReads(reads)]).toEqual([false, "match", 2]);
    expect(await Promise.all([memo.read(database, env, 3, true), memo.read(database, env, 3, false)])).toEqual([await reread, await reread]);
    expect(fingerprintReads(reads)).toBe(2);
  });

  it("reuses a pending read for both kinds of caller", async () => {
    const pending = heldOpen(db([{ fingerprint: EMPTY_FINGERPRINT }]));
    const memo = createSchemaHealthMemo(100);
    const env = {};

    const tolerant = memo.read(pending.db, env, 0, true);
    const strict = memo.read(pending.db, env, 0, false);
    expect(pending.prepared).toEqual([RECORDED_FINGERPRINT_SELECT]);
    pending.release();
    expect([(await tolerant).state, (await strict).state, pending.prepared]).toEqual([
      "mismatch",
      "mismatch",
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
    ]);
  });

  it("keeps a newer read when an older one under another env rejects after it started", async () => {
    const older = heldOpen(locked());
    const newer = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const memo = createSchemaHealthMemo(100);
    const newerEnv = {};

    const first = memo.read(older.db, {}, 0, false);
    const second = memo.read(newer.db, newerEnv, 0, false);
    older.release();
    await expect(first).rejects.toThrow("D1_ERROR: database is locked");

    const third = memo.read(newer.db, newerEnv, 1, false);
    newer.release();
    expect([(await second).state, (await third).state, newer.prepared]).toEqual([
      "match",
      "match",
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
    ]);
  });

  it("keeps a newer read reusable when an older one under another env settles on a mismatch after it started", async () => {
    const older = heldOpen(db([{ fingerprint: EMPTY_FINGERPRINT }]));
    const newer = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const memo = createSchemaHealthMemo(100);
    const newerEnv = {};

    const first = memo.read(older.db, {}, 0, false);
    const second = memo.read(newer.db, newerEnv, 0, false);
    older.release();
    expect((await first).state).toBe("mismatch");

    const third = memo.read(newer.db, newerEnv, 1, false);
    newer.release();
    expect([(await second).state, (await third).state, newer.prepared]).toEqual([
      "match",
      "match",
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
    ]);
  });

  it("forgets a lone rejected read, so the next one under the same env reads again", async () => {
    const reads: string[] = [];
    let failures = 1;
    const database = createFakeD1(
      (sql) => {
        reads.push(sql);
        return sql === RECORDED_FINGERPRINT_SELECT ? [{ fingerprint: USERS_FINGERPRINT }] : [USERS_ROW];
      },
      {
        failOn: (sql) => {
          if (sql !== RECORDED_FINGERPRINT_SELECT || failures === 0) return null;
          failures -= 1;
          reads.push(sql);
          return new Error("D1_ERROR: database is locked");
        },
      },
    );
    const memo = createSchemaHealthMemo(100);
    const env = {};

    await expect(memo.read(database, env, 0, true)).rejects.toThrow("D1_ERROR: database is locked");
    expect((await memo.read(database, env, 1, true)).state).toBe("match");
    expect(reads).toEqual([RECORDED_FINGERPRINT_SELECT, RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
  });

  it("reads afresh once a reused read has not settled by the settle deadline", async () => {
    const stalled = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const memo = createSchemaHealthMemo(100, 20);
    const env = {};

    void memo.read(stalled.db, env, 0, false);
    expect([(await memo.read(database, env, 1, false)).state, stalled.prepared, fingerprintReads(database.reads)]).toEqual([
      "match",
      [RECORDED_FINGERPRINT_SELECT],
      1,
    ]);
    expect((await memo.read(database, env, 2, false)).state).toBe("match");
    expect(fingerprintReads(database.reads)).toBe(1);
  });

  it("starts one further read for every reader waiting on one that never settles, or that rejects", async () => {
    for (const lose of [() => new Promise<never>(() => {}), () => Promise.reject(new Error("the request that started it is gone"))]) {
      const healthy = db([{ fingerprint: USERS_FINGERPRINT }]);
      let reads = 0;
      const database = {
        prepare(sql: string) {
          if (sql !== RECORDED_FINGERPRINT_SELECT) return healthy.prepare(sql);
          reads += 1;
          return reads === 1 ? { all: lose } : healthy.prepare(sql);
        },
      } as unknown as D1DatabaseLike;
      const memo = createSchemaHealthMemo(1_000, 5);
      const env = {};
      memo.read(database, env, 0, true).catch(() => {});
      const readers = await Promise.all(Array.from({ length: 20 }, () => memo.read(database, env, 0, true)));
      expect([readers.map(({ state }) => state), reads]).toEqual([Array.from({ length: 20 }, () => "match"), 2]);
    }
  });

  it.each([
    { how: "rejects", lose: () => Promise.reject(new Error("the request that started it is gone")) },
    { how: "never settles", lose: () => new Promise<never>(() => {}) },
  ])("answers every other reader when the read one of them restarted $how too, starting one more between them", async ({ lose }) => {
    const healthy = db([{ fingerprint: USERS_FINGERPRINT }]);
    let reads = 0;
    const database = {
      prepare(sql: string) {
        if (sql !== RECORDED_FINGERPRINT_SELECT) return healthy.prepare(sql);
        reads += 1;
        return reads <= 2 ? { all: lose } : healthy.prepare(sql);
      },
    } as unknown as D1DatabaseLike;
    const memo = createSchemaHealthMemo(1_000, 5);
    const env = {};
    memo.read(database, env, 0, true).catch(() => {});
    // The first reader to lose the read restarts it, so its own answer is the second loss.
    memo.read(database, env, 0, true).catch(() => {});
    const readers = await Promise.all(Array.from({ length: 20 }, () => memo.read(database, env, 0, true)));
    expect([readers.map(({ state }) => state), reads]).toEqual([Array.from({ length: 20 }, () => "match"), 3]);
  });

  it("shares a reused read that settles before the settle deadline", async () => {
    const pending = heldOpen(db([{ fingerprint: USERS_FINGERPRINT }]));
    const memo = createSchemaHealthMemo(100, 1_000);
    const env = {};

    const first = memo.read(pending.db, env, 0, false);
    const reused = memo.read(pending.db, env, 1, false);
    pending.release();
    expect([(await first).state, (await reused).state, pending.prepared]).toEqual([
      "match",
      "match",
      [RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT],
    ]);
  });
});

describe("buildSchemaHealthCheck() and buildSchemaHealthMonitor() over one memo", () => {
  function shared(now: () => number) {
    const { logger, records } = capturingLogger();
    const memo = createSchemaHealthMemo(100);
    const forge = new Forge<Env>();
    forge.use("*", buildSchemaHealthMonitor<Env>({ binding: (c) => c.env.DB, logger, now, recheckMs: 100 }, memo));
    mapHandler(forge, "GET", "/", () => new Response("ok"));
    return { forge, records, check: buildSchemaHealthCheck<Env>((c) => c.env.DB, memo, now) };
  }

  it("answers the check from the monitor's read, timed by the clock each caller read", async () => {
    let clock = 1_000;
    const { forge, records, check } = shared(() => clock);
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const env = { DB: database };
    const c = { env } as unknown as AppContext<Env>;

    expect((await forge.request("/", {}, env)).status).toBe(200);
    clock = 1_099;
    expect(await check(c)).toBe(true);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);

    clock = 1_100;
    expect(await check(c)).toBe(true);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT, RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
    expect(records.map((record) => `${record.level} ${String(record.data?.state)}`)).toEqual(["info match"]);
  });

  it("logs the verdict of a read the check started, once per window, without reading again", async () => {
    const { forge, records, check } = shared(() => 1_000);
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const env = { DB: database };

    expect(await check({ env } as unknown as AppContext<Env>)).toBe(true);
    await forge.request("/", {}, env);
    await forge.request("/", {}, env);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
    expect(records.map((record) => `${record.level} ${String(record.data?.state)}`)).toEqual(["info match"]);
  });

  it("fails the check without reading when the binding is absent", async () => {
    const { check } = shared(() => 1_000);
    expect(await check({ env: {} } as unknown as AppContext<Env>)).toBe(false);
  });
});

describe("createSchemaHealthMonitor()", () => {
  function app(logger: ReturnType<typeof createLogger>) {
    const forge = new Forge<Env>();
    forge.use("*", createSchemaHealthMonitor<Env>({ binding: (c) => c.env.DB, logger }));
    mapHandler(forge, "GET", "/", () => new Response("ok"));
    return forge;
  }

  it("logs the state at info on match and serves the request", async () => {
    const { logger, records } = capturingLogger();
    const res = await app(logger).request("/", {}, { DB: db([{ fingerprint: USERS_FINGERPRINT }]) });
    expect(res.status).toBe(200);
    expect(records).toEqual([
      { level: "info", message: "d1.schema.health", data: { state: "match", recorded: USERS_FINGERPRINT, actual: USERS_FINGERPRINT } },
    ]);
  });

  it("logs at warn on mismatch and still serves the request", async () => {
    const { logger, records } = capturingLogger();
    const res = await app(logger).request("/", {}, { DB: db([{ fingerprint: EMPTY_FINGERPRINT }]) });
    expect(res.status).toBe(200);
    expect(records).toEqual([
      { level: "warn", message: "d1.schema.health", data: { state: "mismatch", recorded: EMPTY_FINGERPRINT, actual: USERS_FINGERPRINT } },
    ]);
  });

  it("logs unrecorded at info and unavailable at warn, which is closer to a misconfiguration", async () => {
    const { logger, records } = capturingLogger();
    const forge = app(logger);
    expect((await forge.request("/", {}, { DB: db([]) })).status).toBe(200);
    expect((await forge.request("/", {}, { DB: db(null) })).status).toBe(200);
    expect(records).toEqual([
      { level: "info", message: "d1.schema.health", data: { state: "unrecorded", recorded: null, actual: USERS_FINGERPRINT } },
      { level: "warn", message: "d1.schema.health", data: { state: "unavailable", recorded: null, actual: null } },
    ]);
  });

  it("reads once per env and records once", async () => {
    const { logger, records } = capturingLogger();
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const env = { DB: database };
    const forge = app(logger);
    await forge.request("/", {}, env);
    await forge.request("/", {}, env);
    expect(database.reads).toEqual([RECORDED_FINGERPRINT_SELECT, INVENTORY_SELECT]);
    expect(records).toHaveLength(1);
    await forge.request("/", {}, { DB: database });
    expect(records).toHaveLength(2);
  });

  it("serves the first request of an isolate without waiting on the reads", async () => {
    const { logger, records } = capturingLogger();
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const database = db([{ fingerprint: USERS_FINGERPRINT }]);
    const slow: D1DatabaseLike = {
      ...database,
      prepare: (query) => {
        const statement = database.prepare(query);
        return { ...statement, all: async <T>() => held.then(() => statement.all<T>()) };
      },
    };

    const { executionCtx, pending: deferred, drain } = collectExecutionContext();

    const res = await app(logger).fetch(new Request("http://localhost/"), { DB: slow }, executionCtx);
    expect(res.status).toBe(200);
    expect(records).toEqual([]);
    expect(deferred).toHaveLength(1);

    answer();
    await drain();
    expect(records.map((record) => record.message)).toEqual(["d1.schema.health"]);
  });

  it("warns and serves when the binding is absent", async () => {
    const { logger, records } = capturingLogger();
    const res = await app(logger).request("/", {}, {});
    expect(res.status).toBe(200);
    expect(records).toEqual([{ level: "warn", message: "d1.schema.health.skipped", data: { cause: "binding absent" } }]);
  });

  it("warns and serves when the read throws", async () => {
    const { logger, records } = capturingLogger();
    const error = new Error("D1_ERROR: database is locked");
    const res = await app(logger).request("/", {}, { DB: createFakeD1(() => [], { failOn: () => error }) });
    expect(res.status).toBe(200);
    expect(records).toEqual([
      { level: "warn", message: "d1.schema.health.failed", data: { thrown: { type: "Error", detail: error.message, stack: error.stack } } },
    ]);
  });

  it("holds waitUntil open until an asynchronous channel has written the record", async () => {
    const records: LogRecord[] = [];
    const logger = createLogger("storage/db", {
      channels: [{ write: (record: LogRecord) => new Promise<void>((resolve) => setTimeout(() => (records.push(record), resolve()), 5)) }],
    });
    const { executionCtx, drain } = collectExecutionContext();

    const res = await app(logger).fetch(new Request("http://localhost/"), { DB: db([{ fingerprint: USERS_FINGERPRINT }]) }, executionCtx);
    expect(res.status).toBe(200);
    expect(records).toEqual([]);

    await drain();
    expect(records.map((record) => record.message)).toEqual(["d1.schema.health"]);
  });
});
