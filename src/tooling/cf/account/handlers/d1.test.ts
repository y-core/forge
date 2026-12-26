import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// warden-allow code-rules-import-alias — the test's own `ok` builds a Cloudflare API response
import { ok as okResult } from "../../../../result/result";
import type { SyncResult, WranglerConfig } from "../../types";
import { syncBindings } from "../engine";
import { createD1Handler } from "./d1";
import { buildHandlers } from "./registry";
import type { HandlerContext, OrphanContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function createFakeAccount(databases: Record<string, unknown>[]) {
  const calls: Call[] = [];
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body));
    calls.push({ method, path: url.pathname.replace("/client/v4", ""), body });
    if (method === "POST" && (body as { name?: string }).name === undefined) {
      return new Response(JSON.stringify({ success: false, errors: [{ code: 7400, message: "name is required" }], messages: [], result: null }), {
        status: 400,
      });
    }
    if (method === "POST") {
      const created = { uuid: `new-${calls.length}`, name: (body as { name: string }).name };
      databases.push(created);
      return ok(created);
    }
    return ok(databases);
  };
  return { calls, fetch };
}

const posts = (calls: readonly Call[]) => calls.filter((call) => call.method === "POST");

function recordingGets(fetch: typeof globalThis.fetch): { gets: URL[]; fetch: typeof globalThis.fetch } {
  const gets: URL[] = [];
  return {
    gets,
    fetch: async (input, init) => {
      if ((init?.method ?? "GET") === "GET") gets.push(new URL(String(input)));
      return fetch(input, init);
    },
  };
}

const listPages = (gets: readonly URL[]) =>
  gets.filter((url) => url.pathname === "/client/v4/accounts/acc/d1/database").map((url) => url.searchParams.get("page"));

function makeFetch(dbs: unknown[], createResult?: unknown): typeof globalThis.fetch {
  let count = 0;
  return async (_url, init) => {
    if ((init?.method ?? "GET") === "POST") {
      count++;
      return new Response(
        JSON.stringify({ success: true, errors: [], messages: [], result: createResult ?? { uuid: `db-${count}`, name: "created" } }),
      );
    }
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: dbs }));
  };
}

describe("createD1Handler().extract()", () => {
  it("returns empty when no d1_databases", () => {
    expect(createD1Handler().extract({ name: "t" } as WranglerConfig)).toEqual([]);
  });

  it("returns d1_databases array", () => {
    const config: WranglerConfig = { name: "t", d1_databases: [{ binding: "DB", database_id: "x" }] };
    expect(createD1Handler().extract(config)).toHaveLength(1);
  });
});

