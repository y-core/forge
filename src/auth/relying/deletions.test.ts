import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { err, ok } from "../../result/result";
import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { nullLogger } from "../../testing/context";
import { openBunD1 } from "../../testing/d1/bun";
import type { TestD1 } from "../../testing/d1/bun";
import { captureLogs } from "../../testing/logs";
import { checkAuthUserExists, syncAuthDeletions } from "./deletions";
import type { AuthBackChannelBinding, AuthDeletionSyncOptions, AuthUserDeletion } from "./types";

const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";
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

function feed(held: readonly AuthUserDeletion[], pageSize = 2) {
  const asked: number[] = [];
  const state = { down: false };
  const unused = () => Promise.reject(new Error("not called"));
  const binding: AuthBackChannelBinding = {
    async deletions({ after }) {
      asked.push(after);
      if (state.down) return err("unavailable");
      const deletions = held.filter((tombstone) => tombstone.seq > after).slice(0, pageSize);
      return ok({ deletions, cursor: deletions.at(-1)?.seq ?? after, more: deletions.length === pageSize, oldest: held[0]?.seq ?? 0 });
    },
    token: unused,
    resolve: unused,
    revoke: unused,
    userExists: unused,
  };
  return { binding, asked, state };
}

function pullOptions(binding: AuthBackChannelBinding, overrides: Partial<AuthDeletionSyncOptions> = {}): AuthDeletionSyncOptions {
  return { binding, clientId: CLIENT_ID, clientSecret: "s".repeat(43), db, onDeletions: () => {}, now: () => AT, logger: nullLogger, ...overrides };
}

async function cursorRow(): Promise<unknown[]> {
  return d1.rows("SELECT id, last_seq, updated_at FROM auth_deletion_cursor");
}

