import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, readdirSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { capture, captureBytes, captureStreams, hasTool, insertPath, isCommandRunnable, requireTools, run, runUnchecked, shellQuote } from "./proc";
import type { SpawnOptions, SpawnOutcome, SpawnSync } from "./types";

const mockSpawnSync = mock((_cmd: string, _args: string[], _opts: SpawnOptions): SpawnOutcome => ({ status: 0 }));

describe("run()", () => {
  it("returns 0 and spawns with inherited stdio on success", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });

    expect(run("echo", ["hi"], undefined, mockSpawnSync)).toBe(0);
    expect(mockSpawnSync.mock.calls).toHaveLength(1);
    expect(mockSpawnSync.mock.calls[0]![0]).toBe("echo");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["hi"]);
    expect((mockSpawnSync.mock.calls[0]![2] as { stdio?: string }).stdio).toBe("inherit");
  });

  it("throws naming the command and exit code when status is non-zero", () => {
    mockSpawnSync.mockReturnValue({ status: 2 });
    expect(() => run("cargo", ["build"], undefined, mockSpawnSync)).toThrow("`cargo build` failed (exit 2)");
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("passes cwd through when provided", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });

    run("ls", ["-la"], { cwd: "/tmp" }, mockSpawnSync);
    expect((mockSpawnSync.mock.calls[0]![2] as { cwd?: string }).cwd).toBe("/tmp");
  });

  it("omits cwd (no repo-root default) when not provided", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });

    run("ls", ["-la"], undefined, mockSpawnSync);
    expect((mockSpawnSync.mock.calls[0]![2] as { cwd?: string }).cwd).toBeUndefined();
  });
});

const exitsWith =
  (outcome: SpawnOutcome): SpawnSync =>
  () =>
    outcome;
const missingExecutable = exitsWith({ status: null, error: new Error("spawnSync forge-no-such-tool ENOENT") });

describe("runUnchecked()", () => {
  it("reports a zero exit as exited with code 0", () => {
    expect(runUnchecked("true", [], undefined, exitsWith({ status: 0 }))).toEqual({ code: 0, exited: true });
  });

  it("returns a non-zero exit as exited with that code, without throwing", () => {
    expect(runUnchecked("false", [], undefined, exitsWith({ status: 3 }))).toEqual({ code: 3, exited: true });
  });

  it("hands the child the given env in place of the parent's", () => {
    mockSpawnSync.mockClear();
    const env = { ONLY_THIS: "1" };
    runUnchecked("true", [], { env }, mockSpawnSync);
    expect(mockSpawnSync.mock.calls[0]![2].env).toBe(env);
  });

  it("hands the child the parent's env when none is given", () => {
    mockSpawnSync.mockClear();
    runUnchecked("true", [], undefined, mockSpawnSync);
    expect(mockSpawnSync.mock.calls[0]![2].env).toBe(process.env);
  });

  it("reports a child that never started as not exited, carrying the spawner's message, without throwing", () => {
    expect(runUnchecked("forge-no-such-tool", [], undefined, missingExecutable)).toEqual({
      code: 1,
      exited: false,
      spawnError: "spawnSync forge-no-such-tool ENOENT",
    });
  });
});

describe("run() — on an outcome runUnchecked does not throw for", () => {
  it("throws naming the spawner's own failure when the child never started", () => {
    expect(() => run("forge-no-such-tool", ["--x"], undefined, missingExecutable)).toThrow(
      "`forge-no-such-tool --x` failed (exit 1): spawnSync forge-no-such-tool ENOENT",
    );
  });

  it("still throws for a child that exited non-zero", () => {
    expect(() => run("false", ["--x"], undefined, exitsWith({ status: 3 }))).toThrow("`false --x` failed (exit 3)");
  });
});

