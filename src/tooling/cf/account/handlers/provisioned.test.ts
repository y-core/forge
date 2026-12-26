import { describe, expect, it } from "bun:test";

import { err, ok } from "../../../../result/result";
import type { Result } from "../../../../result/types";
import type { CfApiError } from "../../api/types";
import { CfApiClientError } from "../../api/types";
import type { WranglerConfig } from "../../types";
import { createProvisionedHandler } from "./provisioned";
import type { OrphanContext, ProvisionSpec, RemoteResource } from "./types";
import type { HandlerContext } from "./types";

interface Local {
  binding: string;
  id?: string | undefined;
  name?: string | undefined;
}

const cf = (...codes: number[]): CfApiError[] => codes.map((code) => ({ code, message: `upstream ${code}` }));

const ctx = (overrides: Partial<HandlerContext> = {}): HandlerContext => ({
  auth: { apiToken: "tok", accountId: "acc-1" },
  scriptName: "my-worker",
  prefix: "",
  dryRun: false,
  fetch: () => Promise.reject(new Error("the spec owns every request; the ladder must make none of its own")),
  ...overrides,
});

interface SpecOptions {
  list?: Result<RemoteResource[], CfApiClientError>;
  create?: Result<RemoteResource, CfApiClientError>;
  withLocalId?: boolean;
  withLocalName?: boolean;
  hasWritableId?: boolean;
  remoteIdForm?: RegExp;
  destroysData?: boolean;
  remove?: Result<unknown, CfApiClientError>;
  guard?: Result<string | undefined, CfApiClientError>;
}

interface Harness {
  handler: ReturnType<typeof createProvisionedHandler<Local>>;
  created: string[];
  listedAccounts: string[];
  removed: RemoteResource[];
  guarded: string[];
}

function harness(options: SpecOptions = {}): Harness {
  const created: string[] = [];
  const listedAccounts: string[] = [];
  const removed: RemoteResource[] = [];
  const guarded: string[] = [];
  const guard = options.guard;
  const spec: ProvisionSpec<Local> = {
    type: "kv_namespaces",
    displayName: "KV namespaces",
    permission: { name: "Workers KV Storage", grants: "Read to report, Edit to create or prune" },
    extract: (config: WranglerConfig) => (config.kv_namespaces ?? []) as Local[],
    list: (_client, accountId) => {
      listedAccounts.push(accountId);
      return Promise.resolve(options.list ?? ok([]));
    },
    create: (_client, _accountId, name) => {
      created.push(name);
      return Promise.resolve(options.create ?? ok({ id: `new-${name}`, name }));
    },
    naming: (prefix, binding) => (prefix ? `${prefix}_${binding}` : binding),
    writeback: (entry, remote, name) => ({ ...entry, id: remote.id, name }),
    hasWritableId: options.hasWritableId ?? true,
    destroysData: options.destroysData ?? false,
    ...(options.remoteIdForm === undefined ? {} : { remoteIdForm: options.remoteIdForm }),
    nameHead: (prefix) => `${prefix}_`,
    declared: (block) =>
      ((block.kv_namespaces ?? []) as Local[]).flatMap((e) => [e.id, e.name ?? e.binding]).filter((value): value is string => value !== undefined),
    remove: (_client, _accountId, remote) => {
      removed.push(remote);
      return Promise.resolve(options.remove ?? ok(null));
    },
    ...(guard === undefined
      ? {}
      : {
          guardDelete: (_client: unknown, _accountId: string, remote: RemoteResource) => {
            guarded.push(remote.name);
            return Promise.resolve(guard);
          },
        }),
    ...(options.withLocalId === false ? {} : { localId: (entry: Local) => entry.id }),
    ...(options.withLocalName ? { localName: (entry: Local) => entry.name } : {}),
  };
  return { handler: createProvisionedHandler(spec), created, listedAccounts, removed, guarded };
}

describe("createProvisionedHandler — the spec's own fields", () => {
  it("publishes the spec's type and display name", () => {
    const { handler } = harness();
    expect([handler.type, handler.displayName]).toEqual(["kv_namespaces", "KV namespaces"]);
  });

  it("extracts through the spec", () => {
    const { handler } = harness();
    expect(handler.extract({ name: "app", kv_namespaces: [{ binding: "CACHE" }] } as WranglerConfig)).toEqual([{ binding: "CACHE" }]);
  });

  it("extracts nothing from a config declaring none", () => {
    const { handler } = harness();
    expect(handler.extract({ name: "app" } as WranglerConfig)).toEqual([]);
  });
});

