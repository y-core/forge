import { afterEach, describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { CliError } from "../../cli/errors";
import { STATE_HEARTBEAT_MS, startStateHeartbeat } from "./state-heartbeat";
import {
  acquireStateLock,
  currentStateLockHolder,
  isProcessRunning,
  STATE_LOCK_STALE_MS,
  STATE_TAKEOVER_STALE_MS,
  trapStopSignals,
} from "./state-lock";
import type { StateLockDeps, StateLockHolder } from "./types";

const nowMs = Date.now();
const HOLDER: StateLockHolder = { host: "box-a", pidNamespace: "pid:[1]", pid: 4242 };
const SERVED = { port: 8788, origin: "https://127.0.0.1:8788" };
const LABEL = ".wrangler/test-state";
const OURS = { ...HOLDER, ...SERVED, startedAt: nowMs };
const FOREIGN = { ...HOLDER, pid: 9999, port: 8795, origin: "https://127.0.0.1:8795", startedAt: nowMs - 1_000 };

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function checkout(): { root: string; stateDir: string; lock: string } {
  const root = mkdtempSync(join(tmpdir(), "forge-state-lock-"));
  roots.push(root);
  const stateDir = join(root, ".wrangler", "test-state");
  return { root, stateDir, lock: `${stateDir}.lock` };
}

function plantLock(path: string, body: string, age: number): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
  const seconds = (nowMs - age) / 1000;
  utimesSync(path, seconds, seconds);
}

function seams(isRunning: (pid: number) => boolean = () => true) {
  const stop = mock(() => {});
  const heartbeat = mock((_path: string) => stop);
  const running = mock(isRunning);
  const untrap = mock(() => {});
  const trapSignals = mock(() => untrap);
  const deps: StateLockDeps = { now: () => nowMs, holder: () => HOLDER, isRunning: running, heartbeat, trapSignals };
  return { deps, stop, heartbeat, running, trapSignals, untrap };
}

const iso = (ms: number): string => new Date(ms).toISOString();

const heldMessage = (holder: string): string =>
  `\`${LABEL}\` is held by another \`forge cf dev --tests\` (${holder}): stop that server or wait for it to exit, then run again. Its lock, \`${LABEL}.lock\`, is taken over once its process is gone or it goes 20 s without a refresh`;

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof CliError) return `${error.kind}: ${error.message}`;
    throw error;
  }
  throw new Error("expected a refusal");
}

