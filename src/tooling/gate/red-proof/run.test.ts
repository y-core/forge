import { afterAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { isProcessRunning } from "../../cf/dev/state-lock";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { alterationOf, GUARD, guardTest } from "./red-proof.fixture";
import { createTestRunner, parseTestOutcomes, preloadThrough, runGroup } from "./run";
import type { TestFileOutcome } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): { root: string; temp: string; signal: AbortSignal } {
  const root = gateFixtureRoot(files, "forge-red-");
  roots.push(root);
  mkdirSync(join(root, "tmp"));
  return { root, temp: join(root, "tmp"), signal: new AbortController().signal };
}

const idle = new AbortController().signal;

describe("runGroup()", () => {
  const options = { cwd: "/", env: process.env, signal: idle };

  it("returns the exit code and both streams", async () => {
    expect(await runGroup(["sh", "-c", "printf é; sleep 0.05; printf b >&2; exit 3"], options)).toEqual({ code: 3, output: "éb", stopped: false });
  });

  it("settles as soon as the output ends, without the wait a held pipe needs", async () => {
    const started = Date.now();
    for (let run = 0; run < 4; run++) await runGroup(["true"], options);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("rejects when the command cannot start", async () => {
    await expect(runGroup(["/nowhere/tool"], options)).rejects.toThrow();
  });

  it("kills what the command left running, without waiting for it", async () => {
    const started = Date.now();
    const { output } = await runGroup(["sh", "-c", "sleep 4 & echo $!"], options);
    // A killed process counts as running until its new parent collects it.
    while (isProcessRunning(Number(output.trim())) && Date.now() - started < 3_000) await new Promise((settle) => setTimeout(settle, 10));
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("does not wait for a process that left the group", async () => {
    const started = Date.now();
    await runGroup(["sh", "-c", "setsid sleep 3 & sleep 0.1"], options);
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  it("kills the command when its signal aborts, before or during the run", async () => {
    const running = new AbortController();
    const ended = runGroup(["sleep", "4"], { ...options, signal: running.signal });
    running.abort();
    expect([(await ended).code, (await runGroup(["sleep", "4"], { ...options, signal: AbortSignal.abort() })).code]).toEqual([null, null]);
  });

  it("calls a run stopped only where the signal aborted before the command ended", async () => {
    const late = new AbortController();
    const ended = runGroup(["sh", "-c", "setsid sleep 2 & sleep 0.1"], { ...options, signal: late.signal });
    setTimeout(() => late.abort(), 350);
    const early = await runGroup(["sleep", "4"], { ...options, signal: AbortSignal.abort() });
    expect([(await ended).stopped, late.signal.aborted, early.stopped]).toEqual([false, true, true]);
  });

  it("signals no process once the command has ended", async () => {
    const later = new AbortController();
    const kill = process.kill;
    const signaled: number[] = [];
    await runGroup(["true"], { ...options, signal: later.signal });
    process.kill = (pid: number) => void signaled.push(pid);
    try {
      later.abort();
    } finally {
      process.kill = kill;
    }
    expect(signaled).toEqual([]);
  });
});

describe("parseTestOutcomes()", () => {
  const one = (name: string, body = ""): string =>
    `<testcase name="${name}" classname="" time="0" file="a.test.ts" assertions="0"${body === "" ? " />" : `>${body}</testcase>`}`;
  const FAILURE = '<failure type="AssertionError" />';

  it.each<[string, string, [string, TestFileOutcome][]]>([
    ["a pass", one("x"), [["a.test.ts", "passed"]]],
    ["a failure beside a pass", one("x", FAILURE) + one("y"), [["a.test.ts", "failed"]]],
    ["an error before any test", one("(unhandled error)", FAILURE), [["a.test.ts", "unloaded"]]],
    ["an error beside a pass", one("x") + one("(unhandled error)", FAILURE), [["a.test.ts", "failed"]]],
    ["a skipped test", one("x", "<skipped />"), []],
    ["an empty report", "", []],
  ])("reads %s", (_name, xml, expected) => {
    expect([...parseTestOutcomes(xml)]).toEqual(expected);
  });
});

describe("preloadThrough()", () => {
  it("adds to a stated BUN_OPTIONS, and takes arguments for a path with a space", () => {
    expect([preloadThrough("/p.ts", undefined), preloadThrough("/p.ts", "--smol"), preloadThrough("/a b/p.ts", "--smol")]).toEqual([
      { args: [], env: { BUN_OPTIONS: "--preload=/p.ts" } },
      { args: [], env: { BUN_OPTIONS: "--smol --preload=/p.ts" } },
      { args: ["--preload", "/a b/p.ts"], env: {} },
    ]);
  });
});

describe("createTestRunner()", () => {
  const CHILD = `import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
it("asks a child", () => {
  expect(spawnSync(process.execPath, [import.meta.dir + "/cli.ts"], { encoding: "utf-8" }).stdout).toBe("refused\\n");
});
`;
  const FILES = {
    "guard.ts": GUARD,
    "guard.test.ts": guardTest(-1, "refused"),
    "cli.ts": 'import { guard } from "./guard";\nconsole.log(guard(-1));\n',
    "cli.test.ts": CHILD,
  };
  const removal = alterationOf("guard.ts", GUARD, 'if (n < 0) return "refused";');

  it("serves the alteration to the tests and to the processes they start, and changes no file", async () => {
    const at = fixture(FILES);
    const run = createTestRunner(at);
    const tests = ["guard.test.ts", "cli.test.ts"];
    const whole = await run(tests);
    const altered = await Promise.all(tests.map((test) => run([test], removal)));

    expect([Object.fromEntries(whole.outcomes), Object.fromEntries(altered.flatMap(({ outcomes }) => [...outcomes]))]).toEqual([
      { "guard.test.ts": "passed", "cli.test.ts": "passed" },
      { "guard.test.ts": "failed", "cli.test.ts": "failed" },
    ]);
    expect([whole.timedOut, whole.ms > 0, readFileSync(join(at.root, "guard.ts"), "utf-8")]).toEqual([false, true, GUARD]);
  });

  it("names the test that failed, and runs it alone by that name, its `describe`s and any character included", async () => {
    const nested = `import { appendFileSync } from "node:fs";
import { describe, expect, it } from "bun:test";
import { guard } from "./guard";
const logs = (line: string): void => appendFileSync(import.meta.dir + "/log", line + ";");
describe('guard() & "co" <n>', () => {
  describe("closed before it", () => {
    it("passes", () => logs("earlier"));
  });
  describe("[a|b]+", () => {
    it("refuses n < 0, it's $1.50 (x)?\\t\\n\\r!", () => {
      logs("named");
      expect(guard(-1)).toBe("refused");
    });
    it("refuses n < 0, it's $1.50 (x)?\\t\\n\\r! twice", () => logs("longer"));
  });
});
describe('outer guard() & "co" <n>', () => {
  describe("[a|b]+", () => {
    it("refuses n < 0, it's $1.50 (x)?\\t\\n\\r!", () => logs("deeper"));
  });
});
`;
    const at = fixture({ ...FILES, "guard.test.ts": nested });
    const run = createTestRunner(at);
    const { failed } = await run(["guard.test.ts"], removal);
    const takeLog = (): string => {
      const text = readFileSync(join(at.root, "log"), "utf-8");
      rmSync(join(at.root, "log"));
      return text;
    };
    takeLog();
    const alone = await run(["guard.test.ts"], undefined, undefined, failed?.name);
    const unaltered = takeLog();
    const altered = await run(["guard.test.ts"], removal, undefined, failed?.name);
    expect([failed?.test, typeof failed?.name, unaltered, takeLog()]).toEqual(["guard.test.ts", "string", "named;", "named;"]);
    expect([[...alone.outcomes], alone.failed, [...altered.outcomes], altered.failed]).toEqual([
      [["guard.test.ts", "passed"]],
      undefined,
      [["guard.test.ts", "failed"]],
      failed,
    ]);
  });

  it("names the file alone where a hook failed and no test did", async () => {
    const hook = `import { afterAll, it } from "bun:test";
import { guard } from "./guard";
afterAll(() => {
  if (guard(-1) !== "refused") throw new Error("let through");
});
it("passes", () => {});
`;
    const { outcomes, failed } = await createTestRunner(fixture({ ...FILES, "guard.test.ts": hook }))(["guard.test.ts"], removal);
    expect([[...outcomes], failed]).toEqual([[["guard.test.ts", "failed"]], { test: "guard.test.ts" }]);
  });

  it("gives no file an outcome where no test has the name it was given", async () => {
    const { outcomes, failed } = await createTestRunner(fixture(FILES))(["guard.test.ts"], removal, undefined, "answer");
    expect([[...outcomes], failed]).toEqual([[], undefined]);
  });

  it("reports a module that no longer links as unloaded, never as failed", async () => {
    const run = createTestRunner(fixture(FILES));
    const { outcomes } = await run(["guard.test.ts"], alterationOf("guard.ts", GUARD, "export "));
    expect(Object.fromEntries(outcomes)).toEqual({ "guard.test.ts": "unloaded" });
  });

  it("stops an altered run at its first failure, and lets an unaltered one reach every file", async () => {
    const run = createTestRunner(fixture({ ...FILES, "a.test.ts": guardTest(1, "no"), "b.test.ts": guardTest(1, "ok") }));
    const tests = ["a.test.ts", "b.test.ts"];
    expect([[...(await run(tests)).outcomes.keys()], [...(await run(tests, removal)).outcomes.keys()]]).toEqual([tests, ["a.test.ts"]]);
  });

  it("stops a run at its deadline, a synchronous endless loop included", async () => {
    const run = createTestRunner(fixture(FILES));
    const loop = alterationOf("guard.ts", GUARD, 'if (n < 0) return "refused";', "for (const end = Date.now() + 4_000; Date.now() < end; ) {}");
    expect((await run(["guard.test.ts"], loop, 1_000)).timedOut).toBe(true);
  });

  it("stops an unaltered run whose test file never finishes loading at its deadline", async () => {
    const run = createTestRunner(fixture({ "stuck.test.ts": "await new Promise((settle) => setTimeout(settle, 6_000));\n" }));
    const { timedOut, outcomes } = await run(["stuck.test.ts"], undefined, 1_000);
    expect([timedOut, [...outcomes]]).toEqual([true, []]);
  });

  it("tells a process that was killed from one that ran out of time", async () => {
    const at = fixture({ "dies.test.ts": 'import { it } from "bun:test";\nit("dies", () => process.kill(process.pid, "SIGKILL"));\n' });
    const { timedOut, outcomes } = await createTestRunner(at)(["dies.test.ts"], undefined, 20_000);
    expect([timedOut, [...outcomes]]).toEqual([false, []]);
  });

  it("kills what a test started outside its process group, once the run is killed", async () => {
    const detach = `import { it } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
it("hangs", async () => {
  writeFileSync(import.meta.dir + "/pid", String(spawn("sleep", ["6"], { detached: true, stdio: "ignore" }).pid));
  await new Promise((settle) => setTimeout(settle, 6_000));
});
`;
    const at = fixture({ "hangs.test.ts": detach });
    const { timedOut } = await createTestRunner(at)(["hangs.test.ts"], undefined, 1_000);
    const pid = Number(readFileSync(join(at.root, "pid"), "utf-8"));
    for (const end = Date.now() + 2_000; isProcessRunning(pid) && Date.now() < end;) await new Promise((settle) => setTimeout(settle, 10));
    expect([timedOut, isProcessRunning(pid)]).toEqual([true, false]);
  });

  it("leaves what a test started outside its process group, once the run ends by itself", async () => {
    const detach = `import { it } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
it("ends", () => {
  const child = spawn("sleep", ["5"], { detached: true, stdio: "ignore" });
  child.unref();
  writeFileSync(import.meta.dir + "/pid", String(child.pid));
});
`;
    const at = fixture({ "ends.test.ts": detach });
    const { timedOut } = await createTestRunner(at)(["ends.test.ts"]);
    const pid = Number(readFileSync(join(at.root, "pid"), "utf-8"));
    // A killed process counts as running until its new parent collects it.
    await new Promise((settle) => setTimeout(settle, 200));
    expect([timedOut, isProcessRunning(pid)]).toEqual([false, true]);
    process.kill(pid, "SIGKILL");
  });

  it("lets altered code signal a process of its own run, and refuses it any other", async () => {
    const SIGNALER = "export function signal(pid: number): void {\n  void pid;\n}\n";
    const test = `import { it } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { signal } from "./signaler";
const attempt = (pid) => { try { signal(pid); return "sent"; } catch (error) { return error.code; } };
it("signals", async () => {
  const child = spawn("sleep", ["5"], { detached: true, stdio: "ignore" });
  const ended = new Promise((settle) => child.on("exit", (code, name) => settle(name)));
  const outside = attempt(Number(readFileSync(import.meta.dir + "/outside", "utf-8")));
  const inside = attempt(child.pid);
  writeFileSync(import.meta.dir + "/said", JSON.stringify([outside, inside, await ended]));
});
`;
    const outside = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      const at = fixture({ "signaler.ts": SIGNALER, "signaler.test.ts": test, outside: String(outside.pid) });
      await createTestRunner(at)(["signaler.test.ts"], alterationOf("signaler.ts", SIGNALER, "void pid;", 'process.kill(pid, "SIGKILL");'));
      expect(JSON.parse(readFileSync(join(at.root, "said"), "utf-8"))).toEqual(["EPERM", "sent", "SIGKILL"]);
      expect(isProcessRunning(Number(outside.pid))).toBe(true);
    } finally {
      outside.kill("SIGKILL");
    }
  });

  it("gives the tests the temp folder it was given", async () => {
    const at = fixture({
      "t.test.ts":
        'import { it } from "bun:test";\nimport { writeFileSync } from "node:fs";\nimport { tmpdir } from "node:os";\nit("writes", () => writeFileSync(tmpdir() + "/left", ""));\n',
    });
    await createTestRunner(at)(["t.test.ts"]);
    expect(existsSync(join(at.temp, "run-1/left"))).toBe(true);
  });
});
