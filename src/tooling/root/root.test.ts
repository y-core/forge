import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CliError } from "../cli/errors";
import { execute } from "../cli/execute";
import { createRootCommand, readStatedRoot } from "./root";

const FIRST_PARTY = ["verify", "red-proof", "release", "curate", "cf", "assets", "db", "auth"];
const kernel = resolve(import.meta.dir, "../cli/command.ts");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function project(name: string | null, exported = (command: string) => `[${command}]`): string {
  const root = mkdtempSync(join(tmpdir(), "forge-root-"));
  roots.push(root);
  if (name !== null) {
    mkdirSync(join(root, "config"));
    const source = `import { createCommand } from "${kernel}";\nexport const commands = ${exported(`createCommand({ name: "${name}" })`)};\n`;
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

  it("refuses a command table that is not an array of commands, naming the file", async () => {
    const refusal = new CliError(
      "invalid-args",
      "config/commands.config.ts must export `commands`, an array of commands each built with `createCommand`",
    );
    await expect(createRootCommand(project("greet", (command) => command))).rejects.toThrow(refusal);
    await expect(createRootCommand(project("greet", () => '[{ name: "greet" }]'))).rejects.toThrow(refusal);
    const defaultOnly = project("greet");
    writeFileSync(join(defaultOnly, "config/commands.config.ts"), "export default [];\n", "utf-8");
    await expect(createRootCommand(defaultOnly)).rejects.toThrow(
      "`config/commands.config.ts` has no `commands` export — a command table module must export the value it holds as `commands`.",
    );
  });

  it("refuses an app command that collides with a first-party name rather than shadowing it", async () => {
    await expect(createRootCommand(project("verify"))).rejects.toThrow('Duplicate command name: "verify"');
  });
});

describe("the forge binary's tree", () => {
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

describe("readStatedRoot()", () => {
  it("reads both spellings of --root, so the binary loads the command table from the root the run names", () => {
    expect(readStatedRoot(["verify", "--root", "/app"])).toBe("/app");
    expect(readStatedRoot(["verify", "--root=/app"])).toBe("/app");
  });

  it("answers undefined when the run states no root, leaving the install path to derive it", () => {
    expect(readStatedRoot(["verify", "--list"])).toBeUndefined();
  });
});

describe("the forge binary's tree — forge cf apply", () => {
  it("wires the migrate step from tooling/db, so the plan holds all five steps", async () => {
    const names = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ENV", "WORKERS_CI"] as const;
    const saved = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) delete process.env[name];
    const app = project(null);
    const config = join(app, "wrangler.jsonc");
    // An armed build command is refused before wrangler is spawned, so the deploy step's judgment runs no wrangler here.
    writeFileSync(config, JSON.stringify({ name: "w", compatibility_date: "2026-01-01", build: { command: "forge cf build --dev" } }), "utf-8");
    const out: string[] = [];
    const exits: number[] = [];
    const io = {
      stdout: (message: string) => void out.push(message),
      stderr: () => undefined,
      exit: (code: number): never => {
        exits.push(code);
        throw new Error(`exit ${code}`);
      },
    };
    try {
      await execute(await createRootCommand(app), ["cf", "apply", "--json", "--config", config, "--site", join(app, "missing.site.ts")], io).catch(
        () => undefined,
      );
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const report = JSON.parse(out.join("\n")) as { steps: { step: string; status: string; detail?: string }[] };
    expect([report.steps.map((step) => step.step), exits[0]]).toEqual([["secrets", "sync", "zone", "migrate", "deploy"], 1]);
    expect(report.steps.map((step) => step.status)).toEqual(["skipped", "blocked", "blocked", "skipped", "blocked"]);
    expect(report.steps[3]?.detail).toEndWith("declares no d1_databases");
  });
});