const lockBody = (path: string): unknown => JSON.parse(readFileSync(path, "utf-8"));
const lockFiles = (root: string): string[] => readdirSync(join(root, ".wrangler")).sort();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("acquireStateLock — taking the lock", () => {
  it("creates the lock in a fresh checkout and starts its heartbeat", () => {
    const { stateDir, lock } = checkout();
    const { deps, heartbeat } = seams();
    acquireStateLock(stateDir, LABEL, SERVED, deps);
    expect([lockBody(lock), heartbeat.mock.calls]).toEqual([OURS, [[lock]]]);
  });

  it("takes over a fresh lock whose process is gone on this machine", () => {
    const { root, stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    const { deps, running } = seams(() => false);
    acquireStateLock(stateDir, LABEL, SERVED, deps);
    expect([lockBody(lock), running.mock.calls, lockFiles(root)]).toEqual([OURS, [[9999]], ["test-state.lock"]]);
  });

  it("takes over another machine's lock once it goes STATE_LOCK_STALE_MS without a refresh, and not before", () => {
    const fresh = checkout();
    plantLock(fresh.lock, JSON.stringify({ ...FOREIGN, host: "box-b" }), STATE_LOCK_STALE_MS - 1_000);
    const before = refusal(() => acquireStateLock(fresh.stateDir, LABEL, SERVED, seams().deps));
    const stale = checkout();
    plantLock(stale.lock, JSON.stringify({ ...FOREIGN, host: "box-b" }), STATE_LOCK_STALE_MS);
    acquireStateLock(stale.stateDir, LABEL, SERVED, seams().deps);
    expect([before.startsWith("invalid-args: "), lockBody(stale.lock)]).toEqual([true, OURS]);
  });

  it("takes over an unreadable lock once it goes stale", () => {
    const { stateDir, lock } = checkout();
    plantLock(lock, "{not json", STATE_LOCK_STALE_MS);
    acquireStateLock(stateDir, LABEL, SERVED, seams().deps);
    expect(lockBody(lock)).toEqual(OURS);
  });
});

describe("acquireStateLock — refusing a held lock", () => {
  it("refuses a fresh lock whose process runs on this machine, naming the holder and leaving the lock alone", () => {
    const { stateDir, lock } = checkout();
    const body = JSON.stringify(FOREIGN);
    plantLock(lock, body, 0);
    const { deps, heartbeat } = seams(() => true);
    expect([refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps)), readFileSync(lock, "utf-8"), heartbeat.mock.calls.length]).toEqual([
      `invalid-args: ${heldMessage(`port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${iso(FOREIGN.startedAt)}`)}`,
      body,
      0,
    ]);
  });

  it("refuses a fresh lock from another machine without probing its pid", () => {
    const { stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify({ ...FOREIGN, host: "box-b" }), 0);
    const { deps, running } = seams(() => false);
    const message = refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps));
    expect([message.includes("on host box-b"), running.mock.calls.length]).toEqual([true, 0]);
  });

  it("refuses a fresh lock from this host in another pid namespace without probing its pid", () => {
    const { stateDir, lock } = checkout();
    const body = JSON.stringify({ ...FOREIGN, pidNamespace: "pid:[2]" });
    plantLock(lock, body, 0);
    const { deps, running } = seams(() => false);
    expect([refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps)), readFileSync(lock, "utf-8"), running.mock.calls.length]).toEqual([
      `invalid-args: ${heldMessage(`port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${iso(FOREIGN.startedAt)}`)}`,
      body,
      0,
    ]);
  });

  const schemaFailures = [
    { input: { pid: "x" }, expected: "a pid that is not a number" },
    { input: { ...FOREIGN, pid: 0 }, expected: "a pid below 1" },
    { input: { ...FOREIGN, pid: 99.5 }, expected: "a pid that is not whole" },
    { input: { ...FOREIGN, extra: true }, expected: "a key the record does not declare" },
    { input: { host: "box-a", pid: 9999, port: 8795, origin: "https://127.0.0.1:8795", startedAt: nowMs }, expected: "no pidNamespace" },
  ];

  for (const { input, expected } of schemaFailures) {
    it(`refuses a fresh lock whose record has ${expected} as unreadable, without probing its pid`, () => {
      const { stateDir, lock } = checkout();
      const body = JSON.stringify(input);
      plantLock(lock, body, 0);
      const { deps, running } = seams(() => false);
      expect([refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps)), readFileSync(lock, "utf-8"), running.mock.calls.length]).toEqual([
        `invalid-args: ${heldMessage(`unreadable lock, modified ${iso(nowMs)}`)}`,
        body,
        0,
      ]);
    });
  }

  it("takes the lock when the judged one vanishes while it is judged, leaving no takeover mutex", () => {
    const { root, stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    const { deps, heartbeat } = seams(() => {
      rmSync(lock);
      return false;
    });
    acquireStateLock(stateDir, LABEL, SERVED, deps);
    expect([lockBody(lock), lockFiles(root), heartbeat.mock.calls]).toEqual([OURS, ["test-state.lock"], [[lock]]]);
  });

  it("refuses a fresh unreadable lock, dated by its mtime", () => {
    const { stateDir, lock } = checkout();
    plantLock(lock, "{not json", 0);
    expect(refusal(() => acquireStateLock(stateDir, LABEL, SERVED, seams().deps))).toBe(
      `invalid-args: ${heldMessage(`unreadable lock, modified ${iso(nowMs)}`)}`,
    );
  });

  const rivals = [
    { how: "replaced in place", plant: (lock: string, rival: string) => writeFileSync(lock, rival) },
    {
      how: "deleted and created anew",
      plant: (lock: string, rival: string) => {
        rmSync(lock);
        writeFileSync(lock, rival, { encoding: "utf-8", flag: "wx" });
      },
    },
  ];

  for (const { how, plant } of rivals) {
    it(`refuses, leaving the rival's lock in place, when the judged lock is ${how} by a rival while it is judged`, () => {
      const { root, stateDir, lock } = checkout();
      plantLock(lock, JSON.stringify(FOREIGN), 0);
      const rival = JSON.stringify({ ...FOREIGN, host: "box-c", port: 9300 });
      const { deps, heartbeat } = seams(() => {
        plant(lock, rival);
        return false;
      });
      const message = refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps));
      expect([
        message.includes("port 9300") && message.includes("on host box-c"),
        readFileSync(lock, "utf-8"),
        lockFiles(root),
        heartbeat.mock.calls.length,
      ]).toEqual([true, rival, ["test-state.lock"], 0]);
    });
  }

  it("removes the takeover mutex when the lock it judged is still held", () => {
    const { root, stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    refusal(() => acquireStateLock(stateDir, LABEL, SERVED, seams(() => true).deps));
    expect(lockFiles(root)).toEqual(["test-state.lock"]);
  });

  it("removes the takeover mutex when judging the lock throws", () => {
    const { root, stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    const { deps } = seams(() => {
      throw new Error("probe failed");
    });
    expect(() => acquireStateLock(stateDir, LABEL, SERVED, deps)).toThrow("probe failed");
    expect(lockFiles(root)).toEqual(["test-state.lock"]);
  });
});

