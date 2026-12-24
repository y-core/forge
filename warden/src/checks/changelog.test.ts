import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { deriveChangelogSectionDigest, parseChangelog, promoteUnreleased } from "../../../src/tooling/gate/changelog";
import type { ChangelogDocument, VersionHeading } from "../../../src/tooling/gate/types";
import { checkChangelog, validateChangelog, validateUnreleasedBullets } from "./changelog";

const roots: string[] = [];
afterAll(() => {
  for (const tempRoot of roots) rmSync(tempRoot, { recursive: true, force: true });
});

const VALID = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "_Nothing yet._",
  "",
  "---",
  "",
  "## [1.2.0] — 2026-02-01",
  "",
  "Bodies are prose.",
  "",
  "---",
  "",
  "## [1.1.0] — 2026-01-01",
  "",
  "Bodies are prose.",
  "",
  "[1.2.0]: https://example.test/compare/v1.1.0...v1.2.0",
  "[1.1.0]: https://example.test/releases/v1.1.0",
  "",
].join("\n");

function root(source?: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), "forge-changelog-check-"));
  roots.push(dir);
  if (source !== undefined) writeFileSync(resolve(dir, "CHANGELOG.md"), source, "utf-8");
  return dir;
}

function messages(source: string | undefined, packageVersion = "1.2.0"): string[] {
  return checkChangelog({ root: root(source), packageVersion }).findings.map((finding) => finding.message);
}

function document(versions: VersionHeading[], linkRefs: string[]): ChangelogDocument {
  return { unreleased: { line: 2, body: [], empty: true }, versions, linkRefs };
}

function validate(versions: VersionHeading[], linkRefs: string[], packageVersion: string): string[] {
  return validateChangelog(document(versions, linkRefs), packageVersion, "CHANGELOG.md").map((finding) => finding.message);
}

describe("validateChangelog() — heading order", () => {
  it("accepts headings running newest first, dated newest first, matching package.json", () => {
    const versions = [
      { version: "1.2.0", date: "2026-02-01", line: 8, body: [] },
      { version: "1.1.0", date: "2026-01-01", line: 14, body: [] },
    ];

    expect(validate(versions, ["1.2.0", "1.1.0"], "1.2.0")).toEqual([]);
  });

  it("reports a version repeated lower down, naming the line it was first seen on", () => {
    const versions = [
      { version: "1.0.0", date: "2026-01-01", line: 5, body: [] },
      { version: "1.0.0", date: "2026-01-01", line: 9, body: [] },
    ];

    expect(validate(versions, ["1.0.0"], "1.0.0")).toEqual([
      "duplicate version `1.0.0` (first seen at line 6)",
      "`1.0.0` is not below `1.0.0` — versions run newest first",
    ]);
  });

  it("reports a lower heading carrying the higher version", () => {
    const versions = [
      { version: "1.0.0", date: "2026-02-01", line: 5, body: [] },
      { version: "2.0.0", date: "2026-01-01", line: 9, body: [] },
    ];

    expect(validate(versions, ["1.0.0", "2.0.0"], "1.0.0")).toEqual(["`2.0.0` is not below `1.0.0` — versions run newest first"]);
  });

  it("reports a lower heading dated after the one above it", () => {
    const versions = [
      { version: "2.0.0", date: "2026-01-01", line: 5, body: [] },
      { version: "1.0.0", date: "2026-02-01", line: 9, body: [] },
    ];

    expect(validate(versions, ["2.0.0", "1.0.0"], "2.0.0")).toEqual(["`1.0.0` is dated 2026-02-01, after `2.0.0` (2026-01-01) above it"]);
  });
});

describe("validateChangelog() — the package.json invariant", () => {
  it("reports a topmost heading that does not equal the packaged version", () => {
    const versions = [{ version: "1.0.0", date: "2026-01-01", line: 5, body: [] }];

    expect(validate(versions, ["1.0.0"], "2.0.0")).toEqual([
      "topmost released version `1.0.0` does not equal package.json's `2.0.0` — a released heading was hand-written, or a release was not completed. Move the body under `## [Unreleased]` and let the release command promote it.",
    ]);
  });

  it("warns rather than fails when there is no released heading to hold the packaged version against", () => {
    const findings = validateChangelog(document([], []), "1.0.0", "CHANGELOG.md");

    expect(findings).toEqual([
      { level: "warn", message: "no released version headings yet — the version-equality invariant cannot be checked", file: "CHANGELOG.md" },
    ]);
  });
});