describe("capture()", () => {
  type SpawnOpts = { stdio?: (string | number)[]; cwd?: string };
  function createFakeChild(writes: string[], status: number | null = 0, error?: Error) {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockImplementation((_cmd, _args, opts) => {
      const fd = (opts as SpawnOpts).stdio?.[1];
      if (typeof fd === "number") for (const chunk of writes) writeSync(fd, chunk);
      return error ? { status, error } : { status };
    });
  }
  afterEach(() => {
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("closes the output descriptor when the spawner throws", () => {
    let opened: number | undefined;
    const throwing: SpawnSync = (_cmd, _args, opts) => {
      const fd = (opts as SpawnOpts).stdio?.[1];
      if (typeof fd === "number") opened = fd;
      throw new Error("spawn refused");
    };

    expect(() => capture("oxfmt", ["--check"], undefined, throwing)).toThrow("spawn refused");
    expect(opened).toBeNumber();
    expect(() => closeSync(opened ?? -1)).toThrow();
  });

  it("returns the child's combined output interleaved in write order", () => {
    createFakeChild(["out-1\n", "err-1\n", "out-2\n"]);

    expect(capture("oxfmt", ["--check"], undefined, mockSpawnSync).output).toBe("out-1\nerr-1\nout-2\n");
  });

  it("returns a non-zero exit code without throwing", () => {
    createFakeChild(["boom\n"], 2);

    const result = capture("oxfmt", ["--check"], undefined, mockSpawnSync);
    expect(result.code).toBe(2);
    expect(result.output).toBe("boom\n");
  });

  it("reports a null status (signal kill) as exit code 1", () => {
    createFakeChild([], null);

    expect(capture("tsc", ["--noEmit"], undefined, mockSpawnSync).code).toBe(1);
  });

  it("appends the spawn error when the process never started", () => {
    createFakeChild([], null, new Error("spawnSync nope ENOENT"));

    const result = capture("nope", [], undefined, mockSpawnSync);
    expect(result.code).toBe(1);
    expect(result.output).toBe("spawnSync nope ENOENT\n");
  });

  it("points stdout and stderr at one fd and ignores stdin", () => {
    createFakeChild([]);

    capture("echo", ["hi"], undefined, mockSpawnSync);
    const stdio = (mockSpawnSync.mock.calls[0]![2] as SpawnOpts).stdio!;
    expect(stdio[0]).toBe("ignore");
    expect(typeof stdio[1]).toBe("number");
    expect(stdio[2]).toBe(stdio[1]);
  });

  it("passes cwd through when provided and omits it when not", () => {
    createFakeChild([]);

    capture("ls", [], { cwd: "/tmp" }, mockSpawnSync);
    capture("ls", [], undefined, mockSpawnSync);
    expect((mockSpawnSync.mock.calls[0]![2] as SpawnOpts).cwd).toBe("/tmp");
    expect((mockSpawnSync.mock.calls[1]![2] as SpawnOpts).cwd).toBeUndefined();
  });

  it("spawns with the env it is given, and with the process env when given none", () => {
    createFakeChild([]);
    const env = { PATH: "/bin", FORGE_APP_ROOT: "/tmp/skeleton" };

    capture("ls", [], { env }, mockSpawnSync);
    capture("ls", [], undefined, mockSpawnSync);
    expect((mockSpawnSync.mock.calls[0]![2] as SpawnOptions).env).toBe(env);
    expect((mockSpawnSync.mock.calls[1]![2] as SpawnOptions).env).toBe(process.env);
  });

  it("reports elapsed milliseconds", () => {
    createFakeChild([]);

    expect(capture("echo", ["hi"], undefined, mockSpawnSync).ms).toBeGreaterThanOrEqual(0);
  });

  it("removes its temp directory on both the success and failure paths", () => {
    const saved = process.env.TMPDIR;
    const root = mkdtempSync(join(tmpdir(), "forge-proc-capture-"));
    const during: string[][] = [];
    mockSpawnSync.mockClear();
    mockSpawnSync.mockImplementation((_cmd, _args, opts) => {
      during.push(readdirSync(root));
      const fd = (opts as SpawnOpts).stdio?.[1];
      if (typeof fd === "number") writeSync(fd, "out\n");
      return { status: during.length === 1 ? 0 : 1 };
    });
    process.env.TMPDIR = root;
    try {
      capture("echo", ["hi"], undefined, mockSpawnSync);
      capture("echo", ["hi"], undefined, mockSpawnSync);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
    const after = readdirSync(root);
    rmSync(root, { recursive: true, force: true });
    expect({ during: during.map((names) => names.map((name) => name.startsWith("forge-capture-"))), after }).toEqual({
      during: [[true], [true]],
      after: [],
    });
  });
});

describe("captureBytes()", () => {
  it("returns stdout byte for byte, a byte that is no UTF-8 intact, with the exit code", () => {
    const result = captureBytes("printf", [String.raw`\377a`], {});

    expect(result.code).toBe(0);
    expect([...result.stdout]).toEqual([0xff, 0x61]);
  });

  it("feeds input on stdin, and answers a non-zero code for a command that cannot start", () => {
    expect(new TextDecoder().decode(captureBytes("cat", [], { input: "piped" }).stdout)).toBe("piped");
    expect(captureBytes("forge-no-such-command", [], {}).code).not.toBe(0);
  });
});

describe("captureStreams()", () => {
  afterEach(() => {
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("keeps stdout and stderr apart, spawning with both piped as text and stdin ignored", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0, stdout: "o\n", stderr: "e\n" });

    expect(captureStreams("wrangler", ["d1", "list", "--json"], {}, mockSpawnSync)).toEqual({
      code: 0,
      exited: true,
      stdout: "o\n",
      stderr: "e\n",
    });
    expect(mockSpawnSync.mock.calls[0]![2]).toMatchObject({ stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" });
  });

  it("carries a non-zero exit code through without throwing", () => {
    mockSpawnSync.mockReturnValue({ status: 3, stdout: "", stderr: "bad\n" });

    expect(captureStreams("git", ["status"], {}, mockSpawnSync)).toEqual({ code: 3, exited: true, stdout: "", stderr: "bad\n" });
  });

  it("reports a child with no status as exit 1, with the spawn error appended to stderr", () => {
    mockSpawnSync.mockReturnValue({ status: null, stderr: "partial\n", error: new Error("spawnSync git ETIMEDOUT") });

    expect(captureStreams("git", ["fetch"], {}, mockSpawnSync)).toEqual({
      code: 1,
      exited: false,
      stdout: "",
      stderr: "partial\nspawnSync git ETIMEDOUT\n",
    });
  });

  it("reports exited false for a spawn error that leaves the status undefined, as bun does for a missing executable", () => {
    mockSpawnSync.mockReturnValue({ error: new Error("Executable not found") });

    expect(captureStreams("nope", [], {}, mockSpawnSync)).toMatchObject({ code: 1, exited: false });
  });

  it("passes env, cwd and maxBuffer through when given, and the process env with neither cwd nor maxBuffer when not", () => {
    mockSpawnSync.mockClear();
    const env = { PATH: "/bin" };

    captureStreams("ls", [], { env, cwd: "/tmp", maxBuffer: 1024 }, mockSpawnSync);
    captureStreams("ls", [], {}, mockSpawnSync);
    const [given, omitted] = mockSpawnSync.mock.calls.map((call) => call[2]);
    expect([given?.env, given?.cwd, given?.maxBuffer]).toEqual([env, "/tmp", 1024]);
    expect([omitted?.env === process.env, "cwd" in omitted!, "maxBuffer" in omitted!]).toEqual([true, false, false]);
  });

  it("kills a real child still running at timeoutMs and reports a non-zero exit", () => {
    const started = Date.now();
    const result = captureStreams("sleep", ["5"], { timeoutMs: 100 });

    expect(result.code).toBe(1);
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  it("pipes stdin and hands the spawner the input when one is given", () => {
    mockSpawnSync.mockClear();

    captureStreams("bun", ["fmt"], { input: "const a = 1\n" }, mockSpawnSync);
    const opts = mockSpawnSync.mock.calls[0]![2];
    expect([opts.stdio, opts.input]).toEqual([["pipe", "pipe", "pipe"], "const a = 1\n"]);
  });

  it("leaves stdin ignored and passes no input when none is given", () => {
    mockSpawnSync.mockClear();

    captureStreams("ls", [], {}, mockSpawnSync);
    const opts = mockSpawnSync.mock.calls[0]![2];
    expect([opts.stdio, "input" in opts]).toEqual([["ignore", "pipe", "pipe"], false]);
  });

  it("feeds the input to a real child's stdin through the default spawner", () => {
    expect(captureStreams("cat", [], { input: "piped\n" })).toEqual({ code: 0, exited: true, stdout: "piped\n", stderr: "" });
  });

  it("reads a real child's stdout as a string through the default spawner", () => {
    expect(captureStreams("echo", ["hi"], {})).toEqual({ code: 0, exited: true, stdout: "hi\n", stderr: "" });
  });
});

describe("timeoutMs on the spawning helpers", () => {
  const helpers = [
    { name: "run", call: (timeoutMs?: number) => run("x", [], timeoutMs === undefined ? undefined : { timeoutMs }, mockSpawnSync) },
    { name: "capture", call: (timeoutMs?: number) => capture("x", [], timeoutMs === undefined ? undefined : { timeoutMs }, mockSpawnSync) },
    { name: "captureStreams", call: (timeoutMs?: number) => captureStreams("x", [], timeoutMs === undefined ? {} : { timeoutMs }, mockSpawnSync) },
  ];

  for (const { name, call } of helpers) {
    it(`${name} hands the spawner no deadline when timeoutMs is absent`, () => {
      mockSpawnSync.mockClear();
      mockSpawnSync.mockReturnValue({ status: 0 });

      call();
      const opts = mockSpawnSync.mock.calls[0]![2];
      expect(["timeout" in opts, "killSignal" in opts]).toEqual([false, false]);
    });

    it(`${name} hands the spawner timeoutMs as a SIGKILL deadline`, () => {
      mockSpawnSync.mockClear();
      mockSpawnSync.mockReturnValue({ status: 0 });

      call(50);
      expect(mockSpawnSync.mock.calls[0]![2]).toMatchObject({ timeout: 50, killSignal: "SIGKILL" });
    });
  }
});

describe("isCommandRunnable()", () => {
  type SpawnCallOpts = { stdio?: string };
  afterEach(() => {
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("returns true when the probe exits 0", () => {
    mockSpawnSync.mockReturnValue({ status: 0 });
    expect(isCommandRunnable("docker", ["compose", "ps", "--quiet"], mockSpawnSync)).toBe(true);
  });

  it("returns false when the probe exits non-zero", () => {
    mockSpawnSync.mockReturnValue({ status: 1 });
    expect(isCommandRunnable("docker", ["compose", "ps", "--quiet"], mockSpawnSync)).toBe(false);
  });

  it("returns false when the probe never started at all (spawn error, null status)", () => {
    mockSpawnSync.mockReturnValue({ status: null, error: new Error("spawnSync forge-no-such-binary ENOENT") });
    expect(isCommandRunnable("forge-no-such-binary", ["--version"], mockSpawnSync)).toBe(false);
  });

  it("spawns exactly the command and arguments it was given, with all output discarded", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });

    isCommandRunnable("docker", ["compose", "ps", "--quiet"], mockSpawnSync);

    expect(mockSpawnSync.mock.calls).toHaveLength(1);
    expect(mockSpawnSync.mock.calls[0]![0]).toBe("docker");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["compose", "ps", "--quiet"]);
    expect((mockSpawnSync.mock.calls[0]![2] as SpawnCallOpts).stdio).toBe("ignore");
  });

  it("copies the caller's args rather than handing the declared tuple to the spawner", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });
    const declared = ["compose", "ps", "--quiet"];

    isCommandRunnable("docker", declared, mockSpawnSync);

    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(declared);
    expect(mockSpawnSync.mock.calls[0]![1]).not.toBe(declared);
  });
});

describe("hasTool()", () => {
  it("returns true when --version exits 0", () => {
    mockSpawnSync.mockReturnValue({ status: 0 });
    expect(hasTool("node", mockSpawnSync)).toBe(true);
  });

  it("returns false when --version exits non-zero", () => {
    mockSpawnSync.mockReturnValue({ status: 1 });
    expect(hasTool("nope", mockSpawnSync)).toBe(false);
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("returns false when the tool never started at all", () => {
    mockSpawnSync.mockReturnValue({ status: null, error: new Error("spawnSync nope ENOENT") });
    expect(hasTool("nope", mockSpawnSync)).toBe(false);
    mockSpawnSync.mockReturnValue({ status: 0 });
  });

  it("probes with exactly `--version` and no other argument", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue({ status: 0 });

    hasTool("tsc", mockSpawnSync);

    expect(mockSpawnSync.mock.calls[0]![0]).toBe("tsc");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["--version"]);
  });
});

describe("requireTools()", () => {
  it("passes when every tool is present", () => {
    mockSpawnSync.mockReturnValue({ status: 0 });
    expect(() => requireTools({ cargo: "install rust", node: "install node" }, mockSpawnSync)).not.toThrow();
  });

  const cases = [
    { name: "first tool missing", statuses: [1, 0], expected: "cargo not found — install rust" },
    { name: "second tool missing", statuses: [0, 1], expected: "node not found — install node" },
  ];
  for (const { name, statuses, expected } of cases) {
    it(`throws the exact hint message when ${name}`, () => {
      let i = 0;
      mockSpawnSync.mockImplementation(() => ({ status: statuses[i++] ?? 0 }));
      expect(() => requireTools({ cargo: "install rust", node: "install node" }, mockSpawnSync)).toThrow(expected);
      mockSpawnSync.mockReturnValue({ status: 0 });
    });
  }
});

describe("insertPath()", () => {
  const present = process.cwd();
  const missing = "/no/such/forge/cli/dir";
  let original: string | undefined;

  beforeEach(() => {
    original = process.env.PATH;
  });
  afterEach(() => {
    process.env.PATH = original;
  });

  it("prepends a present dir that is absent from PATH", () => {
    process.env.PATH = "/usr/bin";
    insertPath(present);
    expect(process.env.PATH).toBe(`${present}${delimiter}/usr/bin`);
  });

  it("is idempotent — a second call is a no-op", () => {
    process.env.PATH = "/usr/bin";
    insertPath(present);
    const afterFirst = process.env.PATH;
    insertPath(present);
    expect(process.env.PATH).toBe(afterFirst);
  });

  it("is a no-op for a non-existent dir", () => {
    process.env.PATH = "/usr/bin";
    insertPath(missing);
    expect(process.env.PATH).toBe("/usr/bin");
  });

  it("is a no-op when the dir is already present", () => {
    process.env.PATH = `${present}${delimiter}/usr/bin`;
    insertPath(present);
    expect(process.env.PATH).toBe(`${present}${delimiter}/usr/bin`);
  });

  it("is a no-op for an empty dir string", () => {
    process.env.PATH = "/usr/bin";
    insertPath("");
    expect(process.env.PATH).toBe("/usr/bin");
  });
});

describe("isCommandRunnable() and hasTool() — against real processes", () => {
  const MISSING = "forge-no-such-binary-9f3a";

  it("returns true for a command that really exits zero", () => {
    expect(isCommandRunnable("node", ["--version"])).toBe(true);
  });

  it("returns false for a command that really exits non-zero", () => {
    expect(isCommandRunnable("node", ["--no-such-flag-9f3a"])).toBe(false);
  });

  it("returns false, without throwing, for a command that does not exist", () => {
    expect(isCommandRunnable(MISSING, ["--version"])).toBe(false);
  });

  it("keeps hasTool answering true for a tool that is present", () => {
    expect(hasTool("node")).toBe(true);
  });

  it("keeps hasTool answering false for a tool that is absent", () => {
    expect(hasTool(MISSING)).toBe(false);
  });
});

describe("shellQuote", () => {
  it("gives back each value as one argument from a POSIX shell, a space, a quote and a dollar included", () => {
    const values = ["plain", "src/my app/env.ts", "it's", "$HOME", 'a"b', "", "'"];
    const argv = (spawnSync("sh", ["-c", `printf '%s\\0' ${values.map(shellQuote).join(" ")}`], { encoding: "utf-8" }).stdout ?? "")
      .split("\0")
      .slice(0, -1);
    expect(argv).toEqual(values);
  });
});
