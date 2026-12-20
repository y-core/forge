import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claimTakeoverMutex, renameIfPresent } from "./takeover-mutex";
import type { TakeoverMutexClaim, TakeoverMutexFiles } from "./types";

const MUTEX = "/app/state.lock.takeover";
const AT = 1_000_000;
const STALE_MS = 10_000;

const claim: TakeoverMutexClaim = { mutex: MUTEX, body: "ours", at: AT, staleMs: STALE_MS };

function createFakeMutexFiles(planted: Record<string, { text: string; modified: number }>) {
  const files = new Map(Object.entries(planted));
  const fake: TakeoverMutexFiles & { files: typeof files } = {
    files,
    readText: (path) => files.get(path)?.text ?? null,
    mtime: (path) => files.get(path)?.modified ?? null,
    createExclusive: (path, text) => {
      if (files.has(path)) return false;
      files.set(path, { text, modified: AT });
      return true;
    },
    rename: (from, to) => {
      const file = files.get(from);
      if (file === undefined) return false;
      files.delete(from);
      files.set(to, file);
      return true;
    },
    remove: (path) => {
      files.delete(path);
    },
  };
  return fake;
}

const texts = (fake: ReturnType<typeof createFakeMutexFiles>) => Object.fromEntries([...fake.files].map(([path, file]) => [path, file.text]));

describe("claimTakeoverMutex()", () => {
  it("takes a free mutex", () => {
    const fake = createFakeMutexFiles({});
    expect([claimTakeoverMutex(fake, claim), texts(fake)]).toEqual([true, { [MUTEX]: "ours" }]);
  });

  it("refuses while a mutex younger than the crash bound stands, leaving it intact", () => {
    const fake = createFakeMutexFiles({ [MUTEX]: { text: "rival", modified: AT - STALE_MS + 1 } });
    expect([claimTakeoverMutex(fake, claim), texts(fake)]).toEqual([false, { [MUTEX]: "rival" }]);
  });

  it("clears a mutex past the crash bound and takes it, leaving nothing set aside", () => {
    const fake = createFakeMutexFiles({ [MUTEX]: { text: "crashed", modified: AT - STALE_MS } });
    expect([claimTakeoverMutex(fake, claim), texts(fake)]).toEqual([true, { [MUTEX]: "ours" }]);
  });

  it("leaves a successor's mutex that replaced the judged one before it was set aside, and refuses", () => {
    const fake = createFakeMutexFiles({ [MUTEX]: { text: "crashed", modified: AT - STALE_MS } });
    const rename = fake.rename;
    fake.rename = (from, to) => {
      fake.files.set(MUTEX, { text: "successor", modified: AT });
      return rename(from, to);
    };
    expect([claimTakeoverMutex(fake, claim), texts(fake)]).toEqual([false, { [MUTEX]: "successor" }]);
  });

  it("keeps a successor's mutex set aside and refuses when a third taker claimed the path before it could go back", () => {
    const fake = createFakeMutexFiles({ [MUTEX]: { text: "crashed", modified: AT - STALE_MS } });
    const rename = fake.rename;
    fake.rename = (from, to) => {
      fake.files.set(MUTEX, { text: "successor", modified: AT });
      const renamed = rename(from, to);
      fake.files.set(MUTEX, { text: "third", modified: AT });
      return renamed;
    };
    const taken = claimTakeoverMutex(fake, claim);
    const aside = [...fake.files.keys()].find((path) => path.startsWith(`${MUTEX}.stale-`));
    expect([taken, aside === undefined ? null : fake.files.get(aside)?.text, fake.files.get(MUTEX)?.text, fake.files.size]).toEqual([
      false,
      "successor",
      "third",
      2,
    ]);
  });

  it("takes the mutex when the judged one vanished before it was set aside", () => {
    const fake = createFakeMutexFiles({ [MUTEX]: { text: "crashed", modified: AT - STALE_MS } });
    const rename = fake.rename;
    fake.rename = (from, to) => {
      fake.files.delete(MUTEX);
      return rename(from, to);
    };
    expect([claimTakeoverMutex(fake, claim), texts(fake)]).toEqual([true, { [MUTEX]: "ours" }]);
  });
});

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-takeover-mutex-"));
  roots.push(root);
  return root;
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