describe("createProvisionedHandler — no entries", () => {
  it("returns nothing and never lists, so an absent binding costs no request", async () => {
    const { handler, listedAccounts } = harness();
    const res = await handler.reconcile([], ctx());
    expect([res.entries, res.results, listedAccounts]).toEqual([[], [], []]);
  });
});

describe("createProvisionedHandler — the list fails", () => {
  it("returns every entry untouched and one failure row per binding", async () => {
    const error = new CfApiClientError("api", "Authentication error", { statusCode: 403, cfErrors: cf(10000) });
    const { handler, created } = harness({ list: err(error) });
    const entries: Local[] = [{ binding: "CACHE", id: "ns-1" }, { binding: "SESSIONS" }];

    const res = await handler.reconcile(entries, ctx());

    expect(res.entries).toEqual([{ binding: "CACHE", id: "ns-1" }, { binding: "SESSIONS" }]);
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([
      ["CACHE", "error"],
      ["SESSIONS", "error"],
    ]);
    expect(created).toEqual([]);
  });

  it("reports a missing account surface as unavailable", async () => {
    const error = new CfApiClientError("api", "Could not route", { statusCode: 404, cfErrors: cf(7003) });
    const { handler } = harness({ list: err(error) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx());
    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        remoteName: undefined,
        action: "unavailable",
        detail: "KV namespaces · not found on this account",
      },
    ]);
  });

  it("lists against the account id from the context auth", async () => {
    const { handler, listedAccounts } = harness();
    await handler.reconcile([{ binding: "CACHE" }], ctx({ auth: { apiToken: "tok", accountId: "acc-other" } }));
    expect(listedAccounts).toEqual(["acc-other"]);
  });
});

describe("createProvisionedHandler — matched by id", () => {
  it("reports in-sync under the remote's own name and writes nothing back", async () => {
    const { handler, created } = harness({ list: ok([{ id: "ns-legacy", name: "hand-made" }]) });
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-legacy" }], ctx({ prefix: "PROJ" }));

    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        local: true,
        remoteName: "hand-made",
        action: "in-sync",
        remote: true,
        remoteId: "ns-legacy",
      },
    ]);
    expect(res.entries).toEqual([{ binding: "CACHE", id: "ns-legacy" }]);
    expect(created).toEqual([]);
  });

  it("prefers the id over a remote whose name is what this run would have computed", async () => {
    const { handler } = harness({
      list: ok([
        { id: "ns-bound", name: "unrelated" },
        { id: "ns-namesake", name: "CACHE" },
      ]),
    });
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-bound" }], ctx());
    expect([res.results[0]?.remoteId, res.results[0]?.remoteName]).toEqual(["ns-bound", "unrelated"]);
  });

  it("skips the id step for a spec that declares no localId", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-legacy", name: "hand-made" }]), withLocalId: false });
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-legacy" }], ctx());
    expect([res.results[0]?.action, res.results[0]?.remoteName]).toEqual(["created", "CACHE"]);
  });
});