describe("validateChangelog() — link reference definitions", () => {
  it("reports a definition naming a version no heading declares", () => {
    const versions = [{ version: "1.0.0", date: "2026-01-01", line: 5, body: [] }];

    expect(validate(versions, ["1.0.0", "9.9.9"], "1.0.0")).toEqual(["link definition `[9.9.9]` names a version with no heading"]);
  });

  it("warns about a heading with no definition, which renders as literal text", () => {
    const versions = [{ version: "1.0.0", date: "2026-01-01", line: 5, body: [] }];

    expect(validate(versions, [], "1.0.0")).toEqual(["`[1.0.0]` has no link reference definition — it renders as literal text"]);
  });
});

describe("validateUnreleasedBullets()", () => {
  const bullets = (...body: string[]) => {
    const parsed = parseChangelog(VALID.replace("_Nothing yet._", body.join("\n")));
    if (!parsed.ok) throw new Error(parsed.error.join("; "));
    return validateUnreleasedBullets(parsed.data, "CHANGELOG.md").map(({ line, message }) => `${line} ${message}`);
  };
  const advice = "keep what changed and what a consumer does about it; the detail belongs in the docs or the README";

  it("passes a bullet of three lines", () => {
    expect(bullets("- One", "  two", "  three.")).toEqual([]);
  });

  it("fails a bullet of four lines at its first line", () => {
    expect(bullets("- One", "  two", "  three", "  four.")).toEqual([`5 \`[Unreleased]\` bullet runs 4 lines (max 3) — ${advice}`]);
  });

  it("judges a nested bullet on its own, not as its parent's continuation", () => {
    expect(bullets("- One", "  two", "  - nested", "    more", "    more.")).toEqual([]);
  });

  it("ends a bullet at a blank line and at an unindented line", () => {
    expect(bullets("- One", "  two", "", "  three", "  four.", "", "- Five", "six")).toEqual([]);
  });
});

describe("checkChangelog()", () => {
  it("passes a well-formed changelog whose `[Unreleased]` is still empty, and names what it covered", () => {
    const result = checkChangelog({ root: root(VALID), packageVersion: "1.2.0" });

    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("CHANGELOG.md verified — 2 released versions, newest first, matching package.json.");
  });

  it("reports a missing file rather than passing over one it never read", () => {
    const result = checkChangelog({ root: root(), packageVersion: "1.2.0" });

    expect(result.findings).toEqual([{ level: "fail", message: "file does not exist", file: "CHANGELOG.md" }]);
    expect(result.summary).toBe("");
  });

  it("reports a wrong first line", () => {
    expect(messages(VALID.replace("# Changelog", "# Release notes"))).toEqual(["first line is not `# Changelog`"]);
  });

  it("surfaces every parse error and stops, rather than judging a document it could not read", () => {
    const result = checkChangelog({ root: root(VALID.replace("## [Unreleased]", "## [Not a version]")), packageVersion: "1.2.0" });

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "line 3: `## [Not a version]` does not match `## [X.Y.Z] — YYYY-MM-DD` (the separator is an em dash)",
      "no `## [Unreleased]` section — it is the only section humans edit, and release promotes it",
    ]);
    expect(result.summary).toBe("");
  });

  it("blames the file and line of the version-equality failure", () => {
    const result = checkChangelog({ root: root(VALID), packageVersion: "9.9.9" });

    expect(result.findings.map((finding) => ({ file: finding.file, line: finding.line }))).toEqual([{ file: "CHANGELOG.md", line: 9 }]);
  });

  it("reads the configured file and title instead of the defaults", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "forge-changelog-check-"));
    roots.push(dir);
    writeFileSync(resolve(dir, "HISTORY.md"), VALID.replace("# Changelog", "# History"), "utf-8");

    const result = checkChangelog({ root: dir, packageVersion: "1.2.0", file: "HISTORY.md", title: "# History" });

    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("HISTORY.md verified — 2 released versions, newest first, matching package.json.");
  });

  it("passes a changelog with no released heading at all — the empty document is warned about, never refused", () => {
    const result = checkChangelog({ root: root("# Changelog\n\n## [Unreleased]\n\n_Nothing yet._\n"), packageVersion: "1.0.0" });

    expect(result.ok).toBe(true);
    expect(result.findings.map((finding) => finding.level)).toEqual(["warn"]);
    expect(result.summary).toBe("CHANGELOG.md verified — 0 released versions, newest first, matching package.json.");
  });
});

