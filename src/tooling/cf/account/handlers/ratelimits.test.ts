import { describe, expect, it } from "bun:test";

import type { RateLimitConfig, SyncResult, WranglerConfig } from "../../types";
import { filterPendingRows } from "../commands";
import { syncBindings } from "../engine";
import { rateLimitsHandler } from "./ratelimits";
import type { HandlerContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "ratelimit-fixture", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

function enveloped(result: unknown): Response {
  return Response.json({ success: true, errors: [], messages: [], result });
}

function refusing(status: number, code: number): Response {
  return Response.json({ success: false, errors: [{ code, message: "refused" }], messages: [], result: null }, { status });
}

function settingsFetch(bindings: unknown[]): typeof globalThis.fetch {
  return async (input) => enveloped(String(input).endsWith("/workers/scripts") ? [] : { bindings });
}

const limiter = (name: string, namespaceId: string) => ({ type: "ratelimit", name, namespace_id: namespaceId, simple: { limit: 60, period: 60 } });

function accountFetch(workers: Record<string, () => Response>): typeof globalThis.fetch {
  return async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/workers/scripts")) return enveloped(Object.keys(workers).map((id) => ({ id, tag: id })));
    const name = decodeURIComponent(path.split("/").at(-2) ?? "");
    return (workers[name] ?? (() => refusing(404, 10007)))();
  };
}

const MAIN_LIMITER: RateLimitConfig = { name: "MAIN_LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } };

describe("rateLimitsHandler.extract()", () => {
  it("extracts ratelimits from config", () => {
    const config: WranglerConfig = { name: "t", ratelimits: [MAIN_LIMITER] };
    expect(rateLimitsHandler.extract(config)).toHaveLength(1);
  });

  it("returns empty when none are declared", () => {
    expect(rateLimitsHandler.extract({ name: "t" })).toEqual([]);
  });
});

describe("rateLimitsHandler — worker script", () => {
  it("verifies a binding that matches the deployed worker", async () => {
    const fetchFn = settingsFetch([{ type: "ratelimit", name: "MAIN_LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } }]);
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.detail).toBe("60/60s");
  });

  it("reports a limiter absent from the deployed worker as one the deploy adds", async () => {
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: settingsFetch([]) }));
    expect(res.results[0]?.action).toBe("deploy-pushes");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
  });

  it("reports drift in the limit with both sides shown", async () => {
    const fetchFn = settingsFetch([{ type: "ratelimit", name: "MAIN_LIMITER", namespace_id: "1001", simple: { limit: 1000, period: 60 } }]);
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("drift");
    expect(res.results[0]?.detail).toContain("1000/60s");
    expect(res.results[0]?.detail).toContain("60/60s");
  });

  it("reports drift in the namespace id", async () => {
    const fetchFn = settingsFetch([{ type: "ratelimit", name: "MAIN_LIMITER", namespace_id: "2002", simple: { limit: 60, period: 60 } }]);
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("drift");
    expect(res.results[0]?.detail).toContain("ns 2002");
  });

  it("ignores non-ratelimit bindings of the same name", async () => {
    const fetchFn = settingsFetch([{ type: "plain_text", name: "MAIN_LIMITER", text: "x" }]);
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("deploy-pushes");
    expect(res.results[0]?.remote).toBe(false);
  });

  it("separates a missing worker from an auth failure", async () => {
    const notFound: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "no route" }], messages: [], result: null }), { status: 404 });
    const badAuth: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 9106, message: "auth" }], messages: [], result: null }), { status: 400 });

    const missing = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: notFound }));
    const auth = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: badAuth }));

    expect(missing.results[0]?.action).toBe("unavailable");
    expect(auth.results[0]?.action).toBe("error");
  });

  it("reports a binding whose limit has the wrong type as an error naming the settings read", async () => {
    const fetchFn = settingsFetch([{ type: "ratelimit", name: "MAIN_LIMITER", namespace_id: "1001", simple: { limit: "60", period: 60 } }]);
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect([res.results[0]?.action, res.results[0]?.detail]).toEqual([
      "error",
      "worker script · GET /accounts/{account_id}/workers/scripts/{script_name}/settings: unexpected response shape at bindings.0.simple (expected number)",
    ]);
  });

  it("earns in-sync from a read of the deployed Worker's settings", async () => {
    const sent: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (input, init) => {
      sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
      if (new URL(String(input)).pathname.endsWith("/workers/scripts")) return enveloped([]);
      return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: { bindings: [{ type: "ratelimit", name: "MAIN_LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } }] },
      });
    };
    const res = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect([res.results[0]?.action, sent]).toEqual([
      "in-sync",
      ["GET /client/v4/accounts/acc/workers/scripts/ratelimit-fixture/settings", "GET /client/v4/accounts/acc/workers/scripts"],
    ]);
  });
});

