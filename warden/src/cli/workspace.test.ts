import { afterAll, describe, expect, it } from "bun:test";

import { execute } from "../../../src/tooling/cli/execute";
import type { CliIO, Command } from "../../../src/tooling/cli/types";
import { hostFixture } from "../workflow/repo.fixture";
import { createWardenCommands } from "./commands";
import { createWorkspaceCommand } from "./workspace";

const fixture = hostFixture();
afterAll(() => fixture.remove());

async function run(argv: string[]): Promise<{ err: string[]; code: number | null }> {
  const err: string[] = [];
  let code: number | null = null;
  const io: CliIO = {
    stdout: () => {},
    stderr: (message) => err.push(message),
    exit: ((status: number) => {
      code = status;
    }) as CliIO["exit"],
  };
  const { log, error } = console;
  console.log = () => {};
  console.error = (...parts: unknown[]) => err.push(parts.join(" "));
  try {
    await execute(createWardenCommands(), argv, io);
  } finally {
    console.log = log;
    console.error = error;
  }
  return { err, code };
}

function thrown(argv: string[], cwd = fixture.host, flags: Record<string, string> = {}): unknown {
  const command = createWorkspaceCommand({ cwd, workRoot: fixture.workRoot }) as Command;
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    void command.run?.(argv, flags);
    return undefined;
  } catch (caught) {
    return caught;
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("warden workspace", () => {
  it("is registered, and refuses four arguments or more before the script runs", async () => {
    expect(createWardenCommands().commands.map((command) => command.name)).toContain("workspace");
    for (const extra of [
      ["a", "b", "c", "d"],
      ["review", "a", "b", "c", "d"],
    ]) {
      const { err, code } = await run(["workspace", ...extra]);
      expect(code).toBe(1);
      expect(err.at(-1)).toContain(`got ${String(extra.length)}`);
    }
  });

  it("runs the workspace script with --from handed on, throwing invalid-args on its usage exit and external when it stops", () => {
    expect(thrown([])).toBeUndefined();
    expect(thrown(["task", "feat-1"])).toBeUndefined();
    expect(thrown(["task", "bug-1"], fixture.host, { from: "main" })).toBeUndefined();
    expect(thrown(["task", "bug-2"], fixture.host, { from: "trunk" })).toMatchObject({ kind: "invalid-args", message: "workspace stopped" });
    expect(thrown(["task"])).toMatchObject({ kind: "invalid-args", message: "workspace stopped" });
    expect(thrown(["task", "../x"])).toMatchObject({ kind: "external", message: "workspace stopped" });
    expect(thrown([], "/")).toMatchObject({ kind: "external", message: "workspace stopped" });
  });

  it("declares --from, so a command line naming it fails only on the argument count", async () => {
    const { err, code } = await run(["workspace", "a", "b", "c", "d", "--from", "main"]);
    expect(code).toBe(1);
    expect(err.at(-1)).toContain("got 4");
    expect(err.join("\n")).not.toContain("Unknown flag");
  });
});