describe("acquireStateLock — the takeover mutex", () => {
  it("refuses without judging or touching the lock while another taker's fresh mutex stands", () => {
    const { stateDir, lock } = checkout();
    const body = JSON.stringify(FOREIGN);
    plantLock(lock, body, 0);
    const rival = JSON.stringify({ ...FOREIGN, host: "box-c" });
    plantLock(`${lock}.takeover`, rival, STATE_TAKEOVER_STALE_MS - 1_000);
    const { deps, running, heartbeat } = seams(() => false);
    expect([
      refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps)),
      readFileSync(lock, "utf-8"),
      readFileSync(`${lock}.takeover`, "utf-8"),
      running.mock.calls.length,
      heartbeat.mock.calls.length,
    ]).toEqual([
      `invalid-args: ${heldMessage(`port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${iso(FOREIGN.startedAt)}`)}`,
      body,
      rival,
      0,
      0,
    ]);
  });

  it("clears a mutex left by a crashed taker and takes over, leaving no mutex", () => {
    const { root, stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    plantLock(`${lock}.takeover`, JSON.stringify({ ...FOREIGN, host: "box-c" }), STATE_TAKEOVER_STALE_MS);
    const { deps, running } = seams(() => false);
    acquireStateLock(stateDir, LABEL, SERVED, deps);
    expect([lockBody(lock), running.mock.calls, lockFiles(root)]).toEqual([OURS, [[9999]], ["test-state.lock"]]);
  });

  it.each([
    { judged: "left behind", isLive: false },
    { judged: "still held", isLive: true },
  ])(
    "refuses, leaving the lock and a successor's mutex as they are, when its own mutex is replaced while the lock is judged $judged",
    ({ isLive }) => {
      const { root, stateDir, lock } = checkout();
      const body = JSON.stringify(FOREIGN);
      plantLock(lock, body, 0);
      const successor = JSON.stringify({ ...FOREIGN, host: "box-c" });
      const { deps, heartbeat } = seams(() => {
        writeFileSync(`${lock}.takeover`, successor);
        return isLive;
      });
      expect([
        refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps)),
        readFileSync(lock, "utf-8"),
        lockFiles(root),
        existsSync(`${lock}.takeover`) && readFileSync(`${lock}.takeover`, "utf-8"),
        heartbeat.mock.calls.length,
      ]).toEqual([
        `invalid-args: ${heldMessage(`port 8795, origin https://127.0.0.1:8795, pid 9999 on host box-a, started ${iso(FOREIGN.startedAt)}`)}`,
        body,
        ["test-state.lock", "test-state.lock.takeover"],
        successor,
        0,
      ]);
    },
  );

  it("takes no mutex when the lock is free", () => {
    const { root, stateDir } = checkout();
    const { deps } = seams();
    acquireStateLock(stateDir, LABEL, SERVED, deps);
    expect(lockFiles(root)).toEqual(["test-state.lock"]);
  });
});

