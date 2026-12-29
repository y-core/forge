import { afterEach, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isProcessRunning, readPidNamespace } from "../../cf/dev/state-lock";
import { sweepScratch, withScratch } from "./scratch";

const own = process.env.TMPDIR;
const PREFIX = `forge-red-proof-${readPidNamespace()?.replace(/\D/g, "")}-`;
let temp: string | undefined;

function privateTemp(): string {
  temp = mkdtempSync(join(tmpdir(), "forge-scratch-"));
  process.env.TMPDIR = temp;
  return temp;
}

afterEach(() => {
  if (own === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = own;
  if (temp !== undefined) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});

describe("withScratch()", () => {
  it("hands over a folder that names this process, and removes it after a return and after a throw", async () => {
    const at = privateTemp();
    const seen = await withScratch(async (dir) => {
      writeFileSync(join(dir, "left"), "");
      return dir;
    });
    await expect(withScratch(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect([seen.startsWith(join(at, `${PREFIX}${process.pid}-`)), readdirSync(at)]).toEqual([true, []]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("on %s aborts, removes the folder, and then ends the process by that signal", async (name) => {
    const at = privateTemp();
    const script = `import { withScratch } from ${JSON.stringify(join(import.meta.dir, "scratch.ts"))};
await withScratch((dir, signal) => new Promise((settle) => {
  const alive = setInterval(() => {}, 1_000);
  signal.addEventListener("abort", () => { clearInterval(alive); console.log("aborted"); settle(undefined); });
  setTimeout(settle, 1_500);
  console.log(dir);
}));
await new Promise((settle) => setTimeout(settle, 1_500));
console.log("went on");
`;
    const child = spawn(process.execPath, ["-e", script], { env: { ...process.env, TMPDIR: at } });
    let output = "";
    child.stdout.on("data", (chunk: unknown) => {
      const first = output === "";
      output += String(chunk);
      // A second signal would end the process whether or not the first one is passed on.
      if (first) child.kill(name);
    });
    await new Promise((settle) => child.on("close", settle));
    expect([child.signalCode, output.includes("went on"), output.includes("aborted"), readdirSync(at)]).toEqual([name, false, true, []]);
  });

  it("leaves no signal handler behind", async () => {
    privateTemp();
    const { listenerCount } = await import("node:process").then(({ default: process }) => ({
      listenerCount: () => process.listenerCount("SIGINT"),
    }));
    const before = listenerCount();
    const during = await withScratch(async () => listenerCount());
    expect([during - before, listenerCount() - before]).toEqual([1, 0]);
  });
});

describe("killStrays()", () => {
  const ended = async (pid: number): Promise<boolean> => {
    for (const end = Date.now() + 1_000; isProcessRunning(pid) && Date.now() < end;) await new Promise((settle) => setTimeout(settle, 10));
    return !isProcessRunning(pid);
  };
  const detached = (dir: string): number => {
    const child = spawn("sleep", ["4"], { detached: true, stdio: "ignore", env: { ...process.env, TMPDIR: dir } });
    return Number(child.pid);
  };

  it("ends a detached process that names the folder when the folder goes, and no other", async () => {
    privateTemp();
    const other = detached("/elsewhere");
    const stray = await withScratch(async (dir) => detached(join(dir, "inner")));
    expect([await ended(stray), isProcessRunning(other)]).toEqual([true, true]);
    process.kill(other, "SIGKILL");
  });

  it("never ends the process that asks", () => {
    const at = privateTemp();
    const script = `import { killStrays } from ${JSON.stringify(join(import.meta.dir, "scratch.ts"))}; killStrays(${JSON.stringify(at)}); console.log("alive");`;
    expect(spawnSync(process.execPath, ["-e", script], { encoding: "utf-8", env: { ...process.env, TMPDIR: at } }).stdout).toBe("alive\n");
  });
});

describe("sweepScratch()", () => {
  it("removes a folder whose process is gone, on its own and before the next run, and keeps every other", async () => {
    const at = privateTemp();
    const gone = Number(spawnSync("sh", ["-c", "echo $$"], { encoding: "utf-8" }).stdout.trim());
    const kept = [
      `${PREFIX}${process.pid}-live`,
      `${PREFIX}named`,
      `forge-red-proof-1-${gone}-elsewhere`,
      `${"x".repeat(PREFIX.length)}${gone}-x`,
      `unrelated-tools-${gone}-x`,
    ];
    for (const name of [...kept, `${PREFIX}${gone}-dead`]) mkdirSync(join(at, name));
    sweepScratch();
    expect(readdirSync(at).sort()).toEqual([...kept].sort());

    mkdirSync(join(at, `${PREFIX}${gone}-dead`));
    expect(await withScratch(async () => existsSync(join(at, `${PREFIX}${gone}-dead`)))).toBe(false);
  });

  it("passes over a folder it cannot remove, and still removes the next", () => {
    const at = privateTemp();
    const gone = Number(spawnSync("sh", ["-c", "echo $$"], { encoding: "utf-8" }).stdout.trim());
    const [locked, next] = [`${PREFIX}${gone}-a`, `${PREFIX}${gone}-b`];
    for (const name of [locked, next]) mkdirSync(join(at, name));
    writeFileSync(join(at, locked, "held"), "");
    chmodSync(join(at, locked), 0o500);
    try {
      sweepScratch();
      expect(readdirSync(at)).toEqual([locked]);
    } finally {
      chmodSync(join(at, locked), 0o700);
    }
  });
});
