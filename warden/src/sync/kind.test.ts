import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliError } from "../../../src/tooling/cli/errors";
import { readKind, resolveKind, resolveKindSource } from "./kind";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function repoWith(manifest: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "warden-kind-"));
  roots.push(root);
  if (manifest !== null) writeFileSync(join(root, "package.json"), manifest, "utf-8");
  return root;
}

describe("readKind()", () => {
  it("reads the warden key", () => {
    expect(readKind({ warden: { kind: "apps" } })).toBe("apps");
  });

  it("ignores a kind under any key but warden", () => {
    expect(readKind({ governance: { kind: "libs" } })).toBeUndefined();
  });

  it.each(["lib", "docs", "", null])("refuses a declared kind of %j, which is neither tree", (kind) => {
    expect(() => readKind({ warden: { kind } })).toThrow(
      `package.json's \`warden.kind\` is ${JSON.stringify(kind)} — declare "libs" or "apps", or delete the key to take "apps"`,
    );
  });

  it("returns undefined for a manifest declaring neither key", () => {
    expect(readKind({})).toBeUndefined();
  });
});

describe("resolveKind()", () => {
  it("takes the flag over the manifest", () => {
    expect(resolveKind(repoWith('{"warden":{"kind":"libs"}}'), "apps")).toBe("apps");
  });

  it("reads the manifest when no flag is passed", () => {
    expect(resolveKind(repoWith('{"warden":{"kind":"libs"}}'))).toBe("libs");
  });

  it("refuses an unknown flag value by name", () => {
    expect(() => resolveKind(repoWith('{"warden":{"kind":"libs"}}'), "docs")).toThrow('unknown kind "docs" — warden knows "libs" and "apps"');
  });

  it("defaults to apps when the manifest declares no tree", () => {
    expect(resolveKind(repoWith("{}"))).toBe("apps");
  });

  it("defaults to apps when there is no manifest at all", () => {
    expect(resolveKind(repoWith(null))).toBe("apps");
  });

  it("refuses a manifest whose kind is neither tree, and still takes the flag over it", () => {
    const root = repoWith('{"warden":{"kind":"lib"}}');

    expect(() => resolveKind(root)).toThrow(CliError);
    expect(resolveKind(root, "libs")).toBe("libs");
  });
});

describe("resolveKindSource()", () => {
  it("reports a flag-selected tree as coming from the flag", () => {
    expect(resolveKindSource(repoWith("{}"), "libs")).toEqual({ kind: "libs", source: "flag" });
  });

  it("reports a declared tree as coming from the manifest", () => {
    expect(resolveKindSource(repoWith('{"warden":{"kind":"libs"}}'))).toEqual({ kind: "libs", source: "manifest" });
  });

  it("reports an undeclared tree as defaulted, which is what makes the apps definitions visible", () => {
    expect(resolveKindSource(repoWith("{}"))).toEqual({ kind: "apps", source: "default" });
  });

  it("names the unparseable manifest rather than raising a bare SyntaxError", () => {
    const root = repoWith('{"warden":');

    expect(() => resolveKindSource(root)).toThrow(new RegExp(`${join(root, "package.json").replace(/[\\/]/g, "\\$&")} is not valid JSON`));
    expect(() => resolveKindSource(root)).toThrow(CliError);
  });

  it("still refuses an unknown flag value, which is a typo rather than an omission", () => {
    expect(() => resolveKindSource(repoWith("{}"), "docs")).toThrow('unknown kind "docs" — warden knows "libs" and "apps"');
  });
});
