import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ok } from "../../result/result";
import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { createFakeAuthBackChannel } from "../../testing/back-channel";
import { nullLogger } from "../../testing/context";
import { openBunD1 } from "../../testing/d1/bun";
import type { TestD1 } from "../../testing/d1/bun";
import { captureLogs } from "../../testing/logs";
import type { FakeAuthBackChannel } from "../../testing/types";
import { checkAuthUserExists, markAuthDeletionGapReconciled, syncAuthDeletions } from "./deletions";
import { CLIENT_ID, fixedClientSecret } from "./relying.fixture";
import type { AuthBackChannelBinding, AuthDeletionSyncOptions, AuthUserDeletion } from "./types";

const AT = 1_765_000_000_000;

let root: string;
let d1: TestD1;
let db: D1Client;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-relying-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth_relying.sql"), readFileSync(new URL("./schema.sql", import.meta.url)));
  d1 = await openBunD1({ root, migrations: "migrations" });
  db = createD1Client(d1.binding, { logger: nullLogger });
});

afterAll(async () => {
  await d1.dispose();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => d1.reset());

function tombstones(count: number): AuthUserDeletion[] {
  return Array.from({ length: count }, (_, index) => ({ seq: index + 1, userId: `u${index + 1}`, deletedAt: AT + index }));
}

function userIds(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) => `u${from + index}`);
}

function feed(held: readonly AuthUserDeletion[], accounts: readonly string[] = []) {
  const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: fixedClientSecret, tombstones: held, accounts });
  const asked = () => fake.calls.flatMap((call) => (call.method === "deletions" ? [call.input.after] : []));
  return { binding: fake.binding, state: fake.state, calls: fake.calls, asked };
}

function pullOptions(binding: AuthBackChannelBinding, overrides: Partial<AuthDeletionSyncOptions> = {}): AuthDeletionSyncOptions {
  return {
    binding,
    clientId: CLIENT_ID,
    clientSecret: fixedClientSecret,
    db,
    onDeletions: () => {},
    now: () => AT,
    logger: nullLogger,
    ...overrides,
  };
}

async function cursorRow(): Promise<unknown[]> {
  return d1.rows("SELECT id, last_seq, updated_at FROM auth_deletion_cursor");
}

