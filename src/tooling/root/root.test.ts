import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { execute } from "../cli/execute";
import { createRootCommand, statedRoot } from "./root";

// `verify`, `release` and `curate` are bare verbs whose object is the repository; `cf` and `assets`
// are domain nouns under which the verb and object are both named. That split is the tree's whole rule.
const FIRST_PARTY = ["verify", "release", "curate", "cf", "assets", "db"];
const KERNEL = resolve(import.meta.dir, "../cli/command.ts");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A throwaway project root, optionally carrying a `config/commands.config.ts` declaring one command. */
function project(name: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "forge-root-"));
  roots.push(root);
  if (name !== null) {
    mkdirSync(join(root, "config"));
    const source = `import { createCommand } from "${KERNEL}";\nexport default [createCommand({ name: "${name}" })];\n`;
    writeFileSync(join(root, "config/commands.config.ts"), source, "utf-8");
  }
  return root;
}

describe("createRootCommand()", () => {
  it("attaches every first-party command, since the binary is the only entry point they now have", async () => {
    const root = await createRootCommand(project(null));

    expect(root.commands.map((c) => c.name)).toEqual(FIRST_PARTY);
  });

  it("is named for the binary, because the name is what --help prints", async () => {
    expect((await createRootCommand(project(null))).name).toBe("forge");
  });

  it("appends an app's own commands, so `forge <name>` runs them", async () => {
    const root = await createRootCommand(project("greet"));

    expect(root.commands.map((c) => c.name)).toEqual([...FIRST_PARTY, "greet"]);
  });

  // Shadowing `verify` would silently replace the gate, which is the one command a repository most
  // needs to be the one forge shipped.
  it("refuses an app command that collides with a first-party name rather than shadowing it", async () => {
    await expect(createRootCommand(project("verify"))).rejects.toThrow('Duplicate command name: "verify"');
  });
});

describe("the forge binary's tree", () => {
  // Built with no argument, exactly as bin.ts builds it: the working directory is never a stated root (BUILD_TOOLING.md §2h).
  it("refuses `verify` with no --root outside an install, rather than running in the working directory", async () => {
    const errors: string[] = [];
    const io = {
      stdout: () => undefined,
      stderr: (message: string) => void errors.push(message),
      exit: (code: number): never => {
        throw new Error(`exit ${code}`);
      },
    };

    await expect(execute(await createRootCommand(), ["verify", "--list"], io)).rejects.toThrow("exit 1");
    expect(errors.join("\n")).toContain("Cannot determine the application root");
  });
});

describe("statedRoot()", () => {
  it("reads both spellings of --root, so the binary loads the command table from the root the run names", () => {
    expect(statedRoot(["verify", "--root", "/app"])).toBe("/app");
    expect(statedRoot(["verify", "--root=/app"])).toBe("/app");
  });

  it("answers undefined when the run states no root, leaving the install path to derive it", () => {
    expect(statedRoot(["verify", "--list"])).toBeUndefined();
  });
});