describe("a released section is not a place to write", () => {
  function rootWith(source: string, record: (doc: ChangelogDocument) => Record<string, string>, released = source): string {
    const dir = root(source);
    const parsed = parseChangelog(released);
    if (!parsed.ok) throw new Error(parsed.error.join("\n"));
    mkdirSync(resolve(dir, "config"), { recursive: true });
    writeFileSync(resolve(dir, "config/changelog-sections.json"), JSON.stringify(record(parsed.data)), "utf-8");
    return dir;
  }

  const recorded = (doc: ChangelogDocument): Record<string, string> =>
    Object.fromEntries(doc.versions.map((heading) => [heading.version, deriveChangelogSectionDigest(heading.body)]));

  function findingsFor(source: string, packageVersion = "1.2.0", released = source): string[] {
    return checkChangelog({ root: rootWith(source, recorded, released), packageVersion }).findings.map((finding) => finding.message);
  }

  it("passes a document whose sections are exactly what was released", () => {
    expect(findingsFor(VALID)).toEqual([]);
  });

  it("refuses a line added under a dated heading", () => {
    const edited = VALID.replace("## [1.2.0] — 2026-02-01\n\nBodies are prose.", "## [1.2.0] — 2026-02-01\n\nBodies are prose.\n\n- Snuck in.");
    expect(findingsFor(edited, "1.2.0", VALID).join()).toContain("`1.2.0`'s section has been edited since it was released");
  });

  it("passes the same line written under `[Unreleased]`, which is the section to write in", () => {
    expect(findingsFor(VALID.replace("_Nothing yet._", "- Snuck in."), "1.2.0", VALID)).toEqual([]);
  });

  it("refuses a dated heading the release command never recorded", () => {
    const dir = rootWith(VALID, (doc) => {
      const all = recorded(doc);
      delete all["1.2.0"];
      return all;
    });
    expect(
      checkChangelog({ root: dir, packageVersion: "1.2.0" })
        .findings.map((f) => f.message)
        .join(),
    ).toContain("`1.2.0` has no recorded section digest");
  });

  it("refuses a digest recorded for a version the changelog no longer carries", () => {
    const dir = rootWith(VALID, (doc) => ({ ...recorded(doc), "9.9.9": "0000000000000000" }));
    expect(
      checkChangelog({ root: dir, packageVersion: "1.2.0" })
        .findings.map((f) => f.message)
        .join(),
    ).toContain("recorded for `9.9.9`, which the changelog no longer carries");
  });

  it("passes a `bun run release` promotion, with the manifest that release writes beside it", () => {
    const promoted = promoteUnreleased(VALID.replace("_Nothing yet._", "- A real entry."), {
      version: "1.3.0",
      date: "2026-03-01",
      compareUrlBase: "https://example.test",
    });
    expect(promoted.ok).toBe(true);
    if (!promoted.ok) return;
    expect(findingsFor(promoted.data, "1.3.0")).toEqual([]);
  });

  it("says nothing at all where the project names no manifest and keeps none, so adopting it is a choice", () => {
    expect(messages(VALID)).toEqual([]);
  });

  it("fails when the manifest the project names is missing", () => {
    const sectionsFile = "config/changelog-sections.json";

    expect(checkChangelog({ root: root(VALID), packageVersion: "1.2.0", sectionsFile }).findings).toEqual([
      {
        level: "fail",
        message:
          "`sectionsFile` names a section-digest manifest that does not exist, so no released section is checked — restore it from git, or drop `sectionsFile` from the step if the project records none",
        file: sectionsFile,
      },
    ]);
  });

  it.each([
    ["unparseable JSON", "{"],
    ["null", "null"],
    ["an array", "[]"],
    ["a non-string digest", '{"1.2.0": 7}'],
  ])("refuses a manifest holding %s, naming the manifest", (_, manifest) => {
    const dir = root(VALID);
    mkdirSync(resolve(dir, "config"), { recursive: true });
    writeFileSync(resolve(dir, "config/changelog-sections.json"), manifest, "utf-8");

    expect(checkChangelog({ root: dir, packageVersion: "1.2.0" }).findings).toEqual([
      {
        level: "fail",
        message: "not a section-digest manifest — expected a JSON object mapping each version to its digest string",
        file: "config/changelog-sections.json",
      },
    ]);
  });
});