describe("createD1Handler().reconcile()", () => {
  it("reports in-sync when the remote database is found by name", async () => {
    const fetchFn = makeFetch([{ uuid: "db-uuid", name: "MY_DB" }]);
    const res = await createD1Handler().reconcile([{ binding: "MY_DB" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("db-uuid");
    expect(res.results[0]?.remoteName).toBe("MY_DB");
  });

  it("creates db when not found", async () => {
    const fetchFn = makeFetch([], { uuid: "new-uuid", name: "MY_DB" });
    const res = await createD1Handler().reconcile([{ binding: "MY_DB" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("created");
    expect(res.entries[0]?.database_id).toBe("new-uuid");
  });

  it.each(["eu", "atlantis", undefined])("creates a database in the jurisdiction its entry declares, here %p", async (jurisdiction) => {
    const account = createFakeAccount([]);
    const stated = jurisdiction === undefined ? {} : { jurisdiction };
    const res = await createD1Handler().reconcile([{ binding: "DB", database_name: "APP_DB", ...stated }], makeCtx({ fetch: account.fetch }));
    expect(posts(account.calls).map((call) => call.body)).toEqual([{ name: "APP_DB", ...stated }]);
    expect(res.entries).toEqual([{ binding: "DB", database_name: "APP_DB", database_id: "new-2", ...stated }]);
  });

  it("skips in dry-run", async () => {
    const res = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch: makeFetch([]), dryRun: true }));
    expect(res.results[0]?.action).toBe("would-create");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
    expect(res.results[0]?.remoteName).toBe("DB");
  });
});

describe("createD1Handler().reconcile() — the uuid is the identity", () => {
  it("matches by uuid whatever the database is named", async () => {
    const fetchFn = makeFetch([{ uuid: "db-legacy", name: "hand-made-db" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB", database_id: "db-legacy" }], makeCtx({ fetch: fetchFn, prefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteName).toBe("hand-made-db");
  });

  it("leaves the config alone when the uuid resolves, never renaming it to the computed name", async () => {
    const fetchFn = makeFetch([{ uuid: "db-1", name: "actual-name" }]);
    const entry = { binding: "DB", database_id: "db-1", database_name: "actual-name" };
    const res = await createD1Handler().reconcile([entry], makeCtx({ fetch: fetchFn, prefix: "PROJ" }));
    expect(res.entries[0]).toEqual(entry);
  });

  it("asks for --adopt on an explicit database_name the project name does not derive, and binds it under --adopt", async () => {
    const plain = createFakeAccount([{ uuid: "db-2", name: "existing-db" }]);
    const entry = { binding: "DB", database_name: "existing-db" };
    const res = await createD1Handler().reconcile([entry], makeCtx({ fetch: plain.fetch, prefix: "PROJ", projectPrefix: "PROJ" }));
    expect([res.results[0]?.action, res.entries[0]?.database_id, posts(plain.calls)]).toEqual(["would-adopt", undefined, []]);

    const adopting = createFakeAccount([{ uuid: "db-2", name: "existing-db" }]);
    const ctx = makeCtx({ fetch: adopting.fetch, prefix: "PROJ", projectPrefix: "PROJ", adopt: true, dryRun: false });
    const adopted = await createD1Handler().reconcile([entry], ctx);
    expect([adopted.results[0]?.action, adopted.entries[0]?.database_id, adopted.entries[0]?.database_name]).toEqual([
      "adopted",
      "db-2",
      "existing-db",
    ]);
  });

  it("binds the derived name with no flag, writing its id back and sending no POST", async () => {
    const { calls, fetch } = createFakeAccount([{ uuid: "db-1", name: "PROJ_DB" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch, prefix: "PROJ", projectPrefix: "PROJ" }));
    expect([res.results[0]?.action, res.entries[0]?.database_id, posts(calls)]).toEqual(["in-sync", "db-1", []]);
  });

  it("binds an explicit database_name equal to the derived form with no flag", async () => {
    const { fetch } = createFakeAccount([{ uuid: "db-1", name: "PROJ_DB" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB", database_name: "PROJ_DB" }], makeCtx({ fetch, projectPrefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
  });

  it("falls back to the name when the uuid is stale, and says so", async () => {
    const fetchFn = makeFetch([{ uuid: "db-current", name: "DB" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB", database_id: "db-gone" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.remoteId).toBe("db-current");
    expect(res.results[0]?.detail).toBe("local id db-gone not found on this account");
  });
});

describe("createD1Handler().reconcile() — a list that failed", () => {
  const failing =
    (code: number, status: number): typeof globalThis.fetch =>
    async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code, message: "nope" }], messages: [], result: null }), { status });

  it("names the D1 permission, not Workers Scripts, on a refused list", async () => {
    const res = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch: failing(10000, 403) }));
    expect(res.results[0]?.detail).toBe(
      'D1 Databases · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "D1" (Read to report, Edit to create or prune) · code 10000',
    );
  });

  it("names the surface it was compared against on a rejected list", async () => {
    const res = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch: failing(1, 409) }));
    expect(res.results[0]?.action).toBe("error");
    expect(res.results[0]?.detail).toBe("D1 Databases · nope");
  });

  it("reports a list that 404s as unavailable rather than as an error", async () => {
    const res = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch: failing(7003, 404) }));
    expect(res.results[0]?.action).toBe("unavailable");
  });
});

describe("cf sync over a D1 binding with no database_id, through the full handler set", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-cf-d1-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const handlers = () => buildHandlers({ configPath: join(dir, "wrangler.jsonc") });
  const config = (): WranglerConfig => ({ name: "myapp", d1_databases: [{ binding: "DB" }] });
  const d1Rows = (results: readonly SyncResult[]) =>
    results.filter((row) => row.resourceType === "d1_databases").map((row) => [row.binding, row.remoteName, row.action, row.detail]);

  it("adopts the account's MYAPP_DB on --commit, writing its id back and sending no POST", async () => {
    const { calls, fetch } = createFakeAccount([{ uuid: "db-1", name: "MYAPP_DB" }]);
    const output = await syncBindings(config(), { auth: AUTH, dryRun: false }, handlers(), fetch);
    expect([d1Rows(output.results), output.updatedConfig.d1_databases, posts(calls)]).toEqual([
      [["DB", "MYAPP_DB", "in-sync", undefined]],
      [{ binding: "DB", database_id: "db-1", database_name: "MYAPP_DB" }],
      [],
    ]);
  });

  it("creates MYAPP_DB on an empty account with a body carrying the name alone", async () => {
    const { calls, fetch } = createFakeAccount([]);
    await syncBindings(config(), { auth: AUTH, dryRun: false }, handlers(), fetch);
    expect(posts(calls).map(({ path, body }) => ({ path, body }))).toEqual([{ path: "/accounts/acc/d1/database", body: { name: "MYAPP_DB" } }]);
  });

  it("reports would-create with no detail on a dry run over an empty account", async () => {
    const { calls, fetch } = createFakeAccount([]);
    const output = await syncBindings(config(), { auth: AUTH, dryRun: true }, handlers(), fetch);
    expect([d1Rows(output.results), posts(calls)]).toEqual([[["DB", "MYAPP_DB", "would-create", undefined]], []]);
  });
});