describe("createProvisionedHandler — matched by name", () => {
  it("reports in-sync and writes the remote id back into the entry", async () => {
    const { handler, created } = harness({ list: ok([{ id: "ns-1", name: "PROJ_CACHE" }]) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "PROJ" }));

    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        local: true,
        remoteName: "PROJ_CACHE",
        action: "in-sync",
        remote: true,
        remoteId: "ns-1",
        detail: undefined,
      },
    ]);
    expect(res.entries).toEqual([{ binding: "CACHE", id: "ns-1", name: "PROJ_CACHE" }]);
    expect(created).toEqual([]);
  });

  it("falls back to the remote name as the id when the resource has none", async () => {
    const { handler } = harness({ list: ok([{ name: "assets" }]), withLocalId: false, withLocalName: true, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "BUCKET", name: "assets" }], ctx({ prefix: "PROJ" }));
    expect([res.results[0]?.action, res.results[0]?.remoteId]).toEqual(["in-sync", "assets"]);
  });

  it("names the stale id on the row it matched by name instead", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-current", name: "CACHE" }]) });
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-deleted" }], ctx());
    expect(res.results[0]?.detail).toBe("local id ns-deleted not found on this account");
    expect(res.entries).toEqual([{ binding: "CACHE", id: "ns-current", name: "CACHE" }]);
  });

  it("lets an explicit config name win over the computed one", async () => {
    const { handler, created } = harness({ list: ok([{ id: "ns-1", name: "chosen-by-hand" }]), withLocalName: true, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "CACHE", name: "chosen-by-hand" }], ctx({ prefix: "PROJ" }));
    expect([res.results[0]?.action, res.results[0]?.remoteName]).toEqual(["in-sync", "chosen-by-hand"]);
    expect(created).toEqual([]);
  });

  it("computes the name when the config leaves it unset on a spec that reads one", async () => {
    const { handler, created } = harness({ list: ok([]), withLocalName: true });
    await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "PROJ" }));
    expect(created).toEqual(["PROJ_CACHE"]);
  });
});

describe("createProvisionedHandler — dry run", () => {
  it("reports would-create and creates nothing", async () => {
    const { handler, created } = harness({ list: ok([]) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ dryRun: true, prefix: "PROJ" }));

    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        local: true,
        remoteName: "PROJ_CACHE",
        action: "would-create",
        remote: false,
        detail: undefined,
      },
    ]);
    expect(res.entries).toEqual([{ binding: "CACHE" }]);
    expect(created).toEqual([]);
  });

  it.each([
    ["no id", { binding: "CACHE" }, "the config names no id; --commit writes it back"],
    ["a stale id", { binding: "CACHE", id: "ns-deleted" }, "local id ns-deleted not found on this account; --commit writes it back"],
  ])("reads drift on a match by name whose id --commit would write back, from %s", async (_what, entry, detail) => {
    const { handler } = harness({ list: ok([{ id: "ns-1", name: "PROJ_CACHE" }]) });
    const res = await handler.reconcile([entry], ctx({ dryRun: true, prefix: "PROJ" }));
    expect(res.results[0]).toMatchObject({ action: "drift", remoteName: "PROJ_CACHE", remoteId: "ns-1", local: false, remote: true, detail });
    expect(res.entries).toEqual([entry]);
  });

  it("reads drift on a named resource whose name --commit would write into the config", async () => {
    const { handler } = harness({ list: ok([{ name: "PROJ_CACHE" }]), withLocalId: false, withLocalName: true, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ dryRun: true, prefix: "PROJ" }));
    expect(res.results[0]).toMatchObject({ action: "drift", detail: "the config does not name PROJ_CACHE; --commit writes it back" });
  });

  it("stays in sync on a match by name that --commit would write nothing for", async () => {
    const { handler } = harness({ list: ok([{ name: "assets" }]), withLocalId: false, withLocalName: true, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "CACHE", name: "assets" }], ctx({ dryRun: true }));
    expect(res.results[0]?.action).toBe("in-sync");
  });

  it("still names a placeholder id on the row it would create", async () => {
    const { handler } = harness({ list: ok([]), remoteIdForm: /^ns-/ });
    const res = await handler.reconcile([{ binding: "CACHE", id: "cache-local" }], ctx({ dryRun: true }));
    expect([res.results[0]?.action, res.results[0]?.detail]).toEqual(["would-create", "local id cache-local not found on this account"]);
  });
});

describe("createProvisionedHandler — an id the account does not hold, and no resource of the name", () => {
  it.each([
    ["a dry run", true],
    ["--commit", false],
  ])("is refused under %s, creating nothing and leaving the config alone", async (_what, dryRun) => {
    const { handler, created } = harness({ list: ok([{ id: "ns-other", name: "PROJ_OTHER" }]) });
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-deleted" }, { binding: "NEW" }], ctx({ dryRun, prefix: "PROJ" }));
    expect(res.results.map((row) => row.action)).toEqual(["refused", dryRun ? "would-create" : "created"]);
    expect(res.results[0]?.detail).toBe(
      "local id ns-deleted not found on this account, and nothing there is named PROJ_CACHE; check the account the token reaches, or remove the id from the config to create a new, empty one",
    );
    expect([created, res.entries[0]]).toEqual([dryRun ? [] : ["PROJ_NEW"], { binding: "CACHE", id: "ns-deleted" }]);
  });

  it("creates in place of an id that is not in the form Cloudflare gives", async () => {
    const { handler, created } = harness({ list: ok([]), remoteIdForm: /^ns-/ });
    const res = await handler.reconcile([{ binding: "CACHE", id: "cache-local" }], ctx());
    expect([created, res.entries[0]?.id]).toEqual([["CACHE"], "new-CACHE"]);
  });
});

