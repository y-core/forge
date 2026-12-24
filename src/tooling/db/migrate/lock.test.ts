import { describe, expect, it } from "bun:test";
import process from "node:process";

import { createFakeDbIo } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import type { DbIo, Home } from "../types";
import { acquireApplyLock, APPLY_LOCK_TTL_MS, APPLY_TAKEOVER_STALE_MS, applyLockPath } from "./lock";

const fixedNow = new Date("2026-09-11T10:00:00Z");

const home: Home = {
  label: "local",
  database: "app-db",
  binding: "DB",
  dir: "/app",
  configPath: "/app/wrangler.jsonc",
  persistTo: "/app/.wrangler/state",
  place: "local",
  env: null,
  databaseId: null,
  auth: null,
  synthesized: false,
};

const LOCK = "/app/.forge/db-apply.lock";
const MUTEX = "/app/.forge/db-apply.lock.takeover";

function swapAfterFirstRead(io: FakeDbIo, fresh: string): void {
  const readText = io.readText;
  let reads = 0;
  io.readText = (p) => {
    const text = readText(p);
    if (p === LOCK && (reads += 1) === 1) io.files.set(LOCK, fresh);
    return text;
  };
}

describe("applyLockPath()", () => {
  it("puts the lock under the home directory, whatever the place", () => {
    expect(applyLockPath(home)).toBe(LOCK);
    const deployed: Home = { ...home, place: "remote", persistTo: null };
    expect(applyLockPath(deployed)).toBe(LOCK);
  });
});

