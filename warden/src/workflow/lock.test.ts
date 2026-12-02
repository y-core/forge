import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { err, ok } from "../../../src/result/result";
import { mainLockPath, withMainLock } from "./lock";
import { type FixtureRepo, fixtureRepo } from "./repo.fixture";

const repos: FixtureRepo[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});
afterAll(() => {
  for (const made of repos) made.remove();
});

function lockOf(): { fixture: FixtureRepo; path: string } {
  const fixture = fixtureRepo();
  repos.push(fixture);
  const path = mainLockPath(fixture.cwd);
  if (!path.ok) throw new Error(path.error);
  return { fixture, path: path.data };
}

const holdBy = (path: string, pid: number, host = hostname(), startedAt = Date.now()): void =>
  writeFileSync(path, `${JSON.stringify({ pid, host, worktree: "elsewhere", startedAt })}\n`);

const exitedPid = (): number => Number(spawnSync("sh", ["-c", "echo $$"], { encoding: "utf-8" }).stdout.trim());

/** Settles once the child has exited and been reaped, so its pid reads as gone. */
const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.on("close", () => resolve());
  });

const TEN_MINUTES = 10 * 60 * 1000;

describe("withMainLock()", () => {
  it("takes the lock for the run and releases it however the run ends", () => {
    const { fixture, path } = lockOf();
    const seen = withMainLock(fixture.cwd, () => ok(JSON.parse(readFileSync(path, "utf-8")) as { pid: number }));
    expect(seen.ok ? seen.data.pid : 0).toBe(process.pid);
    expect(existsSync(path)).toBe(false);
    expect(withMainLock(fixture.cwd, () => err("inner"))).toEqual({ ok: false, error: "inner" });
    expect(existsSync(path)).toBe(false);
    expect(() =>
      withMainLock(fixture.cwd, () => {
        throw new Error("thrown");
      }),
    ).toThrow("thrown");
    expect(existsSync(path)).toBe(false);
  });

  it("refuses readably while a live process holds the lock, and never runs", () => {
    const { fixture, path } = lockOf();
    const child = spawn("sleep", ["30"]);
    children.push(child);
    const pid = child.pid ?? 0;
    holdBy(path, pid);
    let ran = false;
    const result = withMainLock(
      fixture.cwd,
      () => {
        ran = true;
        return ok(undefined);
      },
      { waitMs: 300 },
    );
    expect(result.ok ? "" : result.error).toStartWith(`another push or integration holds ${path} (pid ${pid} in elsewhere since `);
    expect(ran).toBe(false);
    expect((JSON.parse(readFileSync(path, "utf-8")) as { pid: number }).pid).toBe(pid);
  });

  it("breaks a lock whose holder on this host has exited", () => {
    const { fixture, path } = lockOf();
    const pid = exitedPid();
    holdBy(path, pid);
    const lines: string[] = [];
    expect(withMainLock(fixture.cwd, () => ok("ran"), { waitMs: 0, log: (line) => lines.push(line) })).toEqual(ok("ran"));
    expect(lines).toEqual([`broke the stale lock ${path} (pid ${pid}, gone)`]);
    expect(existsSync(path)).toBe(false);
  });

  it("names the lock in the git directory every worktree shares, from a linked worktree", () => {
    const { fixture, path } = lockOf();
    const linked = join(dirname(fixture.cwd), "linked");
    fixture.git("worktree", "add", "--quiet", "--detach", linked);
    expect(path).toBe(join(fixture.cwd, ".git", "forge-main.lock"));
    expect(mainLockPath(linked)).toEqual(ok(path));
  });

  it("waits for a holder that lets go, then runs once", async () => {
    const { fixture, path } = lockOf();
    const child = spawn("sh", ["-c", `sleep 0.4; rm -f '${path}'`]);
    children.push(child);
    holdBy(path, child.pid ?? 0);
    let runs = 0;
    const start = Date.now();
    const result = withMainLock(
      fixture.cwd,
      () => {
        runs += 1;
        return ok("ran");
      },
      { waitMs: 5000 },
    );
    expect([result, runs]).toEqual([ok("ran"), 1]);
    expect(Date.now() - start).toBeGreaterThanOrEqual(300);
    expect(existsSync(path)).toBe(false);
    await exited(child);
  });

  const judged: { name: string; hold: (path: string) => void; broken: string | undefined }[] = [
    { name: "a live holder on this host", hold: (path) => holdBy(path, process.pid), broken: undefined },
    {
      name: "a live holder younger than ten minutes",
      hold: (path) => holdBy(path, process.pid, hostname(), Date.now() - 9 * 60 * 1000),
      broken: undefined,
    },
    { name: "an exited pid named by another host", hold: (path) => holdBy(path, exitedPid(), "another-host"), broken: undefined },
    {
      name: "a live holder older than ten minutes",
      hold: (path) => holdBy(path, process.pid, hostname(), Date.now() - TEN_MINUTES - 1000),
      broken: `pid ${process.pid}`,
    },
    {
      name: "another host's holder older than ten minutes",
      hold: (path) => holdBy(path, 1, "another-host", Date.now() - TEN_MINUTES - 1000),
      broken: "pid 1",
    },
    {
      name: "an unreadable lock last modified over ten minutes ago",
      hold: (path) => {
        writeFileSync(path, "not json");
        utimesSync(path, new Date(0), new Date(0));
      },
      broken: "an unreadable lock",
    },
    { name: "an unreadable lock modified just now", hold: (path) => writeFileSync(path, "not json"), broken: undefined },
  ];
  for (const { name, hold, broken } of judged)
    it(`${broken === undefined ? "keeps" : "breaks"} ${name}`, () => {
      const { fixture, path } = lockOf();
      hold(path);
      const before = readFileSync(path, "utf-8");
      const lines: string[] = [];
      const result = withMainLock(fixture.cwd, () => ok("ran"), { waitMs: 0, log: (line) => lines.push(line) });
      if (broken === undefined) {
        expect(result.ok).toBe(false);
        expect(lines).toEqual([]);
        expect(readFileSync(path, "utf-8")).toBe(before);
      } else {
        expect(result).toEqual(ok("ran"));
        expect(lines).toEqual([`broke the stale lock ${path} (${broken}, gone)`]);
        expect(existsSync(path)).toBe(false);
      }
    });

  it("names an unreadable holder by its modification time when it refuses", () => {
    const { fixture, path } = lockOf();
    writeFileSync(path, "not json");
    const modified = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    utimesSync(path, modified, modified);
    expect(withMainLock(fixture.cwd, () => ok("ran"), { waitMs: 0 })).toEqual(
      err(
        `another push or integration holds ${path} (an unreadable lock, modified ${modified.toISOString()}) — main, dev and origin/main are unchanged; run it again once it finishes`,
      ),
    );
  });

  it("refuses without running when the lock cannot be written, and outside a git repository", () => {
    const { fixture, path } = lockOf();
    const gitDir = dirname(path);
    let ran = false;
    const run = () => {
      ran = true;
      return ok(undefined);
    };
    chmodSync(gitDir, 0o500);
    try {
      const unwritable = withMainLock(fixture.cwd, run, { waitMs: 0 });
      expect(unwritable.ok ? "" : unwritable.error).toStartWith(`could not take the lock ${path}: EACCES`);
    } finally {
      chmodSync(gitDir, 0o755);
    }
    const bare = mkdtempSync(join(tmpdir(), "forge-workflow-nogit-"));
    try {
      expect(withMainLock(bare, run).ok).toBe(false);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
    expect(ran).toBe(false);
  });
});