describe("createProvisionedHandler — creation", () => {
  it("creates under the computed name and writes the result back", async () => {
    const { handler, created } = harness({ list: ok([]) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "PROJ" }));

    expect(created).toEqual(["PROJ_CACHE"]);
    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        local: true,
        remoteName: "PROJ_CACHE",
        action: "created",
        remote: true,
        remoteId: "new-PROJ_CACHE",
        detail: undefined,
      },
    ]);
    expect(res.entries).toEqual([{ binding: "CACHE", id: "new-PROJ_CACHE", name: "PROJ_CACHE" }]);
  });

  it("falls back to the requested name as the id when the created resource has none", async () => {
    const { handler } = harness({ list: ok([]), create: ok({ name: "assets" }) });
    const res = await handler.reconcile([{ binding: "BUCKET" }], ctx());
    expect(res.results[0]?.remoteId).toBe("BUCKET");
  });

  it("reports the failure against the name it tried and leaves the entry alone", async () => {
    const error = new CfApiClientError("api", "already exists", { statusCode: 409 });
    const { handler } = harness({ list: ok([]), create: err(error) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx());

    expect(res.results).toEqual([
      { resourceType: "kv_namespaces", binding: "CACHE", remoteName: "CACHE", action: "error", detail: "KV namespaces · already exists" },
    ]);
    expect(res.entries).toEqual([{ binding: "CACHE" }]);
  });

  it("carries on to the next binding after one creation fails", async () => {
    const error = new CfApiClientError("api", "already exists", { statusCode: 409 });
    const { handler, created } = harness({ list: ok([{ id: "ns-2", name: "SESSIONS" }]), create: err(error) });
    const res = await handler.reconcile([{ binding: "CACHE" }, { binding: "SESSIONS" }], ctx());

    expect(created).toEqual(["CACHE"]);
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([
      ["CACHE", "error"],
      ["SESSIONS", "in-sync"],
    ]);
  });
});

describe("createProvisionedHandler — several entries at once", () => {
  it("walks the ladder per entry and preserves the input order", async () => {
    const { handler, created } = harness({
      list: ok([
        { id: "ns-a", name: "A" },
        { id: "ns-legacy", name: "renamed" },
      ]),
    });
    const entries: Local[] = [{ binding: "A" }, { binding: "B", id: "ns-legacy" }, { binding: "C" }];

    const res = await handler.reconcile(entries, ctx());

    expect(res.results.map((r) => [r.binding, r.action])).toEqual([
      ["A", "in-sync"],
      ["B", "in-sync"],
      ["C", "created"],
    ]);
    expect(created).toEqual(["C"]);
  });
});