describe("a released version is not deleted", () => {
  const versions = [
    { version: "1.2.0", date: "2026-03-01", line: 4, body: [] },
    { version: "1.1.0", date: "2026-02-01", line: 8, body: [] },
    { version: "1.0.0", date: "2026-01-01", line: 12, body: [] },
  ];
  const links = versions.map((heading) => heading.version);

  function gaps(headings: VersionHeading[], released: readonly string[] | undefined): string[] {
    return validateChangelog(document(headings, links), "1.2.0", "CHANGELOG.md", undefined, released)
      .map((finding) => finding.message)
      .filter((message) => message.includes("was released"));
  }

  it("refuses a version deleted from the middle, naming it", () => {
    expect(gaps([versions[0]!, versions[2]!], ["1.0.0", "1.1.0", "1.2.0"])).toEqual([
      "`1.1.0` was released (its tag exists) but the changelog has no section for it — only the oldest releases may be trimmed. Restore the section and its digest.",
    ]);
  });

  it("refuses the newest released version deleted from the top", () => {
    expect(gaps([versions[1]!, versions[2]!], ["1.0.0", "1.1.0", "1.2.0"]).join()).toContain("`1.2.0` was released");
  });

  it("passes the oldest run of releases trimmed from the bottom", () => {
    expect(gaps(versions, ["0.1.0", "0.9.9", "1.0.0", "1.1.0", "1.2.0"])).toEqual([]);
  });

  it("says nothing where no tags could be read, or none exist", () => {
    expect(gaps([versions[0]!], undefined)).toEqual([]);
    expect(gaps([versions[0]!], [])).toEqual([]);
  });
});

describe("checkChangelog() — against the repository's release tags", () => {
  const git = (cwd: string, ...args: string[]): void => {
    // A commit otherwise leaves maintenance running detached in a directory the test then removes.
    const result = spawnSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, stdio: "ignore" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
  };

  function repository(source: string, tags: string[]): string {
    const dir = root(source);
    git(dir, "init", "--quiet");
    git(dir, "-c", "user.name=forge", "-c", "user.email=forge@example.test", "commit", "--quiet", "--allow-empty", "-m", "release");
    for (const tag of tags) git(dir, "tag", tag);
    return dir;
  }

  const recordedFor = (source: string): Record<string, string> => {
    const parsed = parseChangelog(source);
    if (!parsed.ok) throw new Error(parsed.error.join("\n"));
    return Object.fromEntries(parsed.data.versions.map((heading) => [heading.version, deriveChangelogSectionDigest(heading.body)]));
  };

  it("refuses a released section deleted together with its digest", () => {
    const deleted = VALID.replace("## [1.2.0] — 2026-02-01\n\nBodies are prose.\n\n---\n\n", "").replace(
      "[1.2.0]: https://example.test/compare/v1.1.0...v1.2.0\n",
      "",
    );
    const dir = repository(deleted, ["v1.1.0", "v1.2.0"]);
    mkdirSync(resolve(dir, "config"), { recursive: true });
    writeFileSync(resolve(dir, "config/changelog-sections.json"), JSON.stringify(recordedFor(deleted)), "utf-8");

    const found = checkChangelog({ root: dir, packageVersion: "1.1.0" }).findings.map((finding) => finding.message);

    expect(found).toEqual([
      "`1.2.0` was released (its tag exists) but the changelog has no section for it — only the oldest releases may be trimmed. Restore the section and its digest.",
    ]);
  });

  it("passes a directory that is not a repository, where no tag can be read", () => {
    expect(checkChangelog({ root: root(VALID), packageVersion: "1.2.0" }).findings).toEqual([]);
  });
});