describe("syncAuthDeletions", () => {
  it("pulls every page from 0, hands each to onDeletions, and keeps the cursor at the last seq", async () => {
    const { binding, asked } = feed(tombstones(101));
    const handed: string[][] = [];
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions: (page) => void handed.push(page.map((one) => one.userId)) }));

    expect({ report, asked: asked(), handed, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 101, pages: 3, deletions: 101 },
      asked: [0, 50, 100],
      handed: [userIds(1, 50), userIds(51, 100), ["u101"]],
      row: [{ id: 1, last_seq: 101, updated_at: AT }],
    });
  });

  it("continues from the stored cursor", async () => {
    const { binding } = feed(tombstones(101));
    await syncAuthDeletions(pullOptions(binding, { maxPages: 1 }));
    const { binding: again, asked } = feed(tombstones(101));
    const report = await syncAuthDeletions(pullOptions(again));

    expect({ report, asked: asked() }).toEqual({ report: { status: "caught-up", cursor: 101, pages: 2, deletions: 51 }, asked: [50, 100] });
  });

  it("stops at maxPages and reports more", async () => {
    const { binding } = feed(tombstones(101));
    expect(await syncAuthDeletions(pullOptions(binding, { maxPages: 2 }))).toEqual({ status: "more", cursor: 100, pages: 2, deletions: 100 });
  });

  it("writes no cursor for an empty feed", async () => {
    const { binding } = feed([]);
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, row: await cursorRow() }).toEqual({ report: { status: "caught-up", cursor: 0, pages: 1, deletions: 0 }, row: [] });
  });

  it("advances the cursor only past pages whose onDeletions returned, and hands the failed page over again next run", async () => {
    const logs = captureLogs();
    const { binding } = feed(tombstones(101));
    let calls = 0;
    const onDeletions = () => {
      calls += 1;
      if (calls === 2) throw new Error("rows for ada@example.com locked");
    };
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions, logger: logs.logger }));
    const row = await cursorRow();
    const retried: string[][] = [];
    await syncAuthDeletions(
      pullOptions(feed(tombstones(101)).binding, { onDeletions: (page) => void retried.push(page.map((one) => one.userId)) }),
    );

    expect({ report, row, retried, logged: logs.records.map((record) => record.data) }).toEqual({
      report: { status: "failed", cursor: 50, pages: 1, deletions: 50, failedAt: "handler" },
      row: [{ id: 1, last_seq: 50, updated_at: AT }],
      retried: [userIds(51, 100), ["u101"]],
      logged: [{ operation: "syncAuthDeletions", failedAt: "handler", cursor: 50, thrown: { type: "Error" } }],
    });
  });

  it("moves no cursor when an async onDeletions rejects", async () => {
    const { binding } = feed(tombstones(2));
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions: async () => Promise.reject(new TypeError("down")) }));
    expect({ report, row: await cursorRow() }).toEqual({
      report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "handler" },
      row: [],
    });
  });

  it("reports a feed failure without moving the cursor", async () => {
    const { binding, state } = feed(tombstones(3));
    state.faults.deletions = "unavailable";
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, row: await cursorRow() }).toEqual({
      report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "feed" },
      row: [],
    });
  });

  it("never moves a stored cursor backwards", async () => {
    await d1.binding.prepare("INSERT INTO auth_deletion_cursor (id, last_seq, updated_at) VALUES (1, 9, 1)").run();
    const { binding, asked } = feed(tombstones(60));
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, asked: asked(), row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 60, pages: 2, deletions: 51 },
      asked: [9, 59],
      row: [{ id: 1, last_seq: 60, updated_at: AT }],
    });
  });

  it("fails at gap, handing nothing over, when tombstones past the cursor were purged", async () => {
    const logs = captureLogs();
    const { binding, asked } = feed(tombstones(9).slice(4));
    const handed: (readonly AuthUserDeletion[])[] = [];
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions: (page) => void handed.push(page), logger: logs.logger }));
    expect({ report, asked: asked(), handed, row: await cursorRow(), logged: logs.records.map((record) => record.data) }).toEqual({
      report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "gap", oldest: 5 },
      asked: [0],
      handed: [],
      row: [],
      logged: [{ operation: "syncAuthDeletions", failedAt: "gap", cursor: 0, oldest: 5 }],
    });
  });

  it.each([
    ["just below", 4],
    ["at", 5],
    ["past", 7],
  ])("pages as before from a cursor %s the oldest kept tombstone", async (_label, start) => {
    await d1.binding.prepare("INSERT INTO auth_deletion_cursor (id, last_seq, updated_at) VALUES (1, ?, 1)").bind(start).run();
    const { binding } = feed(tombstones(9).slice(4));
    expect(await syncAuthDeletions(pullOptions(binding))).toEqual({ status: "caught-up", cursor: 9, pages: 1, deletions: 9 - start });
  });

  it("reports a cursor it cannot read without calling the auth host", async () => {
    const { binding, asked } = feed(tombstones(3));
    const broken: D1Client = { ...db, queryOne: async () => ({ ok: false, error: { kind: "unavailable" }, meta: {} }) as never };
    const report = await syncAuthDeletions(pullOptions(binding, { db: broken }));
    expect({ report, asked: asked() }).toEqual({ report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "cursor" }, asked: [] });
  });

  it("reports a cursor it cannot write, after onDeletions ran", async () => {
    const { binding } = feed(tombstones(3));
    const broken: D1Client = { ...db, execute: async () => ({ ok: false, error: { kind: "unavailable" }, meta: {} }) as never };
    const report = await syncAuthDeletions(pullOptions(binding, { db: broken }));
    expect(report).toEqual({ status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "advance" });
  });

  it.each([
    ["a maxPages of 0", { maxPages: 0 }, /maxPages is 0, below/],
    ["a maxPages past its ceiling", { maxPages: 1_001 }, /maxPages is 1001, above/],
    ["a client slug in place of its UUID", { clientId: "notes" }, /`clientId` must be/],
  ])("throws on %s", async (_label, overrides, message) => {
    await expect(syncAuthDeletions(pullOptions(feed([]).binding, overrides))).rejects.toThrow(message);
  });
});