describe("createProvisionedHandler — a name match is adopted only when the project name derives it", () => {
  const FOREIGN = "OTHER_CACHE is not PROJ_CACHE, the name the project name derives, so it may be another project's; --commit --adopt binds it";
  const foreign = () => harness({ list: ok([{ id: "ns-9", name: "OTHER_CACHE" }]) });

  it("keeps a computed name equal to the derived form in sync, writing its id back", async () => {
    const { handler, created } = harness({ list: ok([{ id: "ns-1", name: "PROJ_CACHE" }]) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "PROJ", projectPrefix: "PROJ" }));
    expect([res.results[0]?.action, res.entries, created]).toEqual(["in-sync", [{ binding: "CACHE", id: "ns-1", name: "PROJ_CACHE" }], []]);
  });

  it("reports a foreign computed name as would-adopt on a dry run, leaving the entry untouched", async () => {
    const { handler, created } = foreign();
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ", dryRun: true }));
    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        local: true,
        remoteName: "OTHER_CACHE",
        action: "would-adopt",
        remote: true,
        remoteId: "ns-9",
        detail: FOREIGN,
      },
    ]);
    expect([res.entries, created]).toEqual([[{ binding: "CACHE" }], []]);
  });

  it("never falls through to a create under --commit without --adopt", async () => {
    const { handler, created } = foreign();
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ" }));
    expect([res.results[0]?.action, res.entries, created]).toEqual(["would-adopt", [{ binding: "CACHE" }], []]);
  });

  it("adopts a foreign name under --commit --adopt, writing the remote id back", async () => {
    const { handler, created } = foreign();
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ", adopt: true }));
    expect([res.results[0]?.action, res.entries[0]?.id, created]).toEqual(["adopted", "ns-9", []]);
  });

  it("still reads would-adopt on a dry run that names --adopt, since a dry run never writes", async () => {
    const { handler } = foreign();
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ", adopt: true, dryRun: true }));
    expect([res.results[0]?.action, res.entries]).toEqual(["would-adopt", [{ binding: "CACHE" }]]);
  });

  it("binds an explicit name with no flag where the name is the identity", async () => {
    const { handler } = harness({ list: ok([{ name: "hand-made" }]), withLocalId: false, withLocalName: true, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "CACHE", name: "hand-made" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
  });

  it("asks for --adopt on a computed name under --no-prefix where the name is the identity", async () => {
    const { handler } = harness({ list: ok([{ name: "CACHE" }]), withLocalId: false, hasWritableId: false });
    const dry = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "", projectPrefix: "PROJ" }));
    const adopted = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "", projectPrefix: "PROJ", adopt: true }));
    expect([dry.results[0]?.action, adopted.results[0]?.action]).toEqual(["would-adopt", "adopted"]);
  });

  it("binds an explicit name equal to the derived form with no flag, even where the id is writable", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-1", name: "PROJ_CACHE" }]), withLocalName: true });
    const res = await handler.reconcile([{ binding: "CACHE", name: "PROJ_CACHE" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
  });

  it("names a stale id after the foreign-name reason", async () => {
    const { handler } = foreign();
    const res = await handler.reconcile([{ binding: "CACHE", id: "ns-gone" }], ctx({ prefix: "OTHER", projectPrefix: "PROJ" }));
    expect(res.results[0]?.detail).toBe(`${FOREIGN}; local id ns-gone not found on this account`);
  });

  it("takes the run's prefix as the project's when the context carries no projectPrefix", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-1", name: "PROJ_CACHE" }]) });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
  });

  it("binds a computed name with no flag when a custom prefix equals the project's", async () => {
    const { handler } = harness({ list: ok([{ name: "SHOP_CACHE" }]), withLocalId: false, hasWritableId: false });
    const res = await handler.reconcile([{ binding: "CACHE" }], ctx({ prefix: "SHOP", projectPrefix: "SHOP" }));
    expect(res.results[0]?.action).toBe("in-sync");
  });
});

interface OrphanOptions {
  prune?: string[];
  pruneData?: boolean;
  sandboxed?: boolean;
  scripts?: Result<readonly string[], CfApiClientError>;
}

function orphanCtx(options: OrphanOptions = {}, overrides: Partial<HandlerContext> = {}) {
  const scriptCalls = { count: 0 };
  const orphans: OrphanContext = { prune: options.prune ?? [], pruneData: options.pruneData ?? false, sandboxed: options.sandboxed ?? false };
  const workerScripts = () => {
    scriptCalls.count += 1;
    const scripts = options.scripts ?? ok(["shop"]);
    return Promise.resolve(scripts.ok ? ok(scripts.data.map((id) => ({ id, tag: `tag-${id}` }))) : scripts);
  };
  return { context: ctx({ prefix: "SHOP", projectPrefix: "SHOP", scriptName: "shop", orphans, workerScripts, ...overrides }), scriptCalls };
}

const shopConfig = (block: Partial<WranglerConfig> = {}): WranglerConfig => ({ name: "shop", ...block });

const fixedOld = ok([{ id: "ns-old", name: "SHOP_OLD" }]);