describe("createD1Handler() and D1 write access", () => {
  const UNVERIFIED = "D1 write access is unverified — a token without Account → D1 → Edit fails the first forge db migrate --target remote";
  const refusing: typeof globalThis.fetch = async (_input, init) =>
    (init?.method ?? "GET") === "POST"
      ? new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }), {
          status: 403,
        })
      : new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ uuid: "db-1", name: "app-db" }] }));

  it("sends no POST but a declared database's create, and that one carries the database's name", async () => {
    const existing = createFakeAccount([{ uuid: "db-1", name: "app-db" }]);
    await createD1Handler().reconcile([{ binding: "DB", database_id: "db-1" }], makeCtx({ fetch: existing.fetch }));
    const declared = createFakeAccount([]);
    await createD1Handler().reconcile([{ binding: "NEW" }], makeCtx({ fetch: declared.fetch }));
    expect([posts(existing.calls), posts(declared.calls)]).toEqual([
      [],
      [{ method: "POST", path: "/accounts/acc/d1/database", body: { name: "NEW" } }],
    ]);
  });

  it("notes write access as unverified on --commit when no create was sent", async () => {
    const { fetch } = createFakeAccount([{ uuid: "db-1", name: "app-db" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB", database_id: "db-1" }], makeCtx({ fetch }));
    expect(res.notes).toEqual([UNVERIFIED]);
  });

  it("notes nothing once a create was sent, whether the account accepted it or refused it", async () => {
    const accepted = await createD1Handler().reconcile([{ binding: "DB" }], makeCtx({ fetch: createFakeAccount([]).fetch }));
    const refused = await createD1Handler().reconcile([{ binding: "NEW" }], makeCtx({ fetch: refusing }));
    expect([accepted.notes, refused.notes, refused.results.map((row) => row.action)]).toEqual([undefined, undefined, ["error"]]);
  });

  it("sends nothing but the list on --commit when the account refused it, and still notes write access as unverified", async () => {
    const sent: Call[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      sent.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname.replace("/client/v4", ""), body: init?.body });
      return new Response(
        JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }),
        { status: 403 },
      );
    };
    const res = await createD1Handler().reconcile([{ binding: "DB", database_id: "db-1" }], makeCtx({ fetch }));
    expect([sent, res.notes]).toEqual([[{ method: "GET", path: "/accounts/acc/d1/database", body: undefined }], [UNVERIFIED]]);
  });

  it("notes nothing on a dry run, and sends no POST", async () => {
    const { calls, fetch } = createFakeAccount([{ uuid: "db-1", name: "app-db" }]);
    const res = await createD1Handler().reconcile([{ binding: "DB", database_id: "db-1" }], makeCtx({ fetch, dryRun: true }));
    expect([posts(calls), res.notes]).toEqual([[], undefined]);
  });

  it("notes nothing for a config with no D1 database", async () => {
    const res = await createD1Handler().reconcile([], makeCtx({ fetch: createFakeAccount([]).fetch }));
    expect(res.notes).toBeUndefined();
  });
});

