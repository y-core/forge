import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { createCfClient } from "../api/client";
import { createSyncLifecycleCommand, describeLifecycle, resolveLifecycleBucket, syncLifecycle } from "./commands";
import { desiredLifecycleRule } from "./plan";
import type { R2LifecycleRule } from "./types";

const URL_OF = "https://api.cloudflare.com/client/v4/accounts/acct/r2/buckets/app-backups/lifecycle";
const RETENTION = { prefix: "d1-backups/", expireAfterDays: 90, infrequentAccessAfterDays: 30 };
const FOREIGN: R2LifecycleRule = {
  id: "media-tmp",
  enabled: true,
  conditions: { prefix: "tmp/", suffix: ".part" },
  abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 86_400 } },
  futureField: { nested: [1, "two"] },
};

function fake(rules: readonly unknown[]) {
  const calls: { method: string; body: unknown }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe(URL_OF);
    calls.push({ method: init?.method ?? "GET", body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
    return Response.json({ success: true, errors: [], messages: [], result: init?.method === "PUT" ? {} : { rules } });
  }) as typeof globalThis.fetch;
  return { client: createCfClient({ apiToken: "tok" }, fetchFn), calls };
}

describe("syncLifecycle()", () => {
  it("reads and plans without writing unless --commit asks", async () => {
    const { client, calls } = fake([FOREIGN]);
    const { plan, written } = await syncLifecycle(client, "acct", "app-backups", RETENTION, false);
    expect([plan.action, written, calls.map((call) => call.method)]).toEqual(["would-create", false, ["GET"]]);
  });

  it("writes the whole rule list back on --commit, the foreign rule's unknown fields kept byte for byte", async () => {
    const { client, calls } = fake([FOREIGN]);
    const { written } = await syncLifecycle(client, "acct", "app-backups", RETENTION, true);
    expect([written, calls[1]]).toEqual([true, { method: "PUT", body: { rules: [FOREIGN, desiredLifecycleRule(RETENTION)] } }]);
  });

  it.each([
    { answer: "an expiry with no condition", rules: [{ ...FOREIGN, deleteObjectsTransition: {} }] },
    { answer: "a storage-class move with no condition", rules: [{ ...FOREIGN, storageClassTransitions: [{ storageClass: "InfrequentAccess" }] }] },
  ])("refuses $answer, writing nothing", async ({ rules }) => {
    const { client, calls } = fake(rules);
    await expect(syncLifecycle(client, "acct", "app-backups", RETENTION, true)).rejects.toThrow("unexpected response shape");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("fails, rather than reporting the rule as written, when the PUT is refused", async () => {
    const fetchFn = (async (_input: string | URL | Request, init?: RequestInit) =>
      init?.method === "PUT"
        ? Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, { status: 403 })
        : Response.json({ success: true, errors: [], messages: [], result: { rules: [] } })) as typeof globalThis.fetch;
    const client = createCfClient({ apiToken: "tok" }, fetchFn);
    await expect(syncLifecycle(client, "acct", "app-backups", RETENTION, true)).rejects.toThrow(
      "writing app-backups's lifecycle rules failed: Authentication error",
    );
  });

  it("writes nothing when forge's rule is already in place", async () => {
    const { client, calls } = fake([desiredLifecycleRule(RETENTION)]);
    expect((await syncLifecycle(client, "acct", "app-backups", RETENTION, true)).written).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe("resolveLifecycleBucket()", () => {
  it("maps a binding to its bucket and takes anything else as a bucket name", () => {
    const buckets = [{ binding: "BACKUPS", bucket_name: "app-backups" }];
    expect([resolveLifecycleBucket(buckets, "BACKUPS"), resolveLifecycleBucket(buckets, "other"), resolveLifecycleBucket(undefined, "x")]).toEqual([
      { name: "app-backups" },
      { name: "other" },
      { name: "x" },
    ]);
  });

  it("carries the declared jurisdiction, and refuses a bucket name two jurisdictions share unless the binding is named", () => {
    const buckets = [
      { binding: "A", bucket_name: "data", jurisdiction: "eu" },
      { binding: "B", bucket_name: "data" },
    ];
    expect([resolveLifecycleBucket(buckets, "A"), resolveLifecycleBucket(buckets, "B")]).toEqual([
      { name: "data", jurisdiction: "eu" },
      { name: "data" },
    ]);
    const same = [
      { binding: "A", bucket_name: "data", jurisdiction: "default" },
      { binding: "B", bucket_name: "data" },
    ];
    expect(resolveLifecycleBucket(same, "data")).toEqual({ name: "data" });
    expect(() => resolveLifecycleBucket(buckets, "data")).toThrow(
      "A and B declare a bucket named data in different jurisdictions; name the binding with --bucket",
    );
  });
});

describe("describeLifecycle()", () => {
  it("shows the rule as it is and as wanted, and says --commit writes it", () => {
    const rule = desiredLifecycleRule(RETENTION);
    expect(describeLifecycle({ bucket: "app-backups", rule, before: null, rules: [rule], action: "would-create" }, false)).toEqual([
      "would-create — app-backups: rule forge-d1-backups on d1-backups/",
      "  now:    none",
      "  wanted: Infrequent Access after 30 days, expire after 90 days",
      "  read-only; --commit writes the bucket's lifecycle rules, every other rule kept",
    ]);
  });

  it("describes a dashboard-set Date condition by its date, never as NaN days", () => {
    const rule = desiredLifecycleRule(RETENTION);
    const before: R2LifecycleRule = {
      ...rule,
      deleteObjectsTransition: { condition: { type: "Date", date: "2027-01-01T00:00:00Z" } },
      storageClassTransitions: [{ condition: { type: "Date", date: "2026-12-31T00:00:00Z" }, storageClass: "InfrequentAccess" }],
    };
    const [, now] = describeLifecycle({ bucket: "app-backups", rule, before, rules: [rule], action: "would-update" }, false);
    expect(now).toBe("  now:    Infrequent Access on 2026-12-31T00:00:00Z, expire on 2027-01-01T00:00:00Z");
  });
});

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

class ExitSignal extends Error {}

const CREDENTIAL_NAMES = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "IS_SANDBOX"] as const;

async function runLifecycle(
  argv: readonly string[],
  env: Partial<Record<(typeof CREDENTIAL_NAMES)[number], string>>,
  stated: object = {},
): Promise<{ exits: number[]; err: string[]; requests: { url: string; authorization: string | null }[]; jurisdictions: (string | null)[] }> {
  const dir = mkdtempSync(join(tmpdir(), "forge-lifecycle-"));
  roots.push(dir);
  const config = join(dir, "wrangler.jsonc");
  writeFileSync(config, JSON.stringify({ name: "app", r2_buckets: [{ binding: "BACKUPS", bucket_name: "app-backups" }], ...stated }), "utf-8");
  const saved = { fetch: globalThis.fetch, env: CREDENTIAL_NAMES.map((name) => process.env[name]) };
  const requests: { url: string; authorization: string | null }[] = [];
  const jurisdictions: (string | null)[] = [];
  for (const name of CREDENTIAL_NAMES) delete process.env[name];
  Object.assign(process.env, env);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
    jurisdictions.push(new Headers(init?.headers).get("cf-r2-jurisdiction"));
    return Response.json({ success: true, errors: [], messages: [], result: { rules: [] } });
  }) as typeof globalThis.fetch;
  const exits: number[] = [];
  const err: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: () => {},
    stderr: (message) => {
      if (!exited) err.push(message);
    },
    exit: (code) => {
      if (!exited) exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(
      createSyncLifecycleCommand(),
      ["-c", config, ...(argv.includes("--bucket") ? [] : ["--bucket", "BACKUPS"]), "--expire-days", "90", ...argv],
      io,
    );
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [index, name] of CREDENTIAL_NAMES.entries()) {
      const value = saved.env[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  return { exits, err, requests, jurisdictions };
}

describe("forge cf sync lifecycle — credentials from the environment alone", () => {
  const CREDENTIALS = { CLOUDFLARE_ACCOUNT_ID: "env-acct", CLOUDFLARE_API_TOKEN: "env-tok" };

  it("authenticates from CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN", async () => {
    const { exits, requests } = await runLifecycle([], CREDENTIALS);
    expect([exits, requests]).toEqual([
      [],
      [{ url: "https://api.cloudflare.com/client/v4/accounts/env-acct/r2/buckets/app-backups/lifecycle", authorization: "Bearer env-tok" }],
    ]);
  });

  it("addresses the config's account_id over CLOUDFLARE_ACCOUNT_ID", async () => {
    const { exits, requests } = await runLifecycle([], CREDENTIALS, { account_id: "cfg-acct" });
    expect([exits, requests]).toEqual([
      [],
      [{ url: "https://api.cloudflare.com/client/v4/accounts/cfg-acct/r2/buckets/app-backups/lifecycle", authorization: "Bearer env-tok" }],
    ]);
  });

  it.each([
    ["BACKUPS", "eu"],
    ["held-data", "eu"],
    ["BACKUPS", "atlantis"],
    ["held-data", "atlantis"],
  ])("reads and writes the rules of %s in %s, the jurisdiction its binding declares", async (name, jurisdiction) => {
    const stated = { r2_buckets: [{ binding: "BACKUPS", bucket_name: "held-data", jurisdiction }] };
    const { exits, requests, jurisdictions } = await runLifecycle(["--bucket", name, "--commit"], CREDENTIALS, stated);
    const url = "https://api.cloudflare.com/client/v4/accounts/env-acct/r2/buckets/held-data/lifecycle";
    expect([exits, requests.map((request) => request.url), jurisdictions]).toEqual([[], [url, url], [jurisdiction, jurisdiction]]);
  });

  it("names no jurisdiction when the binding declares none", async () => {
    const { jurisdictions } = await runLifecycle([], CREDENTIALS);
    expect(jurisdictions).toEqual([null]);
  });

  it("refuses before any request when CLOUDFLARE_API_TOKEN is unset, naming the R2 scope", async () => {
    const { exits, err, requests } = await runLifecycle([], {});
    expect([exits, err, requests]).toEqual([
      [1],
      [
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers R2 Storage → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
      ],
      [],
    ]);
  });

  it("refuses an expiry's --commit in a workspace before any request", async () => {
    const { exits, err, requests } = await runLifecycle(["--commit"], { ...CREDENTIALS, IS_SANDBOX: "1" });
    expect([exits, err, requests]).toEqual([
      [1],
      [
        "Error: an expiry deletes the objects it covers, which is done on the host, never in a workspace (IS_SANDBOX=1); nothing was sent: run it there",
      ],
      [],
    ]);
  });

  it("plans an expiry in a workspace, writing nothing", async () => {
    const { exits, requests } = await runLifecycle([], { ...CREDENTIALS, IS_SANDBOX: "1" });
    expect([exits, requests.length]).toEqual([[], 1]);
  });

  for (const flag of ["--account-id", "--api-token"]) {
    it(`refuses ${flag} as an unknown flag before any request, quoting no value`, async () => {
      const { exits, err, requests } = await runLifecycle([flag, "flag-value"], CREDENTIALS);
      expect([exits, err, requests]).toEqual([[1], [`Error: Unknown flag: ${flag}.`], []]);
    });
  }
});