describe("checkAuthUserExists", () => {
  function existsOptions(binding: AuthBackChannelBinding) {
    return { binding, clientId: CLIENT_ID, clientSecret: fixedClientSecret, timeoutMs: 100 };
  }

  it("answers the auth host's `exists` as `true` or `false`, asking with the client's credentials", async () => {
    const { binding, calls } = feed([], ["kept"]);
    const options = existsOptions(binding);

    expect([await checkAuthUserExists(options, "kept"), await checkAuthUserExists(options, "gone"), calls.map((call) => call.input)]).toEqual([
      { ok: true, data: true },
      { ok: true, data: false },
      [
        { clientId: CLIENT_ID, clientSecret: fixedClientSecret, userId: "kept" },
        { clientId: CLIENT_ID, clientSecret: fixedClientSecret, userId: "gone" },
      ],
    ]);
  });

  it("answers an outage, a refusal or an unreadable answer as a failure, never as a user who is gone", async () => {
    const hosts: ((fake: Pick<FakeAuthBackChannel, "binding" | "state">) => AuthBackChannelBinding)[] = [
      ({ binding }) => ({ ...binding, userExists: () => Promise.reject(new Error("binding unavailable")) }),
      ({ binding, state }) => ((state.faults.userExists = "hang"), binding),
      ({ binding, state }) => ((state.faults.userExists = "unavailable"), binding),
      ({ binding }) => ({ ...binding, userExists: () => Promise.resolve(ok({ exists: "false" }) as never) }),
    ];
    const reasons: unknown[] = [];
    for (const host of hosts) {
      const checked = await checkAuthUserExists(existsOptions(host(feed([], ["u1"]))), "u1");
      reasons.push(checked.ok ? checked : checked.error.reason);
    }

    expect(reasons).toEqual(["unreachable", "timeout", "refused", "malformed"]);
  });

  it("reconciles a gap as the recovery prescribes: removes only the users the host says are gone, keeps one it could not ask about", async () => {
    const held = tombstones(3).slice(2);
    const { binding } = feed(held, ["kept"]);
    const userExists: AuthBackChannelBinding["userExists"] = (input) =>
      input.userId === "unasked" ? Promise.reject(new Error("binding unavailable")) : binding.userExists(input);
    const options = { ...pullOptions({ ...binding, userExists }), timeoutMs: 100 };
    const report = await syncAuthDeletions(options);
    const verdicts = await Promise.all(
      ["kept", "gone", "unasked"].map(async (userId) => [userId, await checkAuthUserExists(options, userId)] as const),
    );

    expect({
      failedAt: report.failedAt,
      oldest: report.oldest,
      removed: verdicts.filter(([, checked]) => checked.ok && !checked.data).map(([userId]) => userId),
      undecided: verdicts.filter(([, checked]) => !checked.ok).map(([userId]) => userId),
    }).toEqual({ failedAt: "gap", oldest: 3, removed: ["gone"], undecided: ["unasked"] });
  });
});

describe("markAuthDeletionGapReconciled", () => {
  it("moves the cursor to oldest - 1 only forward, answering whether it moved", async () => {
    const steps: [number, number][] = [
      [10, AT],
      [10, AT + 1],
      [5, AT + 2],
      [20, AT + 3],
    ];
    const seen: unknown[] = [];
    for (const [oldest, at] of steps) seen.push([await markAuthDeletionGapReconciled(db, oldest, at), await cursorRow()]);

    expect(seen).toEqual([
      [ok(true), [{ id: 1, last_seq: 9, updated_at: AT }]],
      [ok(false), [{ id: 1, last_seq: 9, updated_at: AT }]],
      [ok(false), [{ id: 1, last_seq: 9, updated_at: AT }]],
      [ok(true), [{ id: 1, last_seq: 19, updated_at: AT + 3 }]],
    ]);
  });

  it("stamps the move with the current time when no time is given", async () => {
    const before = Date.now();
    await markAuthDeletionGapReconciled(db, 10);
    const [row] = (await cursorRow()) as { updated_at: number }[];

    expect((row?.updated_at ?? 0) >= before && (row?.updated_at ?? 0) <= Date.now()).toBe(true);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])("refuses an oldest of %p as invalid, writing no row", async (oldest) => {
    const marked = await markAuthDeletionGapReconciled(db, oldest, AT);

    expect([marked.ok ? marked : marked.error.code, await cursorRow()]).toEqual(["invalid", []]);
  });

  it("answers a cursor it cannot write as unavailable, carrying the database's error, without throwing", async () => {
    const broken: D1Client = { ...db, execute: async () => ({ ok: false, error: { kind: "unavailable" }, meta: {} }) as never };
    const marked = await markAuthDeletionGapReconciled(broken, 10, AT);

    expect(marked.ok ? marked : [marked.error.code, marked.error.cause]).toEqual(["unavailable", { kind: "unavailable" }]);
  });

  it("lets the next sync catch up from oldest after a gap", async () => {
    const { binding } = feed(tombstones(9).slice(4));
    const gapped = await syncAuthDeletions(pullOptions(binding));
    const marked = await markAuthDeletionGapReconciled(db, gapped.oldest ?? 0, AT);
    const resumed = await syncAuthDeletions(pullOptions(binding));

    expect([gapped.failedAt, marked, resumed]).toEqual(["gap", ok(true), { status: "caught-up", cursor: 9, pages: 1, deletions: 5 }]);
  });
});