describe("acquireStateLock — release", () => {
  it("stops the heartbeat, then deletes the lock, once", () => {
    const { stateDir, lock } = checkout();
    const order: string[] = [];
    const stop = mock(() => {
      order.push(`stop with lock ${existsSync(lock)}`);
    });
    const release = acquireStateLock(stateDir, LABEL, SERVED, { ...seams().deps, heartbeat: () => stop });
    release();
    release();
    expect([order, existsSync(lock), stop.mock.calls.length]).toEqual([["stop with lock true"], false, 1]);
  });

  it("keeps a successor's lock", () => {
    const { stateDir, lock } = checkout();
    const { deps, stop } = seams();
    const release = acquireStateLock(stateDir, LABEL, SERVED, deps);
    const successor = JSON.stringify({ ...FOREIGN, host: "box-c" });
    writeFileSync(lock, successor);
    release();
    expect([readFileSync(lock, "utf-8"), stop.mock.calls.length]).toEqual([successor, 1]);
  });

  it("holds SIGINT and SIGTERM off once the lock exists, and lets them go once, after deleting it", () => {
    const { stateDir, lock } = checkout();
    const order: string[] = [];
    const untrap = mock(() => {
      order.push(`untrap with lock ${existsSync(lock)}`);
    });
    const trapSignals = mock(() => {
      order.push(`trap with lock ${existsSync(lock)}`);
      return untrap;
    });
    const release = acquireStateLock(stateDir, LABEL, SERVED, { ...seams().deps, trapSignals });
    release();
    release();
    expect([order, untrap.mock.calls.length]).toEqual([["trap with lock true", "untrap with lock false"], 1]);
  });

  it("holds no signal off when it refuses", () => {
    const { stateDir, lock } = checkout();
    plantLock(lock, JSON.stringify(FOREIGN), 0);
    const { deps, trapSignals } = seams(() => true);
    refusal(() => acquireStateLock(stateDir, LABEL, SERVED, deps));
    expect(trapSignals.mock.calls.length).toBe(0);
  });

  it("stops the heartbeat without throwing when the lock has vanished", () => {
    const { root, stateDir, lock } = checkout();
    const { deps, stop } = seams();
    const release = acquireStateLock(stateDir, LABEL, SERVED, deps);
    rmSync(lock);
    expect([release(), existsSync(lock), stop.mock.calls.length, readdirSync(join(root, ".wrangler"))]).toEqual([undefined, false, 1, []]);
  });
});

describe("acquireStateLock — default heartbeat and signal trap", () => {
  it("holds SIGINT and SIGTERM off while held and lets them go on release, with the heartbeat and trap left out", () => {
    const { stateDir, lock } = checkout();
    const counts = (): number[] => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const before = counts();
    const release = acquireStateLock(stateDir, LABEL, SERVED, { now: () => nowMs, holder: () => HOLDER, isRunning: () => true });
    const held = counts();
    release();
    expect([held, counts(), existsSync(lock)]).toEqual([before.map((count) => count + 1), before, false]);
  });

  it("refreshes the default heartbeat well inside the staleness window", () => {
    expect(STATE_HEARTBEAT_MS * 2 <= STATE_LOCK_STALE_MS).toBe(true);
  });

  it("refreshes the held lock's mtime through a real heartbeat until release", async () => {
    const { stateDir, lock } = checkout();
    const release = acquireStateLock(stateDir, LABEL, SERVED, { ...seams().deps, heartbeat: (path) => startStateHeartbeat(path, 20) });
    utimesSync(lock, 1, 1);
    await wait(300);
    const refreshed = statSync(lock).mtimeMs;
    release();
    expect([refreshed > nowMs - 5_000, existsSync(lock)]).toEqual([true, false]);
  });
});

describe("trapStopSignals", () => {
  it("adds one SIGINT and one SIGTERM listener, and removes them on release", () => {
    const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const release = trapStopSignals();
    const held = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    release();
    expect([held, [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]]).toEqual([before.map((count) => count + 1), before]);
  });

  it("keeps the process alive through a SIGTERM aimed at it", () => {
    const module = JSON.stringify(join(import.meta.dir, "state-lock.ts"));
    const script = [
      `const { trapStopSignals } = await import(${module});`,
      "const release = trapStopSignals();",
      'process.kill(process.pid, "SIGTERM");',
      'setTimeout(() => { release(); console.log("alive"); }, 100);',
    ].join("\n");
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf-8", timeout: 10_000 });
    expect([child.status, child.stdout]).toEqual([0, "alive\n"]);
  });
});

describe("isProcessRunning", () => {
  it("is true for this process and false for a pid nothing holds", () => {
    expect([isProcessRunning(process.pid), isProcessRunning(2147483646)]).toEqual([true, false]);
  });
});

describe("currentStateLockHolder", () => {
  it("names this host and process, and a pid namespace only in the form /proc gives it", () => {
    const { host, pid, pidNamespace } = currentStateLockHolder();
    expect([host, pid, pidNamespace === null || /^pid:\[\d+\]$/.test(pidNamespace)]).toEqual([hostname(), process.pid, true]);
  });
});
