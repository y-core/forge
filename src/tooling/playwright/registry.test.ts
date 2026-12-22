import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claimRunRegistry, createRegistryDir } from "./registry";

const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

interface Claim {
  readonly env: Record<string, string | undefined>;
  readonly makes: number;
  readonly removers: (() => void)[];
  readonly dir: string;
}

function claimWith(env: Record<string, string | undefined>, make: () => string): Claim {
  let makes = 0;
  const removers: (() => void)[] = [];
  const dir = claimRunRegistry(
    env,
    () => {
      makes++;
      return make();
    },
    (remove) => removers.push(remove),
  );
  return { env, makes, removers, dir };
}

function realDir(): string {
  const dir = createRegistryDir();
  made.push(dir);
  return dir;
}

describe("claimRunRegistry", () => {
  it("makes one directory with FORGE_PLAYWRIGHT_REGISTRY unset, names it in the env and hands onExit one remover", () => {
    const claim = claimWith({}, () => "/made");
    expect([claim.dir, claim.env["FORGE_PLAYWRIGHT_REGISTRY"], claim.makes, claim.removers.length]).toEqual(["/made", "/made", 1, 1]);
  });

  it("returns the directory the variable names, making and registering nothing", () => {
    const claim = claimWith({ FORGE_PLAYWRIGHT_REGISTRY: "/named" }, () => "/made");
    expect([claim.dir, claim.makes, claim.removers.length]).toEqual(["/named", 0, 0]);
  });

  it("makes a new directory when the variable is empty", () => {
    const claim = claimWith({ FORGE_PLAYWRIGHT_REGISTRY: "" }, () => "/made");
    expect([claim.dir, claim.env["FORGE_PLAYWRIGHT_REGISTRY"], claim.makes]).toEqual(["/made", "/made", 1]);
  });

  it("shares one directory between two claims against one env, as a runner and its workers do", () => {
    const env: Record<string, string | undefined> = {};
    let makes = 0;
    const make = (): string => `/made-${++makes}`;
    const first = claimRunRegistry(env, make, () => {});
    const second = claimRunRegistry(env, make, () => {});
    expect([first, second, makes]).toEqual(["/made-1", "/made-1", 1]);
  });

  it("makes a directory under the system temp directory that the remover deletes", () => {
    const claim = claimWith({}, realDir);
    const before = existsSync(claim.dir);
    for (const remove of claim.removers) remove();
    expect([claim.dir.startsWith(join(tmpdir(), "forge-registry-")), before, existsSync(claim.dir)]).toEqual([true, true, false]);
  });

  it("deletes only the directory it made, leaving a sibling under the same temp parent", () => {
    const sibling = realDir();
    const claim = claimWith({}, realDir);
    for (const remove of claim.removers) remove();
    expect([existsSync(claim.dir), existsSync(sibling)]).toEqual([false, true]);
  });
});
