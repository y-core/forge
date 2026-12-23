import { afterAll, describe, expect, it } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "./checks/gate.fixture";
import { digestSecretFiles } from "./secret-file-stamp";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string> = {}): string {
  const root = gateFixtureRoot(files, "forge-secret-stamp-");
  roots.push(root);
  return root;
}

describe("digestSecretFiles", () => {
  it("changes when a stray `.dev.vars`, `.secrets.local.json` or `.env*` file appears", () => {
    const root = fixtureRoot({ "wrangler.jsonc": "{}\n" });
    const before = digestSecretFiles(root);
    const after = ["dev.vars", ".dev.vars", ".secrets.local.json", ".env.local"].map((name) => {
      writeFileSync(join(root, name), "A=1\n");
      return digestSecretFiles(root);
    });

    expect([before === after[0], new Set([before, ...after.slice(1)]).size]).toEqual([true, 4]);
  });

  it("changes when an `.env` file gains a key, and keeps when only a value changes", () => {
    const root = fixtureRoot({ ".env": "API_TOKEN=first\n" });
    const first = digestSecretFiles(root);
    writeFileSync(join(root, ".env"), "API_TOKEN=second\n");
    const revalued = digestSecretFiles(root);
    writeFileSync(join(root, ".env"), "API_TOKEN=second\nAUTH_KEY=k\n");

    expect([revalued === first, digestSecretFiles(root) === first]).toEqual([true, false]);
  });

  it("changes with `WRANGLER_BUILD_CONDITIONS`, whether an `.env` file sets it or the shell exports it", () => {
    const root = fixtureRoot({ ".env": "WRANGLER_BUILD_CONDITIONS=workerd\n" });
    const plain = digestSecretFiles(root, {});
    writeFileSync(join(root, ".env"), "WRANGLER_BUILD_CONDITIONS=forge-dev\n");
    const armedFile = digestSecretFiles(root, {});

    expect([armedFile === plain, digestSecretFiles(root, { WRANGLER_BUILD_CONDITIONS: "forge-dev" }) === armedFile]).toEqual([false, false]);
  });

  it("changes when an `.env` file arms `WRANGLER_BUILD_CONDITIONS` in a form only dotenv's grammar reads", () => {
    const digestOf = (text: string) => digestSecretFiles(fixtureRoot({ ".env": text }));

    expect(digestOf("WRANGLER_BUILD_CONDITIONS: forge-dev\n")).not.toBe(digestOf("WRANGLER_BUILD_CONDITIONS: workerd\n"));
    expect(digestOf('WRANGLER_BUILD_CONDITIONS="workerd,\nforge-dev"\n')).not.toBe(digestOf('WRANGLER_BUILD_CONDITIONS="workerd,\nx"\n'));
  });

  it("never carries a value into the digest, so it is the same whatever the secret is", () => {
    const one = fixtureRoot({ ".env": "API_TOKEN=one\n", ".dev.vars": "API_TOKEN=one\n" });
    const two = fixtureRoot({ ".env": "API_TOKEN=two\n", ".dev.vars": "API_TOKEN=two\n" });

    expect(digestSecretFiles(one)).toBe(digestSecretFiles(two));
  });

  it("tells a dangling `.env` link from a readable file, and digests a missing directory as empty", () => {
    const root = fixtureRoot();
    const empty = digestSecretFiles(root);
    symlinkSync(join(root, "gone"), join(root, ".env"));

    expect([digestSecretFiles(root) === empty, digestSecretFiles(join(root, "missing")) === empty]).toEqual([false, true]);
  });
});