function createDiskMutexFiles(): TakeoverMutexFiles {
  return {
    readText: (path) => {
      try {
        return readFileSync(path, "utf-8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    mtime: (path) => {
      try {
        return statSync(path).mtimeMs;
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    createExclusive: (path, text) => {
      try {
        writeFileSync(path, text, { encoding: "utf-8", flag: "wx" });
        return true;
      } catch (error) {
        if (errorCode(error) === "EEXIST") return false;
        throw error;
      }
    },
    rename: renameIfPresent,
    remove: (path) => rmSync(path, { force: true }),
  };
}

function plantOnDisk(path: string, text: string, modified: number): void {
  writeFileSync(path, text);
  utimesSync(path, modified / 1000, modified / 1000);
}

const onDisk = (dir: string) => Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf-8")]));

describe("claimTakeoverMutex() on disk through renameIfPresent", () => {
  const now = Date.now();
  const crashed = now - STALE_MS - 1_000;

  it("clears a mutex past the crash bound and takes it, leaving nothing set aside", () => {
    const dir = tempDir();
    const mutex = join(dir, "state.lock.takeover");
    plantOnDisk(mutex, "crashed", crashed);
    const taken = claimTakeoverMutex(createDiskMutexFiles(), { mutex, body: "ours", at: now, staleMs: STALE_MS });
    expect([taken, onDisk(dir)]).toEqual([true, { "state.lock.takeover": "ours" }]);
  });

  it("leaves a successor's mutex written over the judged one before it was set aside, and refuses", () => {
    const dir = tempDir();
    const mutex = join(dir, "state.lock.takeover");
    plantOnDisk(mutex, "crashed", crashed);
    const files = createDiskMutexFiles();
    files.rename = (from, to) => {
      rmSync(mutex);
      writeFileSync(mutex, "successor", { encoding: "utf-8", flag: "wx" });
      return renameIfPresent(from, to);
    };
    const taken = claimTakeoverMutex(files, { mutex, body: "ours", at: now, staleMs: STALE_MS });
    expect([taken, onDisk(dir)]).toEqual([false, { "state.lock.takeover": "successor" }]);
  });

  it("takes the mutex when the judged one was removed before it was set aside", () => {
    const dir = tempDir();
    const mutex = join(dir, "state.lock.takeover");
    plantOnDisk(mutex, "crashed", crashed);
    const files = createDiskMutexFiles();
    files.rename = (from, to) => {
      rmSync(mutex);
      return renameIfPresent(from, to);
    };
    const taken = claimTakeoverMutex(files, { mutex, body: "ours", at: now, staleMs: STALE_MS });
    expect([taken, onDisk(dir)]).toEqual([true, { "state.lock.takeover": "ours" }]);
  });
});

describe("renameIfPresent()", () => {
  it("moves the file over whatever stands at the destination", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "from"), "moved");
    writeFileSync(join(dir, "to"), "replaced");
    expect([renameIfPresent(join(dir, "from"), join(dir, "to")), onDisk(dir)]).toEqual([true, { to: "moved" }]);
  });

  it("answers false and touches nothing when the source is absent", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "to"), "kept");
    expect([renameIfPresent(join(dir, "from"), join(dir, "to")), onDisk(dir)]).toEqual([false, { to: "kept" }]);
  });

  it("rethrows a failure other than an absent source", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "from"), "stays");
    mkdirSync(join(dir, "to", "occupied"), { recursive: true });
    let code: string | undefined;
    try {
      renameIfPresent(join(dir, "from"), join(dir, "to"));
    } catch (error) {
      code = errorCode(error);
    }
    expect([code, readFileSync(join(dir, "from"), "utf-8")]).toEqual(["EISDIR", "stays"]);
  });
});