describe("createD1Handler() reading the account", () => {
  const TWO = [
    { binding: "DB", database_id: "db-1", database_name: "app-db" },
    { binding: "LOGS", database_id: "db-2", database_name: "logs-db" },
  ];
  const twoAccount = () =>
    createFakeAccount([
      { uuid: "db-1", name: "app-db" },
      { uuid: "db-2", name: "logs-db" },
    ]);

  it("lists the D1 databases once across reconcile and the env pass, with two bindings and an env block", async () => {
    const { gets, fetch } = recordingGets(twoAccount().fetch);
    const handler = createD1Handler();
    const run = makeCtx({ fetch, dryRun: true });
    await handler.reconcile(TWO, run);
    await handler.reconcileConfig?.({ name: "app", d1_databases: TWO, env: { staging: { d1_databases: TWO } } }, run);
    expect(listPages(gets)).toEqual(["1"]);
  });

  it("lists afresh for another run of the same handler", async () => {
    const { gets, fetch } = recordingGets(twoAccount().fetch);
    const handler = createD1Handler();
    await handler.reconcile(TWO, makeCtx({ fetch, dryRun: true }));
    await handler.reconcile(TWO, makeCtx({ fetch, dryRun: true }));
    expect(listPages(gets)).toEqual(["1", "1"]);
  });

  it("shows the env pass a database created under --commit, without listing again", async () => {
    const { gets, fetch } = recordingGets(createFakeAccount([]).fetch);
    const handler = createD1Handler();
    const run = makeCtx({ fetch });
    const res = await handler.reconcile([{ binding: "DB", database_name: "app-db" }], run);
    const staging = [{ binding: "DB", database_name: "app-db" }];
    const pass = await handler.reconcileConfig?.({ name: "app", d1_databases: res.entries, env: { staging: { d1_databases: staging } } }, run);
    expect(pass?.results.map((row) => [row.binding, row.action, row.remoteId])).toEqual([
      ["env.staging.DB", "updated", res.entries[0]?.database_id],
    ]);
    expect([res.results.map((row) => row.action), listPages(gets)]).toEqual([["created"], ["1"]]);
  });
});

describe("createD1Handler().reconcileConfig() — orphans", () => {
  const shop = {
    prefix: "SHOP",
    projectPrefix: "SHOP",
    scriptName: "shop",
    workerScripts: () => Promise.resolve(okResult([{ id: "shop", tag: "t" }])),
  };
  const orphanInputs = (prune: string[] = [], pruneData = false): OrphanContext => ({ prune, pruneData, sandboxed: false });
  const orphanRows = (results: readonly SyncResult[]) => results.filter((row) => row.local === false).map((row) => [row.binding, row.action]);

  it("treats database_id, preview_database_id, an explicit database_name and the derived name as declared", async () => {
    const { fetch } = createFakeAccount([
      { uuid: "db-a", name: "SHOP_A1" },
      { uuid: "db-bp", name: "SHOP_B_PREVIEW" },
      { uuid: "db-c", name: "SHOP_EXPLICIT" },
      { uuid: "db-d", name: "SHOP_DB" },
      { uuid: "db-old", name: "SHOP_OLD" },
    ]);
    const config: WranglerConfig = {
      name: "shop",
      d1_databases: [
        { binding: "A", database_id: "db-a" },
        { binding: "B", database_id: "db-b", preview_database_id: "db-bp" },
        { binding: "C", database_name: "SHOP_EXPLICIT" },
        { binding: "DB" },
      ],
    };
    const pass = await createD1Handler().reconcileConfig?.(config, makeCtx({ ...shop, fetch, dryRun: true, orphans: orphanInputs() }));
    expect(orphanRows(pass?.results ?? [])).toEqual([["SHOP_OLD", "remote-only"]]);
  });

  it("treats a preview database as declared without a preview_database_id", async () => {
    const { fetch } = createFakeAccount([{ uuid: "db-p", name: "SHOP_DB-preview" }]);
    const config: WranglerConfig = { name: "shop", d1_databases: [{ binding: "DB", database_id: "db-1" }] };
    const pass = await createD1Handler().reconcileConfig?.(config, makeCtx({ ...shop, fetch, dryRun: true, orphans: orphanInputs() }));
    expect(orphanRows(pass?.results ?? [])).toEqual([]);
  });

  it("deletes a pruned orphan by its uuid under --prune-data", async () => {
    const { calls, fetch } = createFakeAccount([{ uuid: "db-old", name: "SHOP_OLD" }]);
    const pass = await createD1Handler().reconcileConfig?.(
      { name: "shop" },
      makeCtx({ ...shop, fetch, orphans: orphanInputs(["SHOP_OLD"], true) }),
    );
    expect(orphanRows(pass?.results ?? [])).toEqual([["SHOP_OLD", "deleted"]]);
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/accounts/acc/d1/database/db-old"]);
  });

  it("refuses a pruned orphan without --prune-data, sending no DELETE", async () => {
    const { calls, fetch } = createFakeAccount([{ uuid: "db-old", name: "SHOP_OLD" }]);
    const pass = await createD1Handler().reconcileConfig?.({ name: "shop" }, makeCtx({ ...shop, fetch, orphans: orphanInputs(["SHOP_OLD"]) }));
    expect(orphanRows(pass?.results ?? [])).toEqual([["SHOP_OLD", "refused"]]);
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
  });
});