describe("syncAuthDeletions", () => {
  it("pulls every page from 0, hands each to onDeletions, and keeps the cursor at the last seq", async () => {
    const { binding, asked } = feed(tombstones(5));
    const handed: string[][] = [];
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions: (page) => void handed.push(page.map((one) => one.userId)) }));

    expect({ report, asked, handed, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 5, pages: 3, deletions: 5 },
      asked: [0, 2, 4],
      handed: [["u1", "u2"], ["u3", "u4"], ["u5"]],
      row: [{ id: 1, last_seq: 5, updated_at: AT }],
    });
  });

  it("continues from the stored cursor", async () => {
    const { binding } = feed(tombstones(5));
    await syncAuthDeletions(pullOptions(binding, { maxPages: 1 }));
    const { binding: again, asked } = feed(tombstones(5));
    const report = await syncAuthDeletions(pullOptions(again));

    expect({ report, asked }).toEqual({ report: { status: "caught-up", cursor: 5, pages: 2, deletions: 3 }, asked: [2, 4] });
  });

  it("stops at maxPages and reports more", async () => {
    const { binding } = feed(tombstones(5));
    expect(await syncAuthDeletions(pullOptions(binding, { maxPages: 2 }))).toEqual({ status: "more", cursor: 4, pages: 2, deletions: 4 });
  });

  it("writes no cursor for an empty feed", async () => {
    const { binding } = feed([]);
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, row: await cursorRow() }).toEqual({ report: { status: "caught-up", cursor: 0, pages: 1, deletions: 0 }, row: [] });
  });

  it("advances the cursor only past pages whose onDeletions returned, and hands the failed page over again next run", async () => {
    const logs = captureLogs();
    const { binding } = feed(tombstones(5));
    let calls = 0;
    const onDeletions = () => {
      calls += 1;
      if (calls === 2) throw new Error("rows for ada@example.com locked");
    };
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions, logger: logs.logger }));
    const row = await cursorRow();
    const retried: string[][] = [];
    await syncAuthDeletions(pullOptions(feed(tombstones(5)).binding, { onDeletions: (page) => void retried.push(page.map((one) => one.userId)) }));

    expect({ report, row, retried, logged: logs.records.map((record) => record.data) }).toEqual({
      report: { status: "failed", cursor: 2, pages: 1, deletions: 2, failedAt: "handler" },
      row: [{ id: 1, last_seq: 2, updated_at: AT }],
      retried: [["u3", "u4"], ["u5"]],
      logged: [{ operation: "syncAuthDeletions", failedAt: "handler", cursor: 2, thrown: { type: "Error" } }],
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
    state.down = true;
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, row: await cursorRow() }).toEqual({
      report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "feed" },
      row: [],
    });
  });

  it("never moves a stored cursor backwards", async () => {
    await d1.binding.prepare("INSERT INTO auth_deletion_cursor (id, last_seq, updated_at) VALUES (1, 9, 1)").run();
    const { binding, asked } = feed(tombstones(12));
    const report = await syncAuthDeletions(pullOptions(binding));
    expect({ report, asked, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 12, pages: 2, deletions: 3 },
      asked: [9, 11],
      row: [{ id: 1, last_seq: 12, updated_at: AT }],
    });
  });

  it("fails at gap, handing nothing over, when tombstones past the cursor were purged", async () => {
    const logs = captureLogs();
    const { binding, asked } = feed(tombstones(9).slice(4));
    const handed: (readonly AuthUserDeletion[])[] = [];
    const report = await syncAuthDeletions(pullOptions(binding, { onDeletions: (page) => void handed.push(page), logger: logs.logger }));
    expect({ report, asked, handed, row: await cursorRow(), logged: logs.records.map((record) => record.data) }).toEqual({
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
    const { binding } = feed(tombstones(9).slice(4), 10);
    expect(await syncAuthDeletions(pullOptions(binding))).toEqual({ status: "caught-up", cursor: 9, pages: 1, deletions: 9 - start });
  });

  it("reports a cursor it cannot read without calling the auth host", async () => {
    const { binding, asked } = feed(tombstones(3));
    const broken: D1Client = { ...db, queryOne: async () => ({ ok: false, error: { kind: "unavailable" }, meta: {} }) as never };
    const report = await syncAuthDeletions(pullOptions(binding, { db: broken }));
    expect({ report, asked }).toEqual({ report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "cursor" }, asked: [] });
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
  function asking(userExists: AuthBackChannelBinding["userExists"]) {
    const asked: unknown[] = [];
    const { binding } = feed([]);
    return {
      asked,
      options: {
        binding: { ...binding, userExists: (input: Parameters<typeof userExists>[0]) => (asked.push(input), userExists(input)) },
        clientId: CLIENT_ID,
        clientSecret: "s".repeat(43),
        timeoutMs: 100,
      },
    };
  }

  it("answers the auth host's `exists` as `true` or `false`, asking with the client's credentials", async () => {
    const { options, asked } = asking(async ({ userId }) => ok({ exists: userId === "kept" }));

    expect([await checkAuthUserExists(options, "kept"), await checkAuthUserExists(options, "gone"), asked]).toEqual([
      { ok: true, data: true },
      { ok: true, data: false },
      [
        { clientId: CLIENT_ID, clientSecret: "s".repeat(43), userId: "kept" },
        { clientId: CLIENT_ID, clientSecret: "s".repeat(43), userId: "gone" },
      ],
    ]);
  });

  it("answers an outage, a refusal or an unreadable answer as a failure, never as a user who is gone", async () => {
    const answers: (() => Promise<never>)[] = [
      () => Promise.reject(new Error("binding unavailable")),
      () => new Promise<never>(() => {}),
      () => Promise.resolve(err("unavailable") as never),
      () => Promise.resolve(ok({ exists: "false" }) as never),
    ];
    const reasons: unknown[] = [];
    for (const answer of answers) {
      const checked = await checkAuthUserExists(asking(answer).options, "u1");
      reasons.push(checked.ok ? checked : checked.error.reason);
    }

    expect(reasons).toEqual(["unreachable", "timeout", "refused", "malformed"]);
  });

  it("reconciles a gap as the recovery prescribes: removes only the users the host says are gone, keeps one it could not ask about", async () => {
    const held = tombstones(3).slice(2);
    const { binding } = feed(held);
    const answer = (userId: string): Promise<never> =>
      userId === "unasked"
        ? Promise.reject(new Error("binding unavailable"))
        : (Promise.resolve(ok({ exists: userId === "kept" })) as Promise<never>);
    const options = { ...pullOptions({ ...binding, userExists: ({ userId }) => answer(userId) }), timeoutMs: 100 };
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