describe("createProvisionedHandler — orphans", () => {
  it("reports an undeclared name carrying the prefix as remote-only, naming the flag that deletes it", async () => {
    const { handler } = harness({ list: fixedOld });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx().context);
    expect(res.results).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "SHOP_OLD",
        remoteName: "SHOP_OLD",
        remoteId: "ns-old",
        local: false,
        remote: true,
        action: "remote-only",
        detail: "no deployment declares it; kept: name it with --prune-resource SHOP_OLD to delete it",
      },
    ]);
  });

  it("names --prune-data in the remote-only detail of a resource whose delete destroys data", async () => {
    const { handler } = harness({ list: fixedOld, destroysData: true });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx().context);
    expect(res.results[0]?.detail).toBe("no deployment declares it; kept: name it with --prune-resource SHOP_OLD --prune-data to delete it");
  });

  it("reports no name without the prefix, and lists no Worker script for them", async () => {
    const { handler } = harness({
      list: ok([
        { id: "a", name: "OTHER_CACHE" },
        { id: "b", name: "CACHE" },
      ]),
    });
    const { context, scriptCalls } = orphanCtx();
    const res = await handler.reconcileConfig(shopConfig(), context);
    expect([res.results, scriptCalls.count]).toEqual([[], 0]);
  });

  it("reports no name the top level declares, by name or by id", async () => {
    const { handler } = harness({
      list: ok([
        { id: "ns-a", name: "SHOP_A" },
        { id: "ns-b", name: "SHOP_B" },
      ]),
    });
    const config = shopConfig({ kv_namespaces: [{ binding: "SHOP_A" }, { binding: "Y", id: "ns-b" }] });
    const res = await handler.reconcileConfig(config, orphanCtx().context);
    expect(res.results).toEqual([]);
  });

  it.each([
    { case: "by id", entry: { binding: "S", id: "ns-st" } },
    { case: "by name", entry: { binding: "SHOP_STAGE" } },
  ])("reports no name only an env block declares — $case", async ({ entry }) => {
    const { handler } = harness({ list: ok([{ id: "ns-st", name: "SHOP_STAGE" }]) });
    const res = await handler.reconcileConfig(shopConfig({ env: { staging: { kv_namespaces: [entry] } } }), orphanCtx().context);
    expect(res.results).toEqual([]);
  });

  it("deletes an orphan --prune-resource names under --commit", async () => {
    const { handler, removed } = harness({ list: fixedOld });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"] }).context);
    expect(removed).toEqual([{ id: "ns-old", name: "SHOP_OLD" }]);
    expect(res.results.map((r) => [r.action, r.remote, r.detail])).toEqual([
      ["deleted", false, "no deployment declares it; deleted as --prune-resource named it"],
    ]);
  });

  it("reports would-delete on a dry run and deletes nothing", async () => {
    const { handler, removed } = harness({ list: fixedOld });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"] }, { dryRun: true }).context);
    expect([res.results.map((r) => [r.action, r.detail]), removed]).toEqual([
      [["would-delete", "no deployment declares it; --commit deletes it, as --prune-resource names it"]],
      [],
    ]);
  });

  it.each([{ dryRun: true }, { dryRun: false }])("refuses a data-destroying delete without --prune-data — dryRun $dryRun", async ({ dryRun }) => {
    const { handler, removed } = harness({ list: fixedOld, destroysData: true });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"] }, { dryRun }).context);
    expect([res.results.map((r) => [r.action, r.detail]), removed]).toEqual([
      [["refused", "deleting it destroys the data in it; add --prune-data to delete it"]],
      [],
    ]);
  });

  it("refuses a data-destroying delete in a workspace, sending neither the guard nor the delete", async () => {
    const { handler, removed, guarded } = harness({ list: fixedOld, destroysData: true, guard: ok(undefined) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"], pruneData: true, sandboxed: true }).context);
    expect([res.results.map((r) => [r.action, r.detail]), guarded, removed]).toEqual([
      [["refused", "deleting it destroys the data in it, which is done on the host, never in a workspace (IS_SANDBOX=1); nothing was sent"]],
      [],
      [],
    ]);
  });

  it("still shows would-delete for a data-destroying delete on a dry run in a workspace", async () => {
    const { handler } = harness({ list: fixedOld, destroysData: true });
    const options = { prune: ["SHOP_OLD"], pruneData: true, sandboxed: true };
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx(options, { dryRun: true }).context);
    expect(res.results.map((r) => r.action)).toEqual(["would-delete"]);
  });

  it("deletes a resource whose delete destroys no data, in a workspace too", async () => {
    const { handler, removed } = harness({ list: fixedOld });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"], sandboxed: true }).context);
    expect([res.results.map((r) => r.action), removed.length]).toEqual([["deleted"], 1]);
  });

  it("leaves a name to another Worker whose longer prefix also matches it", async () => {
    const { handler } = harness({
      list: ok([
        { id: "ns-a", name: "SHOP_ADMIN_CACHE" },
        { id: "ns-c", name: "SHOP_CACHE" },
      ]),
    });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ scripts: ok(["shop", "shop-admin"]) }).context);
    expect(res.results.map((r) => r.binding)).toEqual(["SHOP_CACHE"]);
  });

  it.each([
    { heads: "equal", own: "my-app", other: "my_app", prefix: "MY_APP", name: "MY_APP_OLD" },
    { heads: "nested, seen from the longer", own: "shop-admin", other: "shop", prefix: "SHOP_ADMIN", name: "SHOP_ADMIN_DB" },
    { heads: "equal under --prefix", own: "invoices", other: "billing", prefix: "BILLING", name: "BILLING_OLD" },
  ])("keeps a name another Worker's prefix also matches, naming that Worker and no prune flag — $heads", async ({ own, other, prefix, name }) => {
    const { handler, removed, guarded } = harness({ list: ok([{ id: "ns-1", name }]), destroysData: true, guard: ok(undefined) });
    const overrides = { prefix, scriptName: own } as const;
    const scripts = ok([own, other]);
    const kept = await handler.reconcileConfig({ name: own }, orphanCtx({ scripts }, overrides).context);
    const named = { scripts, prune: [name], pruneData: true };
    const refused = await handler.reconcileConfig({ name: own }, orphanCtx(named, overrides).context);
    const dry = await handler.reconcileConfig({ name: own }, orphanCtx(named, { ...overrides, dryRun: true }).context);
    const shared = `no deployment here declares it, but the prefix of Worker ${other} matches it too, so it may be that Worker's`;
    expect([kept, refused, dry].map((res) => res.results.map((r) => [r.binding, r.action, r.detail]))).toEqual([
      [[name, "remote-only", `${shared}; kept: if no Worker uses it, delete it by hand`]],
      [[name, "refused", `${shared}; if no Worker uses it, delete it by hand — nothing was sent`]],
      [[name, "refused", `${shared}; if no Worker uses it, delete it by hand — nothing was sent`]],
    ]);
    expect([guarded, removed]).toEqual([[], []]);
  });

  it("names every other Worker whose prefix matches the name", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-1", name: "SHOP_ADMIN_DB" }]) });
    const scripts = ok(["shop-admin", "shop", "shop_admin", "blog"]);
    const res = await handler.reconcileConfig(
      { name: "shop-admin" },
      orphanCtx({ scripts }, { prefix: "SHOP_ADMIN", scriptName: "shop-admin" }).context,
    );
    expect(res.results[0]?.detail).toContain("the prefix of Workers shop, shop_admin matches it too, so it may be theirs");
  });

  it("claims a name under one of this config's own environment Workers", async () => {
    const { handler } = harness({ list: ok([{ id: "ns-x", name: "SHOP_STAGING_X" }]) });
    const config = shopConfig({ env: { staging: {} } });
    const res = await handler.reconcileConfig(config, orphanCtx({ scripts: ok(["shop", "shop-staging"]) }).context);
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([["SHOP_STAGING_X", "remote-only"]]);
  });

  it("reports nothing under --no-prefix and says why, listing nothing", async () => {
    const { handler, listedAccounts } = harness({ list: fixedOld });
    const { context, scriptCalls } = orphanCtx({}, { prefix: "" });
    const res = await handler.reconcileConfig(shopConfig(), context);
    expect(res).toEqual({
      config: shopConfig(),
      results: [],
      notes: ["--no-prefix: no name proves a resource is this project's, so no orphan is reported"],
    });
    expect([listedAccounts, scriptCalls.count]).toEqual([[], 0]);
  });

  it("follows --prefix X for ownership", async () => {
    const { handler } = harness({
      list: ok([
        { id: "ns-x", name: "X_OLD" },
        { id: "ns-s", name: "SHOP_OLD" },
      ]),
    });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({}, { prefix: "X" }).context);
    expect(res.results.map((r) => r.binding)).toEqual(["X_OLD"]);
  });

  it("lists the account once across reconcile and the orphan pass", async () => {
    const { handler, listedAccounts } = harness({ list: fixedOld });
    const { context } = orphanCtx({}, { dryRun: true });
    await handler.reconcile([{ binding: "CACHE" }], context);
    await handler.reconcileConfig(shopConfig(), context);
    expect(listedAccounts).toHaveLength(1);
  });

  it("reports no orphan when the Worker scripts cannot be listed, and notes why", async () => {
    const { handler } = harness({ list: fixedOld });
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(1) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ scripts: err(error) }).context);
    expect(res.results).toEqual([]);
    expect(res.notes).toHaveLength(1);
    expect(res.notes?.[0]).toStartWith("KV namespaces: orphans not reported —");
  });

  it("notes a failed listing when nothing at the top level already reported it", async () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(1) });
    const { handler } = harness({ list: err(error) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx().context);
    expect([res.results, res.notes?.length]).toEqual([[], 1]);
    expect(res.notes?.[0]).toStartWith("KV namespaces: orphans not checked —");
  });

  it("notes a not-found listing against the list's own surface, never the Worker script", async () => {
    const error = new CfApiClientError("api", "Could not route", { statusCode: 404, cfErrors: cf(7003) });
    const { handler } = harness({ list: err(error) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx().context);
    expect(res.notes).toEqual(["KV namespaces: orphans not checked — not found on this account"]);
    expect(res.notes?.[0]).not.toContain("worker script not found");
    expect(res.notes?.[0]).not.toContain("shop");
  });

  it("adds no note for a failed listing whose top-level rows already carry it", async () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(1) });
    const { handler } = harness({ list: err(error) });
    const res = await handler.reconcileConfig(shopConfig({ kv_namespaces: [{ binding: "CACHE" }] }), orphanCtx().context);
    expect([res.results, res.notes]).toEqual([[], undefined]);
  });

  it("reports a refused delete as a failure row", async () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(1) });
    const { handler } = harness({ list: fixedOld, remove: err(error) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx({ prune: ["SHOP_OLD"] }).context);
    expect(res.results.map((r) => [r.action, r.binding, r.remoteName])).toEqual([["error", "SHOP_OLD", "SHOP_OLD"]]);
  });

  it("runs no orphan pass when the context carries no orphan inputs", async () => {
    const { handler, listedAccounts } = harness({ list: fixedOld });
    const res = await handler.reconcileConfig(shopConfig(), ctx({ prefix: "SHOP" }));
    expect([res, listedAccounts]).toEqual([{ config: shopConfig(), results: [] }, []]);
  });
});

