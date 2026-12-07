import { describe, expect, it } from "bun:test";

import type { CfApiError } from "../../api/types";
import { CfApiClientError } from "../../api/types";
import { createFailureRows, describeStaleId } from "./rows";
import type { HandlerContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

const WORKER_CTX: HandlerContext = {
  auth: AUTH,
  scriptName: "my-worker",
  prefix: "",
  dryRun: false,
  fetch: () => Promise.reject(new Error("createFailureRows must not make a request")),
};

const cf = (...codes: number[]): CfApiError[] => codes.map((code) => ({ code, message: `upstream ${code}` }));

describe("describeStaleId", () => {
  it("names the id the account does not have", () => {
    expect(describeStaleId("ns-deleted")).toBe("local id ns-deleted not found on this account");
  });

  it("says nothing when the config named no id", () => {
    expect(describeStaleId(undefined)).toBeUndefined();
  });

  it("says nothing for an empty id, which names nothing to report", () => {
    expect(describeStaleId("")).toBeUndefined();
  });
});

describe("createFailureRows", () => {
  it("names an account-level list's surface, not the Worker script, on a not-found", () => {
    const error = new CfApiClientError("api", "Could not route", { statusCode: 404, cfErrors: cf(7003) });
    const [row] = createFailureRows("hyperdrive", [{ binding: "DB", remoteName: "cfg-1" }], error, WORKER_CTX, { surface: "Hyperdrive" });
    expect(row?.detail).toBe("Hyperdrive · not found on this account");
    expect(row?.detail).not.toContain("my-worker");
  });

  it("prefixes any other failure on an account-level list with that list's surface", () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500, cfErrors: cf(10000) });
    expect(createFailureRows("r2_buckets", [{ binding: "B" }], error, WORKER_CTX, { surface: "R2 Buckets" })[0]?.detail).toStartWith(
      "R2 Buckets · ",
    );
  });

  it("marks a missing target unavailable rather than an error", () => {
    const error = new CfApiClientError("api", "Could not route", { statusCode: 404, cfErrors: cf(7003) });
    expect(createFailureRows("kv_namespaces", [{ binding: "CACHE" }], error, WORKER_CTX)).toEqual([
      {
        resourceType: "kv_namespaces",
        binding: "CACHE",
        remoteName: undefined,
        action: "unavailable",
        detail: "worker script · worker script not found: my-worker",
      },
    ]);
  });

  it("marks a rejected token an error, which is the action a missing target must not share", () => {
    const error = new CfApiClientError("api", "Authentication error", { statusCode: 403, cfErrors: cf(10000) });
    expect(createFailureRows("d1_databases", [{ binding: "DB" }], error, WORKER_CTX)).toEqual([
      {
        resourceType: "d1_databases",
        binding: "DB",
        remoteName: undefined,
        action: "error",
        detail:
          'worker script · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers Scripts" (Read to report, Edit to change) · code 10000',
      },
    ]);
  });

  it("carries the remote name each identity supplied", () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500 });
    expect(createFailureRows("queues", [{ binding: "JOBS", remoteName: "proj-jobs" }], error, WORKER_CTX)).toEqual([
      { resourceType: "queues", binding: "JOBS", remoteName: "proj-jobs", action: "error", detail: "worker script · boom" },
    ]);
  });

  it("emits one row per identity, all sharing the one classification", () => {
    const error = new CfApiClientError("api", "boom", { statusCode: 500 });
    const rows = createFailureRows("secrets", [{ binding: "A" }, { binding: "B" }, { binding: "C" }], error, WORKER_CTX);
    expect(rows.map((r) => [r.binding, r.action])).toEqual([
      ["A", "error"],
      ["B", "error"],
      ["C", "error"],
    ]);
  });

  it("emits nothing for an empty identity list", () => {
    expect(createFailureRows("vars", [], new CfApiClientError("api", "boom"), WORKER_CTX)).toEqual([]);
  });

  it("withholds the upstream message when the failed request carried a secret", () => {
    const error = new CfApiClientError("api", "value secret=hunter2 is not permitted", { statusCode: 400, cfErrors: cf(1234) });
    expect(createFailureRows("secrets", [{ binding: "TOKEN" }], error, WORKER_CTX, { redactMessage: true })[0]?.detail).toBe(
      "worker script · request failed — Cloudflare error 1234 — HTTP 400 (message withheld: it can echo the request body)",
    );
  });

  it("quotes the upstream message when redaction was not asked for", () => {
    const error = new CfApiClientError("api", "Invalid binding name", { statusCode: 400, cfErrors: cf(1234) });
    expect(createFailureRows("secrets", [{ binding: "TOKEN" }], error, WORKER_CTX)[0]?.detail).toBe("worker script · Invalid binding name");
  });

  describe("a read the token may lack the permission for", () => {
    const HYPERDRIVE = { name: "Hyperdrive", grants: "Read to report" };

    it("reads a refused token as unavailable, naming the permission, when asked to", () => {
      const error = new CfApiClientError("api", "Authentication error", { statusCode: 403, cfErrors: cf(10000) });
      const [row] = createFailureRows("hyperdrive", [{ binding: "HD" }], error, WORKER_CTX, { permission: HYPERDRIVE, authUnavailable: true });
      expect(row?.action).toBe("unavailable");
      expect(row?.detail).toContain('lacks "Hyperdrive" (Read to report)');
    });

    it("keeps a refused token an error when only the permission is named", () => {
      const error = new CfApiClientError("api", "Authentication error", { statusCode: 403, cfErrors: cf(10000) });
      const [row] = createFailureRows("hyperdrive", [{ binding: "HD" }], error, WORKER_CTX, { permission: HYPERDRIVE });
      expect(row?.action).toBe("error");
      expect(row?.detail).toContain('lacks "Hyperdrive"');
    });

    it("keeps a server failure an error, since only an auth failure turns unavailable", () => {
      const error = new CfApiClientError("api", "Internal error", { statusCode: 500, cfErrors: cf(1) });
      expect(createFailureRows("hyperdrive", [{ binding: "HD" }], error, WORKER_CTX, { authUnavailable: true })[0]?.action).toBe("error");
    });

    it("keeps a missing target unavailable", () => {
      const error = new CfApiClientError("api", "Could not route", { statusCode: 404, cfErrors: cf(7003) });
      expect(createFailureRows("hyperdrive", [{ binding: "HD" }], error, WORKER_CTX, { authUnavailable: true })[0]?.action).toBe("unavailable");
    });
  });
});
