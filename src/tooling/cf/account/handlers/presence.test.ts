import { describe, expect, it } from "bun:test";

import { ok } from "../../../../result/result";
import type { SyncResult } from "../../types";
import { filterPendingRows, isRunFailing } from "../commands";
import { UNVERIFIED_DETAIL } from "./declarative";
import {
  dispatchNamespacesHandler,
  hyperdriveHandler,
  mtlsCertificatesHandler,
  pipelinesHandler,
  sendEmailHandler,
  servicesHandler,
  vectorizeHandler,
  workflowsHandler,
} from "./presence";
import type { HandlerContext, ResourceHandler } from "./types";

const SUFFIXES = [
  "/hyperdrive/configs",
  "/vectorize/v2/indexes",
  "/workers/dispatch/namespaces",
  "/mtls_certificates",
  "/pipelines/v1/streams",
  "/workflows",
  "/email/routing/addresses",
  "/workers/scripts",
] as const;

type Suffix = (typeof SUFFIXES)[number];

const listed = (result: unknown[]): Response => Response.json({ success: true, errors: [], messages: [], result });

const refused = (): Response =>
  Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, { status: 403 });

const failed = (): Response =>
  Response.json({ success: false, errors: [{ code: 1, message: "Internal error" }], messages: [], result: null }, { status: 500 });

function route(map: Partial<Record<Suffix, () => Response>> = {}): { fetch: typeof globalThis.fetch; calls: string[] } {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    const suffix = SUFFIXES.find((candidate) => url.pathname.endsWith(candidate));
    const answer = suffix === undefined ? undefined : map[suffix];
    return answer === undefined ? listed([]) : answer();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

function ctx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: { apiToken: "tok", accountId: "acc" }, scriptName: "app", prefix: "", dryRun: true, fetch: route().fetch, ...overrides };
}

async function reconcile<T>(handler: ResourceHandler<T>, entries: T[], context: HandlerContext): Promise<SyncResult[]> {
  return (await handler.reconcile(entries, context)).results;
}

function expectSpared(results: SyncResult[], permission: string): void {
  expect(results).toHaveLength(1);
  const [row] = results;
  expect(row?.action).toBe("unavailable");
  expect(row?.detail).toContain(`lacks "${permission}"`);
  expect(isRunFailing(results)).toBe(false);
  expect(row !== undefined && "remote" in row).toBe(false);
}

describe("hyperdrive presence", () => {
  const ENTRY = { binding: "HD", id: "hd-1" };

  it("reads a config the account has as in sync, in one listing", async () => {
    const { fetch, calls } = route({ "/hyperdrive/configs": () => listed([{ id: "hd-1", name: "pg" }]) });
    expect(await reconcile(hyperdriveHandler, [ENTRY], ctx({ fetch }))).toEqual([
      { resourceType: "hyperdrive", binding: "HD", remoteName: "pg", remoteId: "hd-1", local: true, remote: true, action: "in-sync" },
    ]);
    expect(calls).toEqual(["GET /client/v4/accounts/acc/hyperdrive/configs?per_page=100&page=1"]);
  });

  it("reads a config id the account lacks as missing", async () => {
    const { fetch } = route({ "/hyperdrive/configs": () => listed([{ id: "hd-2", name: "other" }]) });
    const [row] = await reconcile(hyperdriveHandler, [ENTRY], ctx({ fetch }));
    expect(row).toMatchObject({ action: "missing", remote: false, remoteName: "hd-1", detail: "no Hyperdrive config on the account has this id" });
  });

  it("reads a refused token as unavailable, naming Hyperdrive, without failing the run", async () => {
    const { fetch } = route({ "/hyperdrive/configs": refused });
    expectSpared(await reconcile(hyperdriveHandler, [ENTRY], ctx({ fetch })), "Hyperdrive");
  });

  it("keeps a server failure an error that fails the run, since only a 403 is spared", async () => {
    const { fetch } = route({ "/hyperdrive/configs": failed });
    const results = await reconcile(hyperdriveHandler, [ENTRY], ctx({ fetch }));
    expect(results[0]?.action).toBe("error");
    expect(isRunFailing(results)).toBe(true);
  });

  it("reads the same rows outside a dry run and sends nothing but a read", async () => {
    const { fetch, calls } = route({ "/hyperdrive/configs": () => listed([{ id: "hd-1", name: "pg" }]) });
    expect(await reconcile(hyperdriveHandler, [ENTRY], ctx({ fetch, dryRun: false }))).toEqual([
      { resourceType: "hyperdrive", binding: "HD", remoteName: "pg", remoteId: "hd-1", local: true, remote: true, action: "in-sync" },
    ]);
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
  });

  it("hands its entries back unchanged, since a presence read writes nothing back", async () => {
    const entries = [ENTRY];
    const { fetch } = route({ "/hyperdrive/configs": () => listed([{ id: "hd-1", name: "pg" }]) });
    expect((await hyperdriveHandler.reconcile(entries, ctx({ fetch }))).entries).toBe(entries);
  });
});