describe("acquireApplyLock()", () => {
  it("writes the holder's pid, start instant and verb, and removes the file on release", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    const release = acquireApplyLock(io, home);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
    release();
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("refuses while a lock younger than the hour is held, naming the file and how to clear it", () => {
    const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - 60_000 });
    const io = createFakeDbIo({ [LOCK]: held }, { now: fixedNow });
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T09:59:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(io.files.get(LOCK)).toBe(held);
  });

  it("names the verb of the run that holds the lock, not of the one that asks", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    acquireApplyLock(io, home, "seed");
    expect(() => acquireApplyLock(io, home, "restore")).toThrow(
      `Another seed holds ${LOCK} (pid ${process.pid}, since 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
  });

  for (const verb of [undefined, 7, true, "", "seed\u001b[2J", "\u001b[2Jseed"]) {
    it(`says another forge db command holds a lock whose verb reads ${JSON.stringify(verb)}`, () => {
      const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - 60_000, verb });
      const io = createFakeDbIo({ [LOCK]: held }, { now: fixedNow });
      expect(() => acquireApplyLock(io, home, "backup")).toThrow(
        `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T09:59:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
      );
    });
  }

  it("prints pid 0 for a lock whose pid is no number, rather than what the file holds", () => {
    const held = JSON.stringify({ pid: "\u001b[2J", startedAt: fixedNow.getTime() - 60_000, verb: "seed" });
    const io = createFakeDbIo({ [LOCK]: held }, { now: fixedNow });
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another seed holds ${LOCK} (pid 0, since 2026-09-11T09:59:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
  });

  it("leaves a later lock of the same process alone when the run it took over releases", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    const release = acquireApplyLock(io, home);
    const later = JSON.stringify({ pid: process.pid, startedAt: fixedNow.getTime() + APPLY_LOCK_TTL_MS + 1 });
    io.files.set(LOCK, later);

    release();
    expect(io.files.get(LOCK)).toBe(later);
  });

  it("leaves another process's lock alone though it started in the same millisecond", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    const release = acquireApplyLock(io, home);
    const rival = JSON.stringify({ pid: process.pid + 1, startedAt: fixedNow.getTime(), verb: "seed" });
    io.files.set(LOCK, rival);

    release();
    expect(io.files.get(LOCK)).toBe(rival);
  });

  it("leaves a successor's lock alone when a taken-over run releases", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    const release = acquireApplyLock(io, home);

    const successor = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() + APPLY_LOCK_TTL_MS + 1 });
    io.files.set(LOCK, successor);

    release();
    expect(io.files.get(LOCK)).toBe(successor);
  });

  it("takes over a lock older than the hour", () => {
    const io = createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }) }, { now: fixedNow });
    acquireApplyLock(io, home);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
  });

  it("takes over a lock exactly an hour old, and holds one a millisecond younger", () => {
    const heldSince = (startedAt: number) => createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 4242, startedAt }) }, { now: fixedNow });
    const hourOld = heldSince(Date.parse("2026-09-11T09:00:00.000Z"));
    acquireApplyLock(hourOld, home);
    expect(JSON.parse(hourOld.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
    expect(() => acquireApplyLock(heldSince(Date.parse("2026-09-11T09:00:00.001Z")), home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T09:00:00.001Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
  });

  // `1e999` parses to Infinity, and a Date holds nothing past 8640000000000000.
  for (const startedAt of ['"yesterday"', "1e999", "null", "8640000000000001", "-8640000000000001"]) {
    it(`dates a lock whose start reads ${startedAt} by its file: held a millisecond short of the hour, taken over at the hour`, () => {
      const text = `{"pid":4242,"startedAt":${startedAt},"verb":"seed"}`;
      const modifiedAt = (instant: string) => {
        const io = createFakeDbIo({ [LOCK]: text }, { now: fixedNow });
        const mtime = io.mtime;
        io.mtime = (p) => (p === LOCK ? Date.parse(instant) : mtime(p));
        return io;
      };
      const young = modifiedAt("2026-09-11T09:00:00.001Z");
      expect(() => acquireApplyLock(young, home)).toThrow(
        `Another forge db command holds ${LOCK} (unreadable lock, modified 2026-09-11T09:00:00.001Z). Wait for it to finish, or delete that file if the process is gone.`,
      );
      expect(Object.fromEntries(young.files)).toEqual({ [LOCK]: text });

      const hourOld = modifiedAt("2026-09-11T09:00:00.000Z");
      acquireApplyLock(hourOld, home);
      expect(JSON.parse(hourOld.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
    });
  }

  it("prints the last instant a Date can hold for a lock that starts there", () => {
    const io = createFakeDbIo({ [LOCK]: '{"pid":4242,"startedAt":8640000000000000,"verb":"seed"}' }, { now: fixedNow });
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another seed holds ${LOCK} (pid 4242, since +275760-09-13T00:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
  });

  it("passes on the failure to read a lock file that is there, leaving it and no takeover mutex", () => {
    const text = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const io = createFakeDbIo({ [LOCK]: text }, { now: fixedNow });
    const readText = io.readText;
    io.readText = (p) => {
      if (p === LOCK) throw new Error(`EACCES: ${p}`);
      return readText(p);
    };
    expect(() => acquireApplyLock(io, home)).toThrow(new Error(`EACCES: ${LOCK}`));
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: text });
  });

  it("takes a free lock without touching a takeover mutex another run left standing", () => {
    const io = createFakeDbIo({ [MUTEX]: "another taker" }, { now: fixedNow });
    acquireApplyLock(io, home)();
    expect(Object.fromEntries(io.files)).toEqual({ [MUTEX]: "another taker" });
  });

  it("holds a lock file it cannot read as a lock while the file itself is younger than the hour", () => {
    const io = createFakeDbIo({ [LOCK]: "not json" }, { now: fixedNow });
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (unreadable lock, modified 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(io.files.get(LOCK)).toBe("not json");
  });

  it("takes over an unreadable lock whose file is older than the hour", () => {
    const io = createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 1, startedAt: "yesterday" }) }, { now: fixedNow });
    io.mtime = () => fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1;
    acquireApplyLock(io, home);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
  });

  it("refuses a second acquire against the same home while the first still holds it", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    acquireApplyLock(io, home);
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another apply holds ${LOCK} (pid ${process.pid}, since 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
  });

  it("refuses when another run creates the lock between the stale one's removal and the create, and releases the takeover mutex", () => {
    const io = createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }) }, { now: fixedNow });
    const createExclusive = io.createExclusive;
    // Once the mutex is held and the stale lock removed, the create still loses: another run got there first and its file is unreadable here.
    io.createExclusive = (p, text) => (p === LOCK && io.files.has(MUTEX) && !io.files.has(LOCK) ? false : createExclusive(p, text));
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (unreadable lock, modified 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect([...io.files.keys()]).toEqual([]);
  });

  it("takes over a crash-left stale lock with a single acquirer and leaves no takeover mutex behind", () => {
    const io = createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }) }, { now: fixedNow });
    acquireApplyLock(io, home);
    expect([...io.files.keys()]).toEqual([LOCK]);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
  });

  it("leaves intact a fresh lock another taker wrote after the judgment under the mutex, and refuses naming that holder", () => {
    const stale = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const io = createFakeDbIo({ [LOCK]: stale }, { now: fixedNow });
    const fresh = `${JSON.stringify({ pid: 7, startedAt: fixedNow.getTime() })}\n`;
    swapAfterFirstRead(io, fresh);
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 7, since 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(io.files.get(LOCK)).toBe(fresh);
    expect([...io.files.keys()]).toEqual([LOCK]);
  });

  it("leaves intact a fresh lock another taker wrote over an unreadable stale one after the judgment under the mutex", () => {
    const io = createFakeDbIo({ [LOCK]: "not json" }, { now: fixedNow });
    const mtime = io.mtime;
    io.mtime = (p) => (p === LOCK ? fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 : mtime(p));
    const fresh = `${JSON.stringify({ pid: 7, startedAt: fixedNow.getTime() })}\n`;
    swapAfterFirstRead(io, fresh);
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 7, since 2026-09-11T10:00:00.000Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(io.files.get(LOCK)).toBe(fresh);
    expect([...io.files.keys()]).toEqual([LOCK]);
  });

  it.each([
    { held: "modified now", ageMs: 0 },
    { held: "a millisecond short of the crash bound", ageMs: APPLY_TAKEOVER_STALE_MS - 1 },
  ])("refuses while another taker holds the takeover mutex ($held), leaving the stale lock and the mutex intact", ({ ageMs }) => {
    const stale = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const rival = JSON.stringify({ pid: 5, startedAt: fixedNow.getTime() });
    const io = createFakeDbIo({ [LOCK]: stale, [MUTEX]: rival }, { now: fixedNow });
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? fixedNow.getTime() - ageMs : mtime(p));
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T08:59:59.999Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: stale, [MUTEX]: rival });
  });

  it("clears a takeover mutex older than the crash bound, takes over the stale lock and leaves no mutex behind", () => {
    const io = createFakeDbIo(
      { [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }), [MUTEX]: "left by a crashed taker" },
      { now: fixedNow },
    );
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? fixedNow.getTime() - APPLY_TAKEOVER_STALE_MS - 1 : mtime(p));
    acquireApplyLock(io, home);
    expect([...io.files.keys()]).toEqual([LOCK]);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
  });

  it("clears a takeover mutex exactly ten seconds old", () => {
    const io = createFakeDbIo(
      { [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }), [MUTEX]: "left by a crashed taker" },
      { now: fixedNow },
    );
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? Date.parse("2026-09-11T09:59:50.000Z") : mtime(p));
    acquireApplyLock(io, home);
    expect([...io.files.keys()]).toEqual([LOCK]);
  });

  it("leaves intact a fresh taker's mutex that replaced the stale one before it was set aside, and refuses without touching the lock", () => {
    const stale = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const io = createFakeDbIo({ [LOCK]: stale, [MUTEX]: "left by a crashed taker" }, { now: fixedNow });
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? fixedNow.getTime() - APPLY_TAKEOVER_STALE_MS - 1 : mtime(p));
    const fresh = `${JSON.stringify({ pid: 5, startedAt: fixedNow.getTime() })}\n`;
    const rename = io.rename;
    io.rename = (from, to) => {
      if (from === MUTEX) io.files.set(MUTEX, fresh);
      return rename(from, to);
    };
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T08:59:59.999Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: stale, [MUTEX]: fresh });
  });

  it("takes over the stale lock when the stale mutex vanished before it was set aside, leaving no mutex behind", () => {
    const io = createFakeDbIo(
      { [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }), [MUTEX]: "left by a crashed taker" },
      { now: fixedNow },
    );
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? fixedNow.getTime() - APPLY_TAKEOVER_STALE_MS - 1 : mtime(p));
    const rename = io.rename;
    io.rename = (from, to) => {
      if (from === MUTEX) io.files.delete(MUTEX);
      return rename(from, to);
    };
    acquireApplyLock(io, home);
    expect(Object.fromEntries(io.files)).toEqual({
      [LOCK]: `${JSON.stringify({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" })}\n`,
    });
  });

  it("refuses without touching the stale lock, leaving a successor's takeover mutex standing, when its own was cleared as crashed mid-takeover", () => {
    const stale = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const io = createFakeDbIo({ [LOCK]: stale }, { now: fixedNow });
    const successor = JSON.stringify({ pid: 5, startedAt: fixedNow.getTime() });
    const readText = io.readText;
    let swapped = false;
    // While A judges the lock, another taker clears A's mutex as crashed and takes its own.
    io.readText = (p) => {
      if (p === LOCK && !swapped) {
        swapped = true;
        io.files.set(MUTEX, successor);
      }
      return readText(p);
    };
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T08:59:59.999Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: stale, [MUTEX]: successor });
  });

  it("refuses without touching the stale lock when a third taker claimed the mutex that a slower taker set aside and could not put back", () => {
    const stale = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 });
    const io = createFakeDbIo({ [LOCK]: stale, [MUTEX]: "left by a crashed taker" }, { now: fixedNow });
    const mtime = io.mtime;
    io.mtime = (p) => (p === MUTEX ? fixedNow.getTime() - APPLY_TAKEOVER_STALE_MS - 1 : mtime(p));
    const bodyOfC = JSON.stringify({ pid: 6, startedAt: fixedNow.getTime() });
    const readText = io.readText;
    let interleaved = false;
    // After B judges the lock stale, A sets B's mutex aside, C claims the path, and A's put-back fails.
    io.readText = (p) => {
      const text = readText(p);
      if (p === LOCK && !interleaved) {
        interleaved = true;
        const aside = `${MUTEX}.stale-a`;
        io.rename(MUTEX, aside);
        io.createExclusive(MUTEX, bodyOfC);
        if (!io.createExclusive(MUTEX, readText(aside))) io.files.delete(aside);
      }
      return text;
    };
    expect(() => acquireApplyLock(io, home)).toThrow(
      `Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T08:59:59.999Z). Wait for it to finish, or delete that file if the process is gone.`,
    );
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: stale, [MUTEX]: bodyOfC });
  });

  it("leaves one holder when a second run takes over in the middle of a stalled takeover and a third run follows", () => {
    const io = createFakeDbIo({ [LOCK]: JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() - APPLY_LOCK_TTL_MS - 1 }) }, { now: fixedNow });
    // B starts 11 s after A, so A's mutex, written at A's start, is past the crash bound when B finds it.
    const startOfB = new Date("2026-09-11T10:00:11Z");
    const runB: DbIo = { ...io, now: () => startOfB, mtime: (p) => (io.files.has(p) ? fixedNow.getTime() : null) };
    const runC: DbIo = { ...io, now: () => new Date("2026-09-11T10:00:12Z") };
    const bodyOfB = `${JSON.stringify({ pid: process.pid, startedAt: startOfB.getTime(), verb: "apply" })}\n`;
    const createExclusive = io.createExclusive;
    let releaseB: (() => void) | null = null;
    io.createExclusive = (p, text) => {
      const created = createExclusive(p, text);
      if (p === MUTEX && created && releaseB === null) releaseB = acquireApplyLock(runB, home);
      return created;
    };
    const heldByB = `Another apply holds ${LOCK} (pid ${process.pid}, since 2026-09-11T10:00:11.000Z). Wait for it to finish, or delete that file if the process is gone.`;

    expect(() => acquireApplyLock(io, home)).toThrow(heldByB);
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: bodyOfB });
    expect(() => acquireApplyLock(runC, home)).toThrow(heldByB);
    expect(Object.fromEntries(io.files)).toEqual({ [LOCK]: bodyOfB });
  });

  it("takes over an unreadable lock whose file has no modification time, having vanished between the two calls", () => {
    const io = createFakeDbIo({ [LOCK]: "not json" }, { now: fixedNow });
    io.mtime = () => null;
    acquireApplyLock(io, home);
    expect(JSON.parse(io.files.get(LOCK) ?? "{}")).toEqual({ pid: process.pid, startedAt: fixedNow.getTime(), verb: "apply" });
  });

  it("is re-acquirable once released", () => {
    const io = createFakeDbIo({}, { now: fixedNow });
    acquireApplyLock(io, home)();
    expect(() => acquireApplyLock(io, home)).not.toThrow();
  });
});