describe("rateLimitsHandler — ids the account's other Workers hold", () => {
  const own = () => enveloped({ bindings: [limiter("MAIN_LIMITER", "1001")] });
  const holding = (name: string, id: string) => () => enveloped({ bindings: [limiter(name, id)] });
  const syncOver = async (config: Partial<WranglerConfig>, workers: Record<string, () => Response>): Promise<SyncResult[]> => {
    const whole = { name: "ratelimit-fixture", ...config };
    return (await syncBindings(whole, { auth: AUTH, dryRun: true }, [rateLimitsHandler], accountFetch(workers))).results;
  };
  const rowsOver = (workers: Record<string, () => Response>, entries = [MAIN_LIMITER]) => syncOver({ ratelimits: entries }, workers);

  it("refuses an id another Worker holds, naming that Worker, its binding and the id", async () => {
    const rows = await rowsOver({ "ratelimit-fixture": own, "task-forge": holding("RATE_LIMITER", "1001") });
    expect(rows.map((row) => [row.binding, row.action, row.detail])).toEqual([
      [
        "MAIN_LIMITER",
        "refused",
        "namespace_id 1001 is also RATE_LIMITER on Worker task-forge, so they share one count; give this binding an id no other Worker holds",
      ],
    ]);
  });

  it("refuses it before the first deploy, when the Worker itself is not on the account", async () => {
    const rows = await rowsOver({ "task-forge": holding("RATE_LIMITER", "1001") });
    expect(rows.map((row) => [row.action, row.local, row.remote])).toEqual([["refused", true, false]]);
    expect(filterPendingRows(rows)).toHaveLength(1);
  });

  it("names every Worker holding the id, and refuses only the binding that shares one", async () => {
    const rows = await rowsOver({ "ratelimit-fixture": own, one: holding("A", "1001"), two: holding("B", "1001"), three: holding("C", "3003") }, [
      MAIN_LIMITER,
      { ...MAIN_LIMITER, name: "OTHER_LIMITER", namespace_id: "2002" },
    ]);
    expect(rows.map((row) => [row.action, row.detail?.includes("A on Worker one, B on Worker two")])).toEqual([
      ["refused", true],
      ["deploy-pushes", undefined],
    ]);
  });

  it("does not hold the Worker's own ids against it", async () => {
    const rows = await rowsOver({ "ratelimit-fixture": own, "auth-forge": holding("AUTH_LIMITER", "1101") });
    expect(rows.map((row) => row.action)).toEqual(["in-sync"]);
  });

  it("reports a Worker it cannot read as an error, beside the clashes it did find", async () => {
    const rows = await rowsOver({ "ratelimit-fixture": own, locked: () => refusing(403, 10000), "task-forge": holding("RATE_LIMITER", "1001") });
    expect(rows.map((row) => [row.binding, row.remoteName, row.action])).toEqual([
      ["MAIN_LIMITER", undefined, "refused"],
      ["other Workers", "locked", "error"],
    ]);
    expect(rows[1]?.detail).toStartWith("could not read the rate-limit ids of Worker locked, so a shared id would go unseen: auth failed");
  });

  it("skips a Worker deleted since the listing", async () => {
    const rows = await rowsOver({ "ratelimit-fixture": own, gone: () => refusing(404, 10007) });
    expect(rows.map((row) => row.action)).toEqual(["in-sync"]);
  });

  it("reports an error when the account's Workers cannot be listed", async () => {
    const fetchFn: typeof globalThis.fetch = async (input) => (String(input).endsWith("/workers/scripts") ? refusing(403, 10000) : own());
    const config = { name: "ratelimit-fixture", ratelimits: [MAIN_LIMITER] };
    const { results } = await syncBindings(config, { auth: AUTH, dryRun: true }, [rateLimitsHandler], fetchFn);
    expect(results.map((row) => [row.binding, row.action])).toEqual([
      ["MAIN_LIMITER", "in-sync"],
      ["other Workers", "error"],
    ]);
  });

  it("reads every other Worker, a few at a time", async () => {
    let [open, most, reads] = [0, 0, 0];
    const names = Array.from({ length: 23 }, (_, i) => `worker-${i}`);
    const answers = accountFetch(Object.fromEntries(names.map((name) => [name, holding("L", name === "worker-22" ? "1001" : "9999")])));
    const fetchFn: typeof globalThis.fetch = async (input, init) => {
      open += 1;
      reads += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return answers(input, init);
    };
    const { results } = await rateLimitsHandler.reconcile([MAIN_LIMITER], makeCtx({ fetch: fetchFn }));
    expect({ actions: results.map((row) => row.action), reads, most }).toEqual({ actions: ["refused"], reads: 25, most: 6 });
  });

  const inStaging = { env: { staging: { ratelimits: [{ ...MAIN_LIMITER, namespace_id: "2002" }] } } };

  it("refuses an id a deployed environment declares that another Worker holds, naming the environment", async () => {
    const rows = await syncOver(inStaging, { "task-forge": holding("RATE_LIMITER", "2002") });
    expect(rows.map((row) => [row.binding, row.action, row.detail?.includes("RATE_LIMITER on Worker task-forge")])).toEqual([
      ["env.staging.MAIN_LIMITER", "refused", true],
    ]);
  });

  it("does not hold an environment's own Worker against it, whether its name is derived or stated", async () => {
    const derived = { "ratelimit-fixture-staging": holding("MAIN_LIMITER", "2002") };
    const named = { env: { staging: { ...inStaging.env.staging, name: "elsewhere" } } };
    expect([await syncOver(inStaging, derived), await syncOver(named, { elsewhere: holding("MAIN_LIMITER", "2002") })]).toEqual([[], []]);
  });

  it("refuses the top level's id where the app's own deployed staging Worker holds it", async () => {
    const rows = await syncOver({ ratelimits: [MAIN_LIMITER] }, { "ratelimit-fixture-staging": holding("MAIN_LIMITER", "1001") });
    expect(rows.map((row) => [row.binding, row.action])).toEqual([["MAIN_LIMITER", "refused"]]);
  });

  it("asks nothing about the local `dev` and `test` environments, which never deploy", async () => {
    const limits = { ratelimits: [MAIN_LIMITER] };
    expect(await syncOver({ env: { dev: limits, test: limits } }, { "task-forge": holding("RATE_LIMITER", "1001") })).toEqual([]);
  });

  it("reports an unreadable Worker once, with or without rate limiters at the top level", async () => {
    const workers = { "ratelimit-fixture": own, locked: () => refusing(403, 10000) };
    const errors = async (config: Partial<WranglerConfig>) => (await syncOver(config, workers)).filter((row) => row.action === "error").length;
    expect([await errors(inStaging), await errors({ ratelimits: [MAIN_LIMITER], ...inStaging })]).toEqual([1, 1]);
  });

  it("names another unreadable Worker beside the app's own, when neither one's settings can be read", async () => {
    const workers = { "ratelimit-fixture": () => refusing(403, 10000), locked: () => refusing(403, 10000) };
    const rows = await syncOver({ ratelimits: [MAIN_LIMITER], ...inStaging }, workers);
    expect(rows.map((row) => [row.binding, row.remoteName, row.action])).toEqual([
      ["MAIN_LIMITER", undefined, "error"],
      ["other Workers", "ratelimit-fixture", "error"],
      ["other Workers", "locked", "error"],
    ]);
  });

  it("reports the app's own unreadable Worker once, where no deployed environment has limiters", async () => {
    const workers = { "ratelimit-fixture": () => refusing(403, 10000), "auth-forge": holding("AUTH_LIMITER", "1101") };
    const rows = await syncOver({ ratelimits: [MAIN_LIMITER] }, workers);
    expect(rows.map((row) => [row.binding, row.action])).toEqual([["MAIN_LIMITER", "error"]]);
  });
});
