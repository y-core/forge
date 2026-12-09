import { describe, expect, it } from "bun:test";

import { addCommand, createCommand } from "./command";
import { execute } from "./execute";
import type { CliIO, CommandBase } from "./types";

class ExitSignal extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`exit(${code})`);
    this.code = code;
  }
}

function makeIO() {
  const out: string[] = [];
  const err: string[] = [];
  const state = { exitCode: null as number | null };
  const io: CliIO = {
    stdout: (msg) => {
      out.push(msg);
    },
    stderr: (msg) => {
      err.push(msg);
    },
    exit: (code) => {
      state.exitCode = code;
      throw new ExitSignal(code);
    },
  };
  return { io, out, err, state };
}

async function run(cmd: CommandBase, argv: string[], io: CliIO): Promise<void> {
  try {
    await execute(cmd, argv, io);
  } catch (e) {
    if (!(e instanceof ExitSignal)) throw e;
  }
}

describe("execute()", () => {
  it("calls run handler with no args", async () => {
    let called = false;
    const cmd = createCommand({
      name: "root",
      run: () => {
        called = true;
      },
    });
    const { io } = makeIO();
    await run(cmd, [], io);
    expect(called).toBe(true);
  });

  it("passes parsed flags to run handler", async () => {
    let received: Record<string, unknown> = {};
    const cmd = createCommand({
      name: "root",
      flags: { verbose: { type: "boolean", short: "v" } },
      run: (_args, flags) => {
        received = flags;
      },
    });
    const { io } = makeIO();
    await run(cmd, ["-v"], io);
    expect(received.verbose).toBe(true);
  });

  it("passes positional args to run handler", async () => {
    let received: string[] = [];
    const cmd = createCommand({
      name: "root",
      args: { kind: "min", min: 1 },
      run: (args) => {
        received = args;
      },
    });
    const { io } = makeIO();
    await run(cmd, ["foo", "bar"], io);
    expect(received).toEqual(["foo", "bar"]);
  });

  it("routes to the correct subcommand", async () => {
    let ran = "none";
    const root = createCommand({ name: "root" });
    const sub = createCommand({
      name: "sub",
      run: () => {
        ran = "sub";
      },
    });
    addCommand(root, sub);
    const { io } = makeIO();
    await run(root, ["sub"], io);
    expect(ran).toBe("sub");
  });

  it("routes to nested subcommand", async () => {
    let ran = "none";
    const root = createCommand({ name: "root" });
    const mid = createCommand({ name: "mid" });
    const leaf = createCommand({
      name: "leaf",
      run: () => {
        ran = "leaf";
      },
    });
    addCommand(root, mid);
    addCommand(mid, leaf);
    const { io } = makeIO();
    await run(root, ["mid", "leaf"], io);
    expect(ran).toBe("leaf");
  });

  it("prints help for --help flag", async () => {
    const cmd = createCommand({ name: "mytool", description: "My great tool" });
    const { io, out } = makeIO();
    await run(cmd, ["--help"], io);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("My great tool");
  });

  it("treats --help past a -- terminator as an argument rather than a flag", async () => {
    let received: string[] = [];
    const cmd = createCommand({
      name: "mytool",
      description: "My great tool",
      args: { kind: "exact", count: 1 },
      run: (args) => void (received = args),
    });
    const { io, out } = makeIO();

    await run(cmd, ["--", "--help"], io);

    expect(out).toEqual([]);
    expect(received).toEqual(["--help"]);
  });

  it("prints help for --help on a command with a required flag, rather than refusing the missing flag", async () => {
    const cmd = createCommand({ name: "mytool", description: "My great tool", flags: { x: { type: "string", required: true } }, run: () => {} });
    const { io, out, err, state } = makeIO();
    await run(cmd, ["--help"], io);
    expect([out.length, err, state.exitCode]).toEqual([1, [], null]);
    expect(out[0]).toContain("My great tool");
  });

  it("prints help for -h flag", async () => {
    const cmd = createCommand({ name: "mytool", description: "My great tool" });
    const { io, out } = makeIO();
    await run(cmd, ["-h"], io);
    expect(out[0]).toContain("My great tool");
  });

  it("prints help when group command called with no subcommand", async () => {
    const root = createCommand({ name: "root" });
    addCommand(root, createCommand({ name: "sub" }));
    const { io, out } = makeIO();
    await run(root, [], io);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("Usage:");
  });

  it("writes to stderr and exits(1) on unknown flag", async () => {
    const cmd = createCommand({ name: "root", run: () => {} });
    const { io, err, state } = makeIO();
    await run(cmd, ["--nonexistent"], io);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain("Error:");
    expect(state.exitCode).toBe(1);
  });

  it("writes to stderr and exits(1) on invalid arg count", async () => {
    const cmd = createCommand({ name: "root", args: { kind: "exact", count: 2 }, run: () => {} });
    const { io, err, state } = makeIO();
    await run(cmd, ["only-one"], io);
    expect(err[0]).toContain("Error:");
    expect(state.exitCode).toBe(1);
  });

  it("writes to stderr and exits(1) for missing-command (no run, no subcommands)", async () => {
    const cmd = createCommand({ name: "root" });
    const { io, err, state } = makeIO();
    await run(cmd, [], io);
    expect(err[0]).toContain("Error:");
    expect(state.exitCode).toBe(1);
  });

  it("prints a plain Error thrown by a run handler as the same one line a CliError gets, and exits(1)", async () => {
    const cmd = createCommand({
      name: "root",
      run: () => {
        throw new Error("boom");
      },
    });
    const { io, err, state } = makeIO();
    await run(cmd, [], io);
    expect(err).toEqual(["Error: boom"]);
    expect(state.exitCode).toBe(1);
  });

  it("awaits async run handlers", async () => {
    let resolved = false;
    const cmd = createCommand({
      name: "root",
      run: async () => {
        await Promise.resolve();
        resolved = true;
      },
    });
    const { io } = makeIO();
    await run(cmd, [], io);
    expect(resolved).toBe(true);
  });

  it("inherits persistent flags from parent across subcommand boundary", async () => {
    let received: Record<string, unknown> = {};
    const root = createCommand({ name: "root", flags: { debug: { type: "boolean", persistent: true } } });
    const sub = createCommand({
      name: "sub",
      run: (_args, flags) => {
        received = flags;
      },
    });
    addCommand(root, sub);
    const { io } = makeIO();
    await run(root, ["sub", "--debug"], io);
    expect(received.debug).toBe(true);
  });
});

