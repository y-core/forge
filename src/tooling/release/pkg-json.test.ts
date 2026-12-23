import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packageWithVersion, readPackageVersion, readRepositoryUrl, updatePackageVersion } from "./pkg-json";
import { ReleaseError } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function project(manifest?: string): string {
  const root = mkdtempSync(join(tmpdir(), "forge-pkg-json-"));
  roots.push(root);
  if (manifest !== undefined) writeFileSync(join(root, "package.json"), manifest, "utf-8");
  return root;
}

function refusal(run: () => unknown): { kind: string; message: string } | null {
  try {
    run();
  } catch (error) {
    if (error instanceof ReleaseError) return { kind: error.kind, message: error.message };
    throw error;
  }
  return null;
}

describe("readPackageVersion()", () => {
  it("returns the version field from package.json", () => {
    expect(readPackageVersion(project(JSON.stringify({ name: "pkg", version: "1.2.3" })))).toBe("1.2.3");
  });

  it("throws invalid-version when no version field is present", () => {
    const root = project(JSON.stringify({ name: "pkg" }));
    expect(refusal(() => readPackageVersion(root))).toEqual({ kind: "invalid-version", message: `No version field in ${root}/package.json` });
  });

  it("throws invalid-version when package.json cannot be read", () => {
    expect(refusal(() => readPackageVersion(project()))?.kind).toBe("invalid-version");
  });
});

describe("packageWithVersion()", () => {
  it("replaces the version value alone, keeping an inline array and the rest of the file byte for byte", () => {
    const raw = '{\n  "name": "pkg",\n  "version": "1.0.0",\n  "files": ["src", "docs"],\n  "nested": { "version": "9.9.9" }\n}\n';
    expect(packageWithVersion(raw, "1.1.0")).toBe(
      '{\n  "name": "pkg",\n  "version": "1.1.0",\n  "files": ["src", "docs"],\n  "nested": { "version": "9.9.9" }\n}\n',
    );
  });

  it("refuses a manifest holding no top-level version, or two", () => {
    const expected = { kind: "manifest-malformed", message: "package.json does not hold exactly one top-level string `version`." };
    expect([
      refusal(() => packageWithVersion('{ "name": "pkg" }', "1.1.0")),
      refusal(() => packageWithVersion('{ "version": "1.0.0", "version": "1.0.1" }', "1.1.0")),
    ]).toEqual([expected, expected]);
  });
});

describe("updatePackageVersion()", () => {
  it("writes the new version and leaves every other byte as it was", () => {
    const root = project('{\n    "name": "pkg",\n    "version": "1.0.0",\n    "keywords": ["a", "b"]\n}');
    updatePackageVersion(root, "1.1.0");
    expect(readFileSync(join(root, "package.json"), "utf-8")).toBe('{\n    "name": "pkg",\n    "version": "1.1.0",\n    "keywords": ["a", "b"]\n}');
  });

  it("throws pkg-update when package.json cannot be read", () => {
    const root = project();
    expect(refusal(() => updatePackageVersion(root, "1.3.0"))?.kind).toBe("pkg-update");
  });

  it("throws pkg-update when package.json cannot be written", () => {
    const root = project(JSON.stringify({ name: "pkg", version: "1.0.0" }));
    chmodSync(join(root, "package.json"), 0o444);
    expect(refusal(() => updatePackageVersion(root, "1.3.0"))?.kind).toBe("pkg-update");
  });
});

describe("readRepositoryUrl()", () => {
  const baseFor = (repository: unknown): string | null => readRepositoryUrl(project(JSON.stringify({ repository })));

  it("rewrites each known repository form to its https base", () => {
    expect(
      [
        "git+https://github.com/owner/repo.git",
        { type: "git", url: "https://gitlab.com/owner/repo" },
        "git@github.com:owner/repo.git",
        "git+ssh://git@github.com/owner/repo.git",
        "ssh://git@example.com:2222/owner/repo",
        "git://github.com/owner/repo.git",
        "owner/repo",
        "github:owner/repo",
        "gitlab:owner/repo",
        "bitbucket:owner/repo",
      ].map(baseFor),
    ).toEqual([
      "https://github.com/owner/repo",
      "https://gitlab.com/owner/repo",
      "https://github.com/owner/repo",
      "https://github.com/owner/repo",
      "https://example.com/owner/repo",
      "https://github.com/owner/repo",
      "https://github.com/owner/repo",
      "https://github.com/owner/repo",
      "https://gitlab.com/owner/repo",
      "https://bitbucket.org/owner/repo",
    ]);
  });

  it("answers null for a form with no https base, so no compare link is written", () => {
    expect(
      [
        "http://github.com/owner/repo",
        "file:///srv/repo.git",
        "https://user:secret@github.com/owner/repo",
        "https://user@github.com/owner/repo",
        "https://:secret@github.com/owner/repo",
        "https://github.com/owner/repo?token=secret",
        "https://github.com/owner/repo#readme",
        "javascript:alert(1)",
        "",
        7,
        undefined,
      ].map(baseFor),
    ).toEqual(Array.from({ length: 11 }, () => null));
  });

  it("answers null when package.json does not parse", () => {
    expect(readRepositoryUrl(project("{"))).toBeNull();
  });
});