describe("vectorize presence", () => {
  const ENTRY = { binding: "VEC", index_name: "emb" };

  it("reads an index the account has as in sync", async () => {
    const { fetch } = route({ "/vectorize/v2/indexes": () => listed([{ name: "emb" }]) });
    expect((await reconcile(vectorizeHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({ action: "in-sync", remoteName: "emb" });
  });

  it("reads an index the account lacks as missing", async () => {
    const [row] = await reconcile(vectorizeHandler, [ENTRY], ctx());
    expect(row).toMatchObject({ action: "missing", detail: "no Vectorize index on the account has this name" });
  });

  it("reads a refused token as unavailable, naming Vectorize", async () => {
    const { fetch } = route({ "/vectorize/v2/indexes": refused });
    expectSpared(await reconcile(vectorizeHandler, [ENTRY], ctx({ fetch })), "Vectorize");
  });
});

describe("dispatch namespace presence", () => {
  const ENTRY = { binding: "D", namespace: "tenants" };

  it("reads a namespace the account has as in sync, carrying its id", async () => {
    const { fetch } = route({ "/workers/dispatch/namespaces": () => listed([{ namespace_id: "ns-1", namespace_name: "tenants" }]) });
    expect((await reconcile(dispatchNamespacesHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({ action: "in-sync", remoteId: "ns-1" });
  });

  it("reads a namespace the account lacks as missing", async () => {
    expect((await reconcile(dispatchNamespacesHandler, [ENTRY], ctx()))[0]?.action).toBe("missing");
  });

  it("reads a refused token as unavailable, naming Workers Scripts", async () => {
    const { fetch } = route({ "/workers/dispatch/namespaces": refused });
    expectSpared(await reconcile(dispatchNamespacesHandler, [ENTRY], ctx({ fetch })), "Workers Scripts");
  });
});

describe("mTLS certificate presence", () => {
  const ENTRY = { binding: "M", certificate_id: "c-1" };

  it("reads a certificate the account has as in sync, by id and name", async () => {
    const { fetch } = route({ "/mtls_certificates": () => listed([{ id: "c-1", name: "origin" }]) });
    expect((await reconcile(mtlsCertificatesHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({
      action: "in-sync",
      remoteId: "c-1",
      remoteName: "origin",
    });
  });

  it("names an unnamed certificate by its id", async () => {
    const { fetch } = route({ "/mtls_certificates": () => listed([{ id: "c-1", name: null }]) });
    expect((await reconcile(mtlsCertificatesHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({ action: "in-sync", remoteName: "c-1" });
  });

  it("reads a certificate id the account lacks as missing", async () => {
    const { fetch } = route({ "/mtls_certificates": () => listed([{ id: "c-9", name: "x" }]) });
    expect((await reconcile(mtlsCertificatesHandler, [ENTRY], ctx({ fetch })))[0]?.action).toBe("missing");
  });

  it("reads a refused token as unavailable, naming SSL and Certificates", async () => {
    const { fetch } = route({ "/mtls_certificates": refused });
    expectSpared(await reconcile(mtlsCertificatesHandler, [ENTRY], ctx({ fetch })), "SSL and Certificates");
  });
});

describe("service binding presence", () => {
  const ENTRY = { binding: "SVC", service: "billing" };

  function runListing(): { workerScripts: NonNullable<HandlerContext["workerScripts"]>; count: () => number } {
    let calls = 0;
    return {
      workerScripts: async () => {
        calls++;
        return ok([
          { id: "app", tag: "t-app" },
          { id: "billing", tag: "t-billing" },
        ]);
      },
      count: () => calls,
    };
  }

  it("reads the run's own script listing when there is one, and sends no request", async () => {
    const { fetch, calls } = route();
    const listing = runListing();
    expect((await reconcile(servicesHandler, [ENTRY], ctx({ fetch, workerScripts: listing.workerScripts })))[0]?.action).toBe("in-sync");
    expect(listing.count()).toBe(1);
    expect(calls).toEqual([]);
  });

  it("lists the account's scripts itself when the run has no listing", async () => {
    const { fetch, calls } = route({ "/workers/scripts": () => listed([{ id: "billing", tag: "t" }]) });
    expect((await reconcile(servicesHandler, [ENTRY], ctx({ fetch })))[0]?.action).toBe("in-sync");
    expect(calls).toEqual(["GET /client/v4/accounts/acc/workers/scripts"]);
  });

  it("reads a Worker the account lacks as missing", async () => {
    const { fetch } = route({ "/workers/scripts": () => listed([{ id: "app", tag: "t" }]) });
    expect((await reconcile(servicesHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({
      action: "missing",
      detail: "no Worker on the account has this name",
    });
  });

  it("reads a refused token as unavailable, naming Workers Scripts", async () => {
    const { fetch } = route({ "/workers/scripts": refused });
    expectSpared(await reconcile(servicesHandler, [ENTRY], ctx({ fetch })), "Workers Scripts");
  });

  it("reads an absent self-binding as pushed by this Worker's deploy", async () => {
    const [row] = await reconcile(servicesHandler, [{ binding: "SELF", service: "app" }], ctx());
    expect(row).toMatchObject({ action: "deploy-pushes", detail: "not on the account yet; this Worker's deploy creates it" });
    expect(row !== undefined && "remote" in row).toBe(false);
  });

  it("reads through the run's listing once per reconcile", async () => {
    const listing = runListing();
    const context = ctx({ workerScripts: listing.workerScripts });
    const entries = [ENTRY, { binding: "OTHER", service: "app" }];
    await reconcile(servicesHandler, entries, context);
    await reconcile(servicesHandler, entries, context);
    expect(listing.count()).toBe(2);
  });
});

describe("pipeline presence", () => {
  const STREAMS = { "/pipelines/v1/streams": () => listed([{ id: "s-1", name: "events" }]) };

  it("reads a stream the account has as in sync", async () => {
    const { fetch } = route(STREAMS);
    expect((await reconcile(pipelinesHandler, [{ binding: "P", stream: "s-1" }], ctx({ fetch })))[0]).toMatchObject({
      action: "in-sync",
      remoteName: "events",
      remoteId: "s-1",
    });
  });

  it("reads the deprecated pipeline field as the stream id", async () => {
    const { fetch } = route(STREAMS);
    expect((await reconcile(pipelinesHandler, [{ binding: "P", pipeline: "s-1" }], ctx({ fetch })))[0]?.action).toBe("in-sync");
  });

  it("matches on stream when both fields are set", async () => {
    const { fetch } = route(STREAMS);
    expect((await reconcile(pipelinesHandler, [{ binding: "P", stream: "s-1", pipeline: "s-9" }], ctx({ fetch })))[0]).toMatchObject({
      action: "in-sync",
      remoteId: "s-1",
    });
  });

  it("reads a stream the account lacks as missing", async () => {
    expect((await reconcile(pipelinesHandler, [{ binding: "P", stream: "s-1" }], ctx()))[0]).toMatchObject({
      action: "missing",
      detail: "no Pipelines stream on the account has this id",
    });
  });

  it("reads a refused token as unavailable, naming Pipelines", async () => {
    const { fetch } = route({ "/pipelines/v1/streams": refused });
    expectSpared(await reconcile(pipelinesHandler, [{ binding: "P", stream: "s-1" }], ctx({ fetch })), "Pipelines");
  });

  it("reads an entry that names no stream as deploy-pushes, and sends no request", async () => {
    const { fetch, calls } = route(STREAMS);
    expect((await reconcile(pipelinesHandler, [{ binding: "P" }], ctx({ fetch })))[0]).toMatchObject({
      action: "deploy-pushes",
      detail: "names no stream id in stream, or in the deprecated pipeline, so there is nothing to check",
    });
    expect(calls).toEqual([]);
  });
});

describe("workflow presence", () => {
  const ENTRY = { binding: "WF", name: "orders", class_name: "C" };

  it("reads a workflow the account has as in sync", async () => {
    const { fetch } = route({ "/workflows": () => listed([{ id: "w-1", name: "orders" }]) });
    expect((await reconcile(workflowsHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({ action: "in-sync", remoteId: "w-1" });
  });

  it("reads an absent workflow this Worker defines as pushed by its deploy", async () => {
    expect(await reconcile(workflowsHandler, [ENTRY], ctx())).toEqual([
      {
        resourceType: "workflows",
        binding: "WF",
        remoteName: "orders",
        local: true,
        action: "deploy-pushes",
        detail: "not on the account yet; this Worker's deploy creates it",
      },
    ]);
  });

  it("reads an absent workflow whose script_name is this Worker as pushed by its deploy", async () => {
    expect((await reconcile(workflowsHandler, [{ ...ENTRY, script_name: "app" }], ctx()))[0]?.action).toBe("deploy-pushes");
  });

  it("reads an absent workflow another Worker defines as missing", async () => {
    expect((await reconcile(workflowsHandler, [{ ...ENTRY, script_name: "other-worker" }], ctx()))[0]).toMatchObject({
      action: "missing",
      remote: false,
      detail: "no workflow on the account has this name, and the Worker its script_name names has not created it",
    });
  });

  it("reads a refused token as unavailable, naming Workers Scripts", async () => {
    const { fetch } = route({ "/workflows": refused });
    expectSpared(await reconcile(workflowsHandler, [ENTRY], ctx({ fetch })), "Workers Scripts");
  });

  it("counts a missing workflow as pending and one the deploy creates as not", async () => {
    const pushed = await reconcile(workflowsHandler, [ENTRY], ctx());
    const missing = await reconcile(workflowsHandler, [{ ...ENTRY, script_name: "other-worker" }], ctx());
    expect(filterPendingRows(pushed)).toEqual([]);
    expect(filterPendingRows(missing)).toHaveLength(1);
  });
});

describe("send_email presence", () => {
  const ENTRY = { name: "MAIL", destination_address: "ops@example.com" };
  const VERIFIED = { email: "ops@example.com", verified: "2026-01-01T00:00:00Z" };

  it("reads a verified destination address as in sync, asking for Email Routing's 50-row page", async () => {
    const { fetch, calls } = route({ "/email/routing/addresses": () => listed([VERIFIED]) });
    expect((await reconcile(sendEmailHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({ action: "in-sync", remote: true });
    expect(calls[0]).toContain("per_page=50");
  });

  it("reads an unverified destination address as missing, though the account lists it", async () => {
    const { fetch } = route({ "/email/routing/addresses": () => listed([{ email: "ops@example.com", verified: null }]) });
    expect((await reconcile(sendEmailHandler, [ENTRY], ctx({ fetch })))[0]).toMatchObject({
      action: "missing",
      remote: true,
      detail: "a destination address not yet verified, so the binding reaches it only from an onboarded sending domain on the Workers Paid plan",
    });
  });

  it("reads an address the account does not list as missing", async () => {
    expect((await reconcile(sendEmailHandler, [ENTRY], ctx()))[0]).toMatchObject({
      action: "missing",
      remote: false,
      detail: "not a destination address on the account, so the binding reaches it only from an onboarded sending domain on the Workers Paid plan",
    });
  });

  it("reads a refused token as unavailable, naming Email Routing Addresses", async () => {
    const { fetch } = route({ "/email/routing/addresses": refused });
    expectSpared(await reconcile(sendEmailHandler, [ENTRY], ctx({ fetch })), "Email Routing Addresses");
  });

  it("reads a binding with no destination as deploy-pushes, and sends no request", async () => {
    const { fetch, calls } = route();
    expect((await reconcile(sendEmailHandler, [{ name: "MAIL" }], ctx({ fetch })))[0]).toMatchObject({
      action: "deploy-pushes",
      detail: "no destination_address, so there is no one address to check",
    });
    expect(calls).toEqual([]);
  });

  it("lists once for a mix of bindings and keeps the rows in entry order", async () => {
    const { fetch, calls } = route({ "/email/routing/addresses": () => listed([VERIFIED]) });
    const results = await reconcile(sendEmailHandler, [{ name: "A" }, { name: "B", destination_address: "ops@example.com" }], ctx({ fetch }));
    expect(calls).toHaveLength(1);
    expect(results.map((row) => [row.binding, row.action])).toEqual([
      ["A", "deploy-pushes"],
      ["B", "in-sync"],
    ]);
  });

  it("spares the untargeted binding when the token is refused", async () => {
    const { fetch } = route({ "/email/routing/addresses": refused });
    const results = await reconcile(sendEmailHandler, [{ name: "A" }, { name: "B", destination_address: "ops@example.com" }], ctx({ fetch }));
    expect(results.map((row) => [row.binding, row.action])).toEqual([
      ["A", "deploy-pushes"],
      ["B", "unavailable"],
    ]);
  });
});

describe("every presence read", () => {
  const CASES: Array<[string, ResourceHandler<never>, unknown[]]> = [
    ["hyperdrive", hyperdriveHandler as ResourceHandler<never>, [{ binding: "HD", id: "hd-1" }]],
    ["vectorize", vectorizeHandler as ResourceHandler<never>, [{ binding: "VEC", index_name: "emb" }]],
    ["services", servicesHandler as ResourceHandler<never>, [{ binding: "SVC", service: "billing" }]],
    ["send_email", sendEmailHandler as ResourceHandler<never>, [{ name: "MAIL", destination_address: "ops@example.com" }]],
    ["dispatch_namespaces", dispatchNamespacesHandler as ResourceHandler<never>, [{ binding: "D", namespace: "tenants" }]],
    ["mtls_certificates", mtlsCertificatesHandler as ResourceHandler<never>, [{ binding: "M", certificate_id: "c-1" }]],
    ["workflows", workflowsHandler as ResourceHandler<never>, [{ binding: "WF", name: "orders", class_name: "C" }]],
    ["pipelines", pipelinesHandler as ResourceHandler<never>, [{ binding: "P", stream: "s-1" }]],
  ];

  for (const [type, handler, entries] of CASES) {
    it(`${type} never emits the unverified note`, async () => {
      const results = await reconcile(handler, entries as never[], ctx());
      expect(results.length).toBeGreaterThan(0);
      expect(results.filter((row) => row.detail === UNVERIFIED_DETAIL)).toEqual([]);
    });
  }
});
