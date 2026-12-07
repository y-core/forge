import { describe, expect, it } from "bun:test";

import { ok } from "../../../../result/result";
import { createWorkerScriptListing, listWorkerScripts } from "./scripts";
import type { HandlerContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function counting(answer: () => Response): { fetch: typeof globalThis.fetch; paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    fetch: async (input) => {
      paths.push(new URL(String(input)).pathname);
      return answer();
    },
  };
}

const listed = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });
const ctx = (overrides: Partial<HandlerContext> = {}): HandlerContext => ({
  auth: AUTH,
  scriptName: "shop",
  prefix: "",
  dryRun: true,
  fetch: globalThis.fetch,
  ...overrides,
});

describe("createWorkerScriptListing()", () => {
  it("sends one request however many times it is read, and answers each read with its scripts", async () => {
    const { fetch, paths } = counting(() => listed([{ id: "shop", tag: "t1" }]));
    const listing = createWorkerScriptListing(AUTH, fetch);
    const reads = await Promise.all([listing(), listing(), listing()]);
    expect([paths, reads.map((read) => (read.ok ? read.data : read.error))]).toEqual([
      ["/client/v4/accounts/acc/workers/scripts"],
      Array.from({ length: 3 }, () => [{ id: "shop", tag: "t1" }]),
    ]);
  });

  it("answers every read with the first request's failure rather than sending another", async () => {
    const { fetch, paths } = counting(() =>
      Response.json({ success: false, errors: [{ code: 10000, message: "denied" }], messages: [] }, { status: 403 }),
    );
    const listing = createWorkerScriptListing(AUTH, fetch);
    const reads = [await listing(), await listing()];
    expect([paths.length, reads.map((read) => read.ok)]).toEqual([1, [false, false]]);
  });
});

describe("listWorkerScripts()", () => {
  it("reads through the run's listing when the context has one, and sends no request", async () => {
    const { fetch, paths } = counting(() => listed([]));
    const read = await listWorkerScripts(ctx({ fetch, workerScripts: async () => ok([{ id: "billing", tag: "t2" }]) }));
    expect([paths, read.ok && read.data]).toEqual([[], [{ id: "billing", tag: "t2" }]]);
  });

  it("lists the account's scripts itself when the context has no listing", async () => {
    const { fetch, paths } = counting(() => listed([{ id: "shop", tag: "t1" }]));
    const read = await listWorkerScripts(ctx({ fetch }));
    expect([paths, read.ok && read.data]).toEqual([["/client/v4/accounts/acc/workers/scripts"], [{ id: "shop", tag: "t1" }]]);
  });
});
