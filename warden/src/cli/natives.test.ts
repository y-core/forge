import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CliError } from "../../../src/tooling/cli/errors";
import { listNativeBindings, readDeclaredVersion, listNativeExecutables, readInstalledVersion } from "./natives";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf-8");
  }
  return root;
}

describe("listNativeBindings()", () => {
  it("spells each family's platform suffix the way that family does", () => {
    expect(listNativeBindings("darwin-arm64")).toEqual([
      { parent: "oxlint", pkg: "@oxlint/binding-darwin-arm64" },
      { parent: "oxlint-tsgolint", pkg: "@oxlint-tsgolint/darwin-arm64" },
    ]);
  });
});

describe("listNativeExecutables()", () => {
  it("names only what is spawned as a process", () => {
    expect(listNativeExecutables("linux-x64")).toEqual(["node_modules/@oxlint-tsgolint/linux-x64/tsgolint"]);
  });
});

describe("readDeclaredVersion()", () => {
  it("strips the range prefix from a dependency or a devDependency", () => {
    const root = tree({ "package.json": '{"dependencies":{"oxlint":"^1.2.3"},"devDependencies":{"oxfmt":"~4.5.6"}}' }, "warden-declared-");

    expect(readDeclaredVersion(root, "oxlint")).toBe("1.2.3");
    expect(readDeclaredVersion(root, "oxfmt")).toBe("4.5.6");
  });

  it("returns null for a package the repository does not declare", () => {
    const root = tree({ "package.json": "{}" }, "warden-undeclared-");

    expect(readDeclaredVersion(root, "oxlint")).toBeNull();
  });

  it("refuses a directory that is not a repository root", () => {
    const noRoot = mkdtempSync(join(tmpdir(), "warden-noroot-"));
    roots.push(noRoot);
    expect(() => readDeclaredVersion(noRoot, "oxlint")).toThrow("run this from a repository root");
  });

  it("names a manifest it cannot parse rather than raising a bare SyntaxError", () => {
    const root = tree({ "package.json": '{"dependencies":' }, "warden-unparseable-");

    expect(() => readDeclaredVersion(root, "oxlint")).toThrow(CliError);
    expect(() => readDeclaredVersion(root, "oxlint")).toThrow(`${join(root, "package.json")} is not valid JSON`);
  });
});

describe("readInstalledVersion()", () => {
  it("reads the version out of an unpacked package", () => {
    const root = tree({ "package.json": '{"version":"1.2.3"}' }, "warden-installed-");

    expect(readInstalledVersion(root)).toBe("1.2.3");
  });

  it("returns null for an absent directory and for a manifest it cannot parse", () => {
    const broken = tree({ "package.json": "{not json" }, "warden-broken-");

    expect(readInstalledVersion(join(tmpdir(), "warden-absent-package"))).toBeNull();
    expect(readInstalledVersion(broken)).toBeNull();
  });
});
