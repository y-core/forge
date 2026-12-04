import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CallableCommand, CommandBase } from "../../../src/tooling/cli/types";
import { renderCanon } from "../catalogue/render";
import { createCatalogueCommand } from "./catalogue";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(): CommandBase {
  const root = createCommand({ name: "warden" });
  createCatalogueCommand(root);
  return root;
}

function catalogueCommand(): CallableCommand {
  const found = tree().commands.find((command) => command.name === "catalogue");
  if (found === undefined) throw new Error("the catalogue command is not mounted");
  return found as CallableCommand;
}

function repoAt(...segments: string[]): string {
  const base = mkdtempSync(join(tmpdir(), "warden-catalogue-"));
  roots.push(base);
  const root = join(base, ...segments);
  mkdirSync(join(root, "warden"), { recursive: true });
  return root;
}

describe("warden catalogue --write", () => {
  it("writes into the repository `--root` names, not into the installed package", async () => {
    const root = repoAt("consumer");

    await catalogueCommand().run?.([], { root, write: true });

    expect(readFileSync(join(root, "warden/CATALOGUE.md"), "utf-8")).toBe(renderCanon());
  });

  // The defect this guards: resolving against the library's own root wrote a consumer's catalogue
  // into their dependency, and the failing gate's remedy was the command that did it.
  it("refuses a target inside node_modules rather than mutating a dependency", () => {
    const root = repoAt("node_modules", "@y-core", "forge");

    expect(() => {
      void catalogueCommand().run?.([], { root, write: true });
    }).toThrow(CliError);
    expect(existsSync(join(root, "warden/CATALOGUE.md"))).toBe(false);
  });
});

describe("warden catalogue", () => {
  it("prints the rendered canon byte for byte and writes nothing", async () => {
    const root = repoAt("printed");
    const written: string[] = [];
    const stdout = process.stdout as unknown as { write: (data: string) => boolean };
    const original = stdout.write;
    stdout.write = (data) => {
      written.push(data);
      return true;
    };

    try {
      await catalogueCommand().run?.([], { root });
    } finally {
      stdout.write = original;
    }

    expect(written).toEqual([renderCanon()]);
    expect(existsSync(join(root, "warden/CATALOGUE.md"))).toBe(false);
  });
});