describe("a word that is not a subcommand", () => {
  function tree() {
    const root = createCommand({ name: "forge" });
    addCommand(root, createCommand({ name: "verify", description: "Run the gate" }));
    addCommand(root, createCommand({ name: "release", description: "Cut a release" }));
    return root;
  }

  it("names the near miss instead of reporting an unwanted argument", async () => {
    const { io, err, state } = makeIO();
    await run(tree(), ["verfy"], io);
    expect(err).toEqual(['Error: Unknown command "verfy" for "forge". Did you mean "verify"?']);
    expect(state.exitCode).toBe(1);
  });

  it("says the word is unknown even when nothing is close to it", async () => {
    const { io, err } = makeIO();
    await run(tree(), ["deploy"], io);
    expect(err).toEqual(['Error: Unknown command "deploy" for "forge".']);
  });

  it("leaves a command that takes arguments alone", async () => {
    const seen: string[][] = [];
    const root = createCommand({ name: "forge" });
    const release = createCommand({ name: "release", args: { kind: "range", min: 0, max: 1 }, run: (args) => void seen.push(args) });
    addCommand(root, release);
    addCommand(root, createCommand({ name: "verify" }));
    const { io, err } = makeIO();
    await run(root, ["release", "minor"], io);
    expect(err).toEqual([]);
    expect(seen).toEqual([["minor"]]);
  });
});

describe("execute() — the color flags", () => {
  function capture(): { root: CommandBase; seen: { args: string[]; level: number }[] } {
    const seen: { args: string[]; level: number }[] = [];
    const root = createCommand({ name: "app", description: "app" });
    addCommand(
      root,
      createCommand({
        name: "go",
        description: "go",
        args: { kind: "max", max: 2 },
        run: (args, _flags, ctx) => {
          seen.push({ args, level: ctx?.out.level ?? -1 });
        },
      }),
    );
    return { root, seen };
  }

  it("accepts `--no-color` and `--color=<when>` on any command, and leaves them out of its flags", async () => {
    for (const flag of ["--no-color", "--color=never", "--color=always", "--color"]) {
      const { root, seen } = capture();
      const { io, err, state } = makeIO();
      await run(root, ["go", flag, "a"], io);

      expect({ err, exit: state.exitCode, args: seen[0]?.args }).toEqual({ err: [], exit: null, args: ["a"] });
    }
  });

  it("turns color off under `--no-color`", async () => {
    const { root, seen } = capture();
    await run(root, ["go", "--no-color"], makeIO().io);

    expect(seen[0]?.level).toBe(0);
  });

  it("passes a color flag after `--` through as data", async () => {
    const { root, seen } = capture();
    await run(root, ["go", "--", "--no-color"], makeIO().io);

    expect(seen[0]?.args).toEqual(["--no-color"]);
  });
});

describe("execute() — an error naming the operator's input", () => {
  it("prints a control character in the message as an escape, so a stray sequence cannot drive the terminal", async () => {
    const root = createCommand({ name: "app", description: "app" });
    addCommand(root, createCommand({ name: "go", description: "go", run: () => {} }));
    const { io, err } = makeIO();
    await run(root, ["\u001b[2Jgo"], io);

    expect(err).toEqual(['Error: Unknown command "\\u001b[2Jgo" for "app".']);
  });
});
