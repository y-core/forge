import { describe, expect, it, spyOn } from "bun:test";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import type { AppContext } from "../../context/types";
import { createLogger } from "../../logging/logger";
import { createTestContext } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { captureLogs } from "../../testing/logs";
import { mapHandler } from "../../testing/route";
import { resolveD1Client, validateD1Binding } from "./bindings";
import { createD1Client } from "./client";
import { createSchemaHealthMonitor } from "./health";
import { createRowLoader } from "./loader";
import type * as DbModule from "./mod";
import { defineD1Binding } from "./mount";
import { createD1Sessions } from "./session";
import { sql } from "./sql";
import type { D1BindingMount, D1DatabaseLike } from "./types";

type Db = typeof DbModule;
type Env = { DB: D1DatabaseLike };

const REQUEST_FREE = /`node`.*request-free.*docs\/TEST_RUNNERS\.md §7f/;

const SOURCE = {
  createD1Client,
  createRowLoader,
  createD1Sessions,
  defineD1Binding,
  resolveD1Client,
  createSchemaHealthMonitor,
  sql,
  validateD1Binding,
} as Db;

async function bundled(): Promise<Db> {
  return (await import(new URL("./mod.node.mjs", import.meta.url).href)) as Db;
}

const next = async () => new Response("next");
const binding = (c: AppContext<Env>) => c.env.DB;

async function settle(run: (c: AppContext<Env>) => Promise<unknown>): Promise<string | { name: string; message: string }> {
  const context = createTestContext<Env>(new Request("http://localhost/"), { env: { DB: createFakeD1(() => [{ id: 1 }]) } });
  try {
    await run(context);
    return "served";
  } catch (error) {
    return { name: (error as Error).name, message: (error as Error).message };
  }
}

const entryPoints: { name: string; run: (db: Db) => (c: AppContext<Env>) => Promise<unknown> }[] = [
  { name: "validateD1Binding's middleware", run: (db) => (c) => Promise.resolve(db.validateD1Binding("DB")(c as never, next)) },
  { name: "createD1Sessions' middleware", run: (db) => (c) => Promise.resolve(db.createD1Sessions<Env>({ binding })(c as never, next)) },
  {
    name: "createSchemaHealthMonitor's middleware",
    run: (db) => (c) => Promise.resolve(db.createSchemaHealthMonitor<Env>({ binding })(c as never, next)),
  },
  {
    name: "resolveD1Client with no client logger, at the request logger lookup",
    run: (db) => async (c) => db.resolveD1Client(c, { binding })?.query(db.sql`SELECT 1`),
  },
  {
    name: "resolveD1Client with its own client logger, at the session and tally lookups",
    run: (db) => async (c) =>
      db.resolveD1Client(c, { binding, client: { logger: createLogger("own", { channels: [] }) } })?.query(db.sql`SELECT 1`),
  },
  {
    name: "defineD1Binding's client",
    run: (db) => async (c) =>
      db
        .defineD1Binding<Env>({ name: "DB" })
        .client(c)
        .query(db.sql`SELECT 1`),
  },
  {
    name: "defineD1Binding's monitor",
    run: (db) => (c) => Promise.all(db.defineD1Binding<Env>({ name: "DB" }).globals.map(async (middleware) => middleware(c as never, next))),
  },
];

describe("the node bundle of storage/db, handed a request the source set up", () => {
  for (const { name, run } of entryPoints) {
    it(`refuses ${name} with RequestFreeBundleError naming the node condition as request-free, where the source serves it`, async () => {
      expect([await settle(run(SOURCE)), await settle(run(await bundled()))]).toEqual([
        "served",
        { name: "RequestFreeBundleError", message: expect.stringMatching(REQUEST_FREE) },
      ]);
    });
  }
});

describe("the node bundle of storage/db, with no request", () => {
  it("loads without throwing, though each request key is created as the module loads", async () => {
    await expect(bundled()).resolves.toHaveProperty("createD1Client");
  });

  it("answers a query built by its own sql as the source's client does", async () => {
    const rows = () => createFakeD1((text) => (text.startsWith("SELECT id FROM users WHERE id = ?") ? [{ id: 7 }] : []));
    const answered = async (db: Db) => {
      const outcome = await db.createD1Client(rows()).queryOne(db.sql`SELECT id FROM users WHERE id = ${7}`);
      return outcome.ok ? outcome.data : outcome.error;
    };
    expect([await answered(SOURCE), await answered(await bundled())]).toEqual([{ id: 7 }, { id: 7 }]);
  });

  it("batches a createRowLoader's loads into one statement and answers each key as the source's loader does", async () => {
    async function loaded(db: Db) {
      const statements: string[] = [];
      const fake = createFakeD1((text) => {
        statements.push(text);
        return [
          { id: 2, name: "b" },
          { id: 1, name: "a" },
        ];
      });
      const loader = db.createRowLoader<number, { id: number; name: string }>(db.createD1Client(fake), {
        select: (keys) => db.sql`SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(${keys}))`,
        keyOf: (row) => row.id,
      });
      const outcomes = await Promise.all([1, 2, 3].map((key) => loader.load(key)));
      return { statements: statements.length, rows: outcomes.map((outcome) => (outcome.ok ? outcome.data : outcome.error)) };
    }
    const expected = { statements: 1, rows: [{ id: 1, name: "a" }, { id: 2, name: "b" }, null] };
    expect([await loaded(SOURCE), await loaded(await bundled())]).toEqual([expected, expected]);
  });
});

describe("the node bundle of storage/db, mounted in a request chain", () => {
  async function servedThroughChain(mount: D1BindingMount<Record<string, unknown>>, query: boolean) {
    const capture = captureLogs();
    const app = new Forge();
    applyMiddlewareChain(app, { csrf: false, securityHeaders: {}, logging: { channels: () => [capture.channel] }, globals: mount.globals });
    mapHandler(app, "GET", "/", async (context) => {
      if (query) await mount.client(context as never).query(sql`SELECT 1`);
      return new Response("ok");
    });
    const written = (["log", "info", "warn", "error", "debug"] as const).map((method) => spyOn(console, method).mockImplementation(() => {}));
    try {
      const { status } = await app.request("/", {}, { DB: createFakeD1(() => [{ id: 1 }]) });
      return {
        status,
        consoleLines: written.flatMap((spy) => spy.mock.calls),
        fromDb: capture.records.filter((record) => record.data?.source === "storage/db"),
        unhandled: capture.records
          .filter((record) => record.message === "Unhandled error")
          .map((record) => (record.data?.thrown as { type?: string } | undefined)?.type),
      };
    } finally {
      for (const spy of written) spy.mockRestore();
    }
  }

  it("answers 500 when its client is handed a request, logging the refusal and nothing from storage/db", async () => {
    const mount = (await bundled()).defineD1Binding({ name: "DB" });
    expect(await servedThroughChain({ ...mount, globals: [] }, true)).toEqual({
      status: 500,
      consoleLines: [],
      fromDb: [],
      unhandled: ["RequestFreeBundleError"],
    });
  });

  it("answers 500 when its monitor is handed a request, logging the refusal and nothing from storage/db", async () => {
    const mount = (await bundled()).defineD1Binding({ name: "DB" });
    expect(await servedThroughChain(mount, false)).toEqual({ status: 500, consoleLines: [], fromDb: [], unhandled: ["RequestFreeBundleError"] });
  });
});