describe("createProvisionedHandler — the guard before a delete", () => {
  const options = { prune: ["SHOP_OLD"], pruneData: true };

  it("refuses the delete with the guard's reason", async () => {
    const { handler, guarded, removed } = harness({ list: fixedOld, destroysData: true, guard: ok("not empty") });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx(options).context);
    expect([res.results.map((r) => [r.action, r.detail]), guarded, removed]).toEqual([[["refused", "not empty"]], ["SHOP_OLD"], []]);
  });

  it("deletes once the guard passes", async () => {
    const { handler, removed } = harness({ list: fixedOld, destroysData: true, guard: ok(undefined) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx(options).context);
    expect([res.results.map((r) => r.action), removed.map((r) => r.name)]).toEqual([["deleted"], ["SHOP_OLD"]]);
  });

  it("reports a guard that could not read as a failure row, and deletes nothing", async () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(1) });
    const { handler, removed } = harness({ list: fixedOld, destroysData: true, guard: err(error) });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx(options).context);
    expect([res.results.map((r) => r.action), removed]).toEqual([["error"], []]);
  });

  it("runs no guard on a dry run", async () => {
    const { handler, guarded } = harness({ list: fixedOld, destroysData: true, guard: ok("not empty") });
    const res = await handler.reconcileConfig(shopConfig(), orphanCtx(options, { dryRun: true }).context);
    expect([res.results.map((r) => r.action), guarded]).toEqual([["would-delete"], []]);
  });
});
