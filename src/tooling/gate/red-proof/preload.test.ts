import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "../checks/gate.fixture";
import { guardKill, loadAltered, matchModule } from "./preload";

const root = gateFixtureRoot({ "a.ts": "one two three", "b.tsx": "x" });

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("loadAltered()", () => {
  it("replaces the stated range and nothing else, with the loader the extension names", () => {
    expect(loadAltered({ path: join(root, "a.ts"), start: 4, end: 7, text: "2" })).toEqual({ contents: "one 2 three", loader: "ts" });
    expect(loadAltered({ path: join(root, "b.tsx"), start: 0, end: 0, text: "" })).toEqual({ contents: "x", loader: "tsx" });
  });
});

describe("matchModule()", () => {
  it("matches the one path, with or without a query", () => {
    const filter = matchModule("/r/a.ts");
    expect(["/r/a.ts", "/r/a.ts?x=1", "/r/abts", "/q/r/a.ts", "/r/a.tsx"].map((path) => filter.test(path))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("guardKill()", () => {
  const RUN = "/forge-guard/run-1/";
  const started: ReturnType<typeof spawn>[] = [];

  afterEach(() => {
    for (const child of started.splice(0)) child.kill("SIGKILL");
  });

  // A process group of its own, whose environment names `dir`, and the first line it printed.
  async function group(dir: string, script: string): Promise<{ pid: number; line: string }> {
    const child = spawn("sh", ["-c", script], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GUARDED: dir } });
    started.push(child);
    const line = await new Promise<string>((settle) => child.stdout?.on("data", (chunk: unknown) => settle(String(chunk).trim())));
    return { pid: Number(child.pid), line };
  }

  const SLEEP = "echo up; exec sleep 5";

  // What reaches the system when each id is signaled from the run: the signal, or the code it was refused with.
  function signal(ids: readonly number[], name: string | number = "SIGKILL"): unknown[] {
    const sent: (string | number)[] = [];
    const guarded = guardKill((pid, passed) => (passed === 0 ? process.kill(pid, 0) : sent.push(passed)), RUN);
    return ids.map((id) => {
      try {
        guarded(id, name);
        return sent.pop() ?? "asked";
      } catch (error) {
        return [(error as { code?: string }).code, sent.length];
      }
    });
  }

  it("signals a process or a group of the run, a run nested in it included, and refuses any other", async () => {
    const ids = await Promise.all([RUN, `${RUN}tmp/run-1/`, "/forge-guard/run-10/"].map(async (dir) => (await group(dir, SLEEP)).pid));
    expect(signal(ids)).toEqual(["SIGKILL", "SIGKILL", ["EPERM", 0]]);
    expect(signal(ids.map((id) => -id))).toEqual(["SIGKILL", "SIGKILL", ["EPERM", 0]]);
  });

  it("refuses a group with one member outside the run", async () => {
    const { pid } = await group(RUN, "GUARDED=/elsewhere sh -c 'echo up; sleep 5' & wait");
    expect(signal([pid, -pid])).toEqual(["SIGKILL", ["EPERM", 0]]);
  });

  it("refuses every process at once, and its own group where that is outside the run", () => {
    expect(signal([-1, 0])).toEqual([
      ["EPERM", 0],
      ["EPERM", 0],
    ]);
  });

  it("lets signal 0 ask after any process", async () => {
    const { pid } = await group("/elsewhere", SLEEP);
    expect(signal([pid, -pid], 0)).toEqual(["asked", "asked"]);
  });

  it("reports an ended process as the system does, and passes on a signal to one not collected yet", async () => {
    const { line } = await group("/elsewhere", "sleep 0.1 & echo $!; exec sleep 5");
    const uncollected = Number(line);
    while (!readFileSync(`/proc/${uncollected}/stat`, "utf-8").includes(") Z ")) await new Promise((settle) => setTimeout(settle, 10));
    expect(signal([99_999_999, -99_999_999, uncollected])).toEqual([["ESRCH", 0], ["ESRCH", 0], "SIGKILL"]);
  });

  it("refuses all but a signal to itself where it cannot read the processes", async () => {
    const { pid } = await group(RUN, SLEEP);
    const sent: (string | number)[] = [];
    const guarded = guardKill((_pid, passed) => sent.push(passed), RUN, "/nowhere");
    expect(() => guarded(pid, "SIGKILL")).toThrow("EPERM");
    guarded(process.pid, "SIGTERM");
    expect(sent).toEqual([0, "SIGTERM"]);
  });
});
