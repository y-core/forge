import { describe, expect, it, mock } from "bun:test";
import type { Mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { worktreeGitEnv } from "../cli/worktree";
import { worktreeFixture } from "../cli/worktree.fixture";
import { createGateBinCommand, DEFAULT_STEPS_CONFIG } from "../gate/command";
import type { GateTier, VerifiedCommit } from "../gate/types";
import { changelogSectionsSource, packageWithVersion } from "./pkg-json";
import { createReleaseBinCommand, createReleaseCommand, DEFAULT_RELEASE_CONFIG, defineReleaseConfig } from "./release";
import { ReleaseError, StaleIndexError } from "./types";
import type { GateOutcome, GateRecord } from "./types";
import type { VersionResult } from "./types";

const WRITTEN = ["# Changelog", "", "## [Unreleased]", "", "- a thing", "", "---", "", "## [1.0.0] — 2026-01-01", "", "body"].join("\n");

const EMPTY = ["# Changelog", "", "## [Unreleased]", "", "_Nothing yet._", "", "---", "", "## [1.0.0] — 2026-01-01", "", "body"].join("\n");

const MALFORMED = ["# Changelog", "", "## [Unreleased]", "", "- a thing", "", "## [1.0.0] - 2026-01-01", "", "body"].join("\n");

interface MockDeps {
  resolveVersion: Mock<(opts: { explicit?: string; cwd: string; tagPrefix: string }) => VersionResult>;
  updatePackageVersion: Mock<(cwd: string, version: string) => void>;
  commit: Mock<(cwd: string, message: string, files: string[], parent: string) => string | null>;
  committedPaths: Mock<(cwd: string, sha: string) => string[]>;
  tagExists: Mock<(cwd: string, tag: string) => boolean>;
  createTag: Mock<(cwd: string, tag: string, sha: string) => void>;
  readChangelog: Mock<(cwd: string, file: string) => string | null>;
  writeChangelog: Mock<(cwd: string, file: string, source: string) => void>;
  writeChangelogSections: Mock<(cwd: string, file: string, source: string) => void>;
  readRepositoryUrl: Mock<(cwd: string) => string | null>;
  tagIsAncestorOfHead: Mock<(cwd: string, tag: string) => boolean>;
  remoteTags: Mock<(cwd: string) => string[] | null>;
  currentBranch: Mock<(cwd: string) => string | null>;
  defaultBranch: Mock<(cwd: string) => string | null>;
  runGate: Mock<(cwd: string, command: readonly string[]) => GateOutcome>;
  now: Mock<() => Date>;
  readFileAtRef: Mock<(cwd: string, ref: string, path: string) => string | null>;
  lastCommitSubject: Mock<(cwd: string) => string>;
  resolveCommit: Mock<(cwd: string, ref: string) => string>;
  resolveTree: Mock<(cwd: string, ref: string) => string>;
  worktreeHash: Mock<(cwd: string) => string | undefined>;
  worktreeChanges: Mock<(cwd: string) => readonly string[] | undefined>;
  readWorkingFile: Mock<(cwd: string, path: string) => string | null>;
  restoreFile: Mock<(cwd: string, path: string, source: string | null) => void>;
  readGateRecord: Mock<(cwd: string, tag: string) => GateRecord | null>;
  writeGateRecord: Mock<(cwd: string, tag: string, record: GateRecord) => void>;
  gatedTier: Mock<(cwd: string, tree: string) => GateTier | undefined>;
  recordVerifiedCommit: Mock<(cwd: string, commit: string, record: VerifiedCommit) => boolean>;
}

const BASE = "b".repeat(40);
const LANDED = "a".repeat(40);

function makeDeps(overrides: Partial<MockDeps> = {}): MockDeps {
  return {
    resolveVersion: mock((_opts: unknown): VersionResult => ({ version: "1.1.0", reason: "auto-patch", previous: "v1.0.0" })),
    updatePackageVersion: mock((_cwd: string, _version: string): void => {}),
    commit: mock((_cwd: string, _message: string, _files: string[], _parent: string): string | null => LANDED),
    committedPaths: mock((_cwd: string): string[] => ["package.json"]),
    tagExists: mock((_cwd: string, _tag: string): boolean => false),
    createTag: mock((_cwd: string, _tag: string): void => {}),
    readChangelog: mock((_cwd: string, _file: string): string | null => WRITTEN),
    writeChangelog: mock((_cwd: string, _file: string, _source: string): void => {}),
    writeChangelogSections: mock((_cwd: string, _file: string, _source: string): void => {}),
    readRepositoryUrl: mock((_cwd: string): string | null => "https://x/repo"),
    tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => true),
    remoteTags: mock((_cwd: string): string[] | null => ["v1.0.0"]),
    currentBranch: mock((_cwd: string): string | null => "main"),
    defaultBranch: mock((_cwd: string): string | null => "main"),
    runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "passed"),
    now: mock((): Date => new Date(2026, 1, 3)),
    readFileAtRef: mock((_cwd: string, _ref: string, path: string): string | null =>
      path === "package.json" ? '{ "version": "1.0.0" }\n' : WRITTEN,
    ),
    lastCommitSubject: mock((_cwd: string): string => "feat: a thing"),
    resolveCommit: mock((_cwd: string, _ref: string): string => BASE),
    resolveTree: mock((_cwd: string, ref: string): string => (ref === "HEAD" ? "c".repeat(40) : "d".repeat(40))),
    worktreeHash: mock((_cwd: string): string | undefined => "e".repeat(40)),
    worktreeChanges: mock((_cwd: string): readonly string[] | undefined => []),
    readWorkingFile: mock((_cwd: string, path: string): string | null => (path === "package.json" ? '{ "version": "1.0.0" }\n' : null)),
    restoreFile: mock((_cwd: string, _path: string, _source: string | null): void => {}),
    readGateRecord: mock((_cwd: string, _tag: string): GateRecord | null => null),
    writeGateRecord: mock((_cwd: string, _tag: string, _record: GateRecord): void => {}),
    gatedTier: mock((_cwd: string, _tree: string): GateTier | undefined => undefined),
    recordVerifiedCommit: mock((_cwd: string, _commit: string, _record: VerifiedCommit): boolean => true),
    ...overrides,
  };
}

function runCapturingLogs(run: () => void): string[] {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (msg: string) => logs.push(msg);
  try {
    run();
  } finally {
    console.log = origLog;
  }
  return logs;
}

describe("createReleaseCommand()", () => {
  it("returns a Command with name 'release'", () => {
    const cmd = createReleaseCommand({ cwd: "/project" }, makeDeps());
    expect(cmd.name).toBe("release");
    expect(cmd.flags).toHaveProperty("dry");
    expect(cmd.flags).toHaveProperty("allow-dirty");
  });

  it("respects tagPrefix config", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project", tagPrefix: "pkg-v" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.resolveVersion.mock.calls[0]![0]).toMatchObject({ tagPrefix: "pkg-v" });
  });

  it("passes cwd to resolveVersion", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/my/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.resolveVersion.mock.calls[0]![0]).toMatchObject({ cwd: "/my/project" });
  });

  it("dry-run mode does not call updatePackageVersion, commit, or createTag", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: true, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(0);
    expect(deps.commit.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("non-dry-run calls updatePackageVersion, commit, and createTag", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.updatePackageVersion.mock.calls).toEqual([["/project", "1.1.0"]]);
    expect(deps.commit.mock.calls).toHaveLength(1);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("commits staged files before creating the tag", () => {
    const callOrder: string[] = [];
    const deps = makeDeps({
      commit: mock((_cwd, _msg, _files): string | null => {
        callOrder.push("commit");
        return LANDED;
      }),
      createTag: mock((_cwd, _tag): void => {
        callOrder.push("createTag");
      }),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(callOrder).toEqual(["commit", "createTag"]);
  });

  it("writes the changelog before committing, so both land in one commit", () => {
    const callOrder: string[] = [];
    const deps = makeDeps({
      updatePackageVersion: mock((_cwd, _version): void => {
        callOrder.push("updatePackageVersion");
      }),
      writeChangelog: mock((_cwd, _file, _source): void => {
        callOrder.push("writeChangelog");
      }),
      commit: mock((_cwd, _msg, _files): string | null => {
        callOrder.push("commit");
        return LANDED;
      }),
      createTag: mock((_cwd, _tag): void => {
        callOrder.push("createTag");
      }),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(callOrder).toEqual(["updatePackageVersion", "writeChangelog", "commit", "createTag"]);
  });

  it("commit receives the correct message and stageFiles", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["bun.lock"]) });
    const cmd = createReleaseCommand({ cwd: "/project", stageFiles: ["package.json", "bun.lock"] }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    const [cwd, message, files] = deps.commit.mock.calls[0]!;
    expect(cwd).toBe("/project");
    expect(message).toBe("chore: release 1.1.0");
    expect(files).toEqual(["package.json", "bun.lock", "config/changelog-sections.json"]);
  });

  it("in-sync returns early without tagging", () => {
    const deps = makeDeps({ resolveVersion: mock(() => ({ version: "1.0.0", reason: "in-sync" as const, previous: "v1.0.0" })) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("post-release message includes push instructions", () => {
    const deps = makeDeps();
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => logs.push(msg);
    try {
      const cmd = createReleaseCommand({ cwd: "/project" }, deps);
      void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    } finally {
      console.log = origLog;
    }
    expect(logs.some((l) => l.includes("git push && git push origin refs/tags/v1.1.0"))).toBe(true);
    expect(logs.some((l) => l.includes("git add"))).toBe(false);
  });

  it("refuses a dirty tree when allow-dirty is false", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["src/x.ts"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": false, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow("Working tree changes src/x.ts");
  });

  it("skips dirty tree check when allow-dirty is true", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["src/x.ts"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("skips dirty tree check in dry-run mode", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["src/x.ts"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      runCapturingLogs(
        () =>
          void cmd.run?.([], { dry: true, "allow-dirty": false, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
      ),
    ).not.toThrow();
  });

  it("tag already exists — skips all mutations", () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => logs.push(msg);
    const deps = makeDeps({ tagExists: mock((_cwd: string, _tag: string): boolean => true) });
    try {
      const cmd = createReleaseCommand({ cwd: "/project" }, deps);
      void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    } finally {
      console.log = origLog;
    }
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(0);
    expect(deps.commit.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toHaveLength(0);
    expect(logs.some((l) => l.includes("Tag v1.1.0 already exists — nothing to release."))).toBe(true);
  });

  it("idempotent recovery — commit skipped but tag still created", () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => logs.push(msg);
    const deps = makeDeps({ commit: mock((_cwd: string, _message: string, _files: string[]): string | null => null) });
    try {
      const cmd = createReleaseCommand({ cwd: "/project" }, deps);
      void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    } finally {
      console.log = origLog;
    }
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(1);
    expect(deps.commit.mock.calls).toHaveLength(1);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", BASE]]);
    expect(logs.some((l) => l.includes("package.json already at 1.1.0 — skipping commit."))).toBe(true);
  });

  it("normal path — commit lands, no skip message logged", () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => logs.push(msg);
    const deps = makeDeps({ commit: mock((_cwd: string, _message: string, _files: string[]): string | null => LANDED) });
    try {
      const cmd = createReleaseCommand({ cwd: "/project" }, deps);
      void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    } finally {
      console.log = origLog;
    }
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
    expect(logs.some((l) => l.includes("skipping commit"))).toBe(false);
  });
});

describe("createReleaseCommand() — the bump's evidence", () => {
  const FLAGS = { dry: true, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  it("names the commit that won the bump", () => {
    const deps = makeDeps({
      resolveVersion: mock((): VersionResult => ({
        version: "1.1.0",
        reason: "auto-minor",
        previous: "v1.0.0",
        evidence: { commit: { sha: "a1b2c3d", subject: "minor: add the origin-guard tier" }, commitCount: 4 },
      })),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], FLAGS));
    expect(logs.some((l) => l === "  because:   a1b2c3d minor: add the origin-guard tier")).toBe(true);
  });

  it("prints the winning subject as text, dropping the escape sequences its author wrote and spelling out a stray control byte", () => {
    const subject = "minor: add \u001B]0;owned\u0007a \u001B[2Kthing\r";
    const deps = makeDeps({
      resolveVersion: mock((): VersionResult => ({
        version: "1.1.0",
        reason: "auto-minor",
        previous: "v1.0.0",
        evidence: { commit: { sha: "a1b2c3d", subject }, commitCount: 1 },
      })),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], FLAGS));
    expect(logs.filter((l) => l.startsWith("  because:"))).toEqual(["  because:   a1b2c3d minor: add a thing\\u000d"]);
  });

  it("says no commit asked for the bump when the range carries no prefix", () => {
    const deps = makeDeps({
      resolveVersion: mock((): VersionResult => ({ version: "1.0.1", reason: "auto-patch", previous: "v1.0.0", evidence: { commitCount: 7 } })),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], FLAGS));
    expect(logs.some((l) => l === "  because:   no major:/minor: subject in 7 commits since v1.0.0")).toBe(true);
  });

  it("prints no because: row when the version was not derived from commits", () => {
    const deps = makeDeps({ resolveVersion: mock((): VersionResult => ({ version: "2.0.0", reason: "explicit", previous: "v1.0.0" })) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], FLAGS));
    expect(logs.some((l) => l.startsWith("  because:"))).toBe(false);
  });

  it("prints the row in a non-dry run too", () => {
    const deps = makeDeps({
      resolveVersion: mock((): VersionResult => ({
        version: "1.1.0",
        reason: "auto-minor",
        previous: "v1.0.0",
        evidence: { commit: { sha: "a1b2c3d", subject: "minor: add a thing" }, commitCount: 1 },
      })),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], { ...FLAGS, dry: false }));
    expect(logs.some((l) => l === "  because:   a1b2c3d minor: add a thing")).toBe(true);
  });
});

describe("createReleaseCommand() — a tag that fails after the commit", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  it("names the commit that landed", () => {
    const deps = makeDeps({
      createTag: mock((_cwd: string, _tag: string): void => {
        throw new ReleaseError("git-error", "git tag failed: fatal: tag exists");
      }),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => runCapturingLogs(() => void cmd.run?.([], FLAGS))).toThrow(
      'Commit "chore: release 1.1.0" landed unpushed and untagged; creating tag v1.1.0 failed: git tag failed: fatal: tag exists',
    );
  });

  it("names no commit when nothing was staged", () => {
    const deps = makeDeps({
      commit: mock((_cwd: string, _message: string, _files: string[]): string | null => null),
      createTag: mock((_cwd: string, _tag: string): void => {
        throw new ReleaseError("git-error", "git tag failed: fatal: tag exists");
      }),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => runCapturingLogs(() => void cmd.run?.([], FLAGS))).toThrow("creating tag v1.1.0 failed: git tag failed: fatal: tag exists");
  });
});

describe("createReleaseCommand() — the commit it is about to tag", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  it("tags a commit that changed only what it staged", () => {
    const deps = makeDeps({ committedPaths: mock((_cwd: string): string[] => ["CHANGELOG.md", "package.json"]) });
    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS));
    expect(deps.committedPaths.mock.calls).toEqual([["/project", LANDED]]);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("refuses to tag a commit that changed paths it never staged, and names the undo", () => {
    const deps = makeDeps({ committedPaths: mock((_cwd: string): string[] => ["package.json", "src/mod.ts", "README.md"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => runCapturingLogs(() => void cmd.run?.([], FLAGS))).toThrow(
      'Commit "chore: release 1.1.0" changed src/mod.ts, README.md instead of only package.json, CHANGELOG.md, config/changelog-sections.json, so v1.1.0 was not cut.\n' +
        "The user undoes the commit, keeping the release files in the working tree:\n  git reset HEAD^",
    );
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("refuses to tag a commit that changed no path at all", () => {
    const deps = makeDeps({ committedPaths: mock((_cwd: string): string[] => []) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => runCapturingLogs(() => void cmd.run?.([], FLAGS))).toThrow('Commit "chore: release 1.1.0" changed no path instead of only');
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("does not inspect HEAD when nothing was committed", () => {
    const deps = makeDeps({ commit: mock((_cwd: string, _message: string, _files: string[]): string | null => null) });
    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS));
    expect(deps.committedPaths.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", BASE]]);
  });

  it("reports an index left stale after the commit landed, and still tags it", () => {
    const deps = makeDeps({
      commit: mock((_cwd: string, _message: string, _files: string[]): string | null => {
        throw new StaleIndexError("abc12345 landed, but the index still holds the old package.json", LANDED);
      }),
    });
    const logs = runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS));
    expect(logs).toContain("  abc12345 landed, but the index still holds the old package.json");
    expect(deps.committedPaths.mock.calls).toEqual([["/project", LANDED]]);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });
});

describe("createReleaseCommand() — amend floor preflight", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  it("releases when the previous tag is an ancestor of HEAD and the remote carries it", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], FLAGS);
    expect(deps.tagIsAncestorOfHead.mock.calls[0]).toEqual(["/project", "v1.0.0"]);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("refuses when the previous tag is no longer an ancestor of HEAD, naming the tag and the recovery", () => {
    const deps = makeDeps({ tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => false) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => cmd.run?.([], FLAGS)).toThrow(
      "v1.0.0 is no longer an ancestor of HEAD — published history was rewritten.\n" +
        "Consumers installed the tarball released at v1.0.0, so the tag no longer names what they hold, " +
        "and no version change signals it. The user recovers the rewritten commits with `git reflog` and rebuilds HEAD on top of the tag.",
    );
  });

  it("the rewrite refusal precedes every mutation, and does not go on to ask the remote", () => {
    const deps = makeDeps({ tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => false) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => cmd.run?.([], FLAGS)).toThrow(ReleaseError);
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toHaveLength(0);
    expect(deps.remoteTags.mock.calls).toHaveLength(0);
  });

  it("refuses when a reachable remote does not carry the previous tag, naming the push", () => {
    const deps = makeDeps({ remoteTags: mock((_cwd: string): string[] | null => ["v0.9.0"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => cmd.run?.([], FLAGS)).toThrow(
      "v1.0.0 exists locally but not on the remote, so no consumer can fetch it, and 1.1.0 is not cut on top of it.\n" +
        "The user pushes it from the host, then runs `bun run release` again:\n  git push origin refs/tags/v1.0.0",
    );
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("reports an unreachable remote and releases anyway, since a local release has no route out", () => {
    const deps = makeDeps({ remoteTags: mock((_cwd: string): string[] | null => null) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(() => void cmd.run?.([], FLAGS));
    expect(logs).toContain("  (remote unreachable — could not confirm v1.0.0 is pushed)");
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("asks neither question on a first release, where there is no floor", () => {
    const deps = makeDeps({ resolveVersion: mock((): VersionResult => ({ version: "0.0.1", reason: "first-release", previous: null })) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], FLAGS);
    expect(deps.tagIsAncestorOfHead.mock.calls).toHaveLength(0);
    expect(deps.remoteTags.mock.calls).toHaveLength(0);
  });

  it("still checks the floor for an in-sync release, which cuts nothing but reports on a rewritten tag", () => {
    const deps = makeDeps({
      resolveVersion: mock((): VersionResult => ({ version: "1.0.0", reason: "in-sync", previous: "v1.0.0" })),
      tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => false),
    });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => cmd.run?.([], FLAGS)).toThrow(ReleaseError);
  });

  it("checks the floor in a dry run too, so --dry shows the refusal it would hit", () => {
    const deps = makeDeps({ tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => false) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() => cmd.run?.([], { ...FLAGS, dry: true })).toThrow(ReleaseError);
  });
});

describe("createReleaseCommand() — changelog promotion", () => {
  it("registers the --allow-empty-changelog flag", () => {
    const cmd = createReleaseCommand({ cwd: "/project" }, makeDeps());
    expect(cmd.flags).toHaveProperty("allow-empty-changelog");
  });

  it("promotes [Unreleased] into a dated section using the injected clock", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    const [cwd, file, source] = deps.writeChangelog.mock.calls[0] as [string, string, string];
    expect(cwd).toBe("/project");
    expect(file).toBe("CHANGELOG.md");
    expect(source).toBe(
      [
        "# Changelog",
        "",
        "## [Unreleased]",
        "",
        "_Nothing yet._",
        "",
        "---",
        "",
        "## [1.1.0] — 2026-02-03",
        "",
        "- a thing",
        "",
        "---",
        "",
        "## [1.0.0] — 2026-01-01",
        "",
        "body",
        "",
        "[1.1.0]: https://x/repo/compare/v1.0.0...v1.1.0",
      ].join("\n"),
    );
  });

  it("reads the clock exactly once", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.now.mock.calls).toHaveLength(1);
  });

  it("omits the link definition when the repository URL is unknown", () => {
    const deps = makeDeps({ readRepositoryUrl: mock((_cwd: string): string | null => null) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    const [, , source] = deps.writeChangelog.mock.calls[0] as [string, string, string];
    expect(source.includes("[1.1.0]: ")).toBe(false);
  });

  it("honors a configured changelogFile", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project", changelogFile: "docs/CHANGES.md" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.readChangelog.mock.calls[0]?.[1]).toBe("docs/CHANGES.md");
    expect(deps.writeChangelog.mock.calls[0]?.[1]).toBe("docs/CHANGES.md");
  });

  it("refuses an empty [Unreleased] and names the escape hatch", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => EMPTY) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(
      "CHANGELOG.md has an empty [Unreleased] section, but commits exist since v1.0.0. " +
        "Write the entry, or use --allow-empty-changelog for a genuinely entry-free release.",
    );
  });

  it("the empty refusal precedes every mutation", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => EMPTY) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(ReleaseError);
    expect(deps.updatePackageVersion.mock.calls).toHaveLength(0);
    expect(deps.writeChangelog.mock.calls).toHaveLength(0);
    expect(deps.commit.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toHaveLength(0);
  });

  it("refuses an empty [Unreleased] under --dry too, before reporting anything", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => EMPTY) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: true, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(ReleaseError);
  });

  it("--allow-empty-changelog proceeds and still promotes, carrying the placeholder through", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => EMPTY) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": true, "allow-branch": false, "allow-unverified": true });
    expect(deps.writeChangelog.mock.calls).toHaveLength(1);
    const [, , source] = deps.writeChangelog.mock.calls[0] as [string, string, string];
    expect(source.split("\n")[8]).toBe("## [1.1.0] — 2026-02-03");
    expect(source.split("\n")[10]).toBe("_Nothing yet._");
  });

  it("refuses a malformed changelog", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => MALFORMED) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(ReleaseError);
  });

  it("--allow-empty-changelog does not license a malformed changelog", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => MALFORMED) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": true, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(ReleaseError);
    expect(deps.writeChangelog.mock.calls).toHaveLength(0);
  });

  it("a repository with no changelog releases unchanged", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => null) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(
      () =>
        void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    );
    expect(deps.writeChangelog.mock.calls).toHaveLength(0);
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
    expect(logs.some((l) => l === "  changelog: (no CHANGELOG.md — skipped)")).toBe(true);
  });

  it("--dry reports the promotion and writes nothing", () => {
    const deps = makeDeps();
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    const logs = runCapturingLogs(
      () => void cmd.run?.([], { dry: true, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    );
    expect(deps.readChangelog.mock.calls).toHaveLength(1);
    expect(deps.writeChangelog.mock.calls).toHaveLength(0);
    expect(logs.some((l) => l === "  changelog: [Unreleased] → [1.1.0] — 2026-02-03")).toBe(true);
  });

  it("in-sync returns before the changelog is read", () => {
    const deps = makeDeps({ resolveVersion: mock(() => ({ version: "1.0.0", reason: "in-sync" as const, previous: "v1.0.0" })) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    void cmd.run?.([], { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true });
    expect(deps.readChangelog.mock.calls).toHaveLength(0);
  });

  it("a dirty working tree refuses before the changelog is read", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["src/x.ts"]) });
    const cmd = createReleaseCommand({ cwd: "/project" }, deps);
    expect(() =>
      cmd.run?.([], { dry: false, "allow-dirty": false, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true }),
    ).toThrow(
      "Working tree changes src/x.ts, which the 1.1.0 release does not carry. Commit them or have the user set them aside, or run the release with --allow-dirty.",
    );
    expect(deps.readChangelog.mock.calls).toHaveLength(0);
  });
});

describe("createReleaseCommand — the derived stageFiles default", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  it("stages the changelog it promoted and the digests it recorded, so all three land in one commit", () => {
    const deps = makeDeps();

    void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "CHANGELOG.md", "config/changelog-sections.json"]);
  });

  it("records the digests from the promoted document, not the one it read", () => {
    const deps = makeDeps();

    void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS);

    expect(deps.writeChangelogSections.mock.calls[0]?.[2]).toBe(deps.writeChangelog.mock.calls[0]?.[2]);
  });

  it("follows a renamed changelog rather than staging a `CHANGELOG.md` that was never written", () => {
    const deps = makeDeps();

    void createReleaseCommand({ cwd: "/project", changelogFile: "docs/CHANGES.md" }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "docs/CHANGES.md", "config/changelog-sections.json"]);
  });

  it("stages package.json alone when there is no changelog, since `git add` fails on a missing path", () => {
    const deps = makeDeps({ readChangelog: mock((_cwd: string, _file: string): string | null => null) });

    void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json"]);
  });

  it("takes an explicit list verbatim, for a lockfile or a monorepo's sibling manifests", () => {
    const deps = makeDeps({ worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["bun.lock"]) });

    void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json", "bun.lock"] }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "bun.lock", "config/changelog-sections.json"]);
  });

  it("lets an explicit list drop the changelog, since the field is an override and not an addition", () => {
    const deps = makeDeps();

    void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json"] }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "config/changelog-sections.json"]);
  });

  it("stages the digest manifest once for an explicit list that already names it", () => {
    const deps = makeDeps();

    void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json", "config/changelog-sections.json"] }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "config/changelog-sections.json"]);
  });

  it("names the digest manifest once in the recovery when the explicit list already held it", () => {
    const deps = makeDeps({
      commit: mock((): string | null => {
        throw new Error("index.lock exists");
      }),
    });

    const thrown = (() => {
      try {
        void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json", "config/changelog-sections.json"] }, deps).run?.([], FLAGS);
      } catch (error) {
        return error as Error;
      }
      return null;
    })();

    expect(thrown?.message).toStartWith("package.json and config/changelog-sections.json may hold the 1.1.0 release uncommitted");
  });

  it("stages neither the changelog nor the digests for an explicit list on a run that promoted nothing", () => {
    const deps = makeDeps({
      readChangelog: mock((_cwd: string, _file: string): string | null => null),
      worktreeChanges: mock((_cwd: string): readonly string[] | undefined => ["bun.lock"]),
    });

    void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json", "bun.lock"] }, deps).run?.([], FLAGS);

    expect(deps.commit.mock.calls[0]?.[2]).toEqual(["package.json", "bun.lock"]);
  });

  it("names the digest manifest in the recovery a failed commit prints", () => {
    const deps = makeDeps({
      commit: mock((): string | null => {
        throw new Error("index.lock exists");
      }),
    });

    const thrown = (() => {
      try {
        void createReleaseCommand({ cwd: "/project", stageFiles: ["package.json"] }, deps).run?.([], FLAGS);
      } catch (error) {
        return error as Error;
      }
      return null;
    })();

    expect(thrown?.message).toStartWith("package.json and config/changelog-sections.json may hold the 1.1.0 release uncommitted");
  });
});

describe("createReleaseCommand() — the branch and gate preflight", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": false };

  it("writes the version before the gate runs, and tags once it passes", () => {
    const order: string[] = [];
    const deps = makeDeps({
      runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => {
        order.push("gate");
        return "passed";
      }),
      updatePackageVersion: mock((_cwd: string, _version: string): void => {
        order.push("write");
      }),
      createTag: mock((_cwd: string, _tag: string): void => {
        order.push("tag");
      }),
    });

    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS));

    expect(order).toEqual(["write", "gate", "tag"]);
  });

  it("commits and tags nothing on a red gate", () => {
    const deps = makeDeps({ runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "failed") });

    expect(() => runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS))).toThrow(ReleaseError);
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.createTag).not.toHaveBeenCalled();
  });

  it("refuses a branch the remote does not publish from, before running the gate", () => {
    const deps = makeDeps({ currentBranch: mock((_cwd: string): string | null => "feature/x") });

    expect(() => runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS))).toThrow(
      "HEAD is on feature/x, and the remote publishes from main",
    );
    expect(deps.runGate).not.toHaveBeenCalled();
    expect(deps.updatePackageVersion).not.toHaveBeenCalled();
  });

  it("refuses a detached HEAD, whether or not the remote names a publishing branch", () => {
    for (const publishesFrom of ["main", null]) {
      const deps = makeDeps({
        currentBranch: mock((_cwd: string): string | null => null),
        defaultBranch: mock((_cwd: string): string | null => publishesFrom),
      });

      expect(() => runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS))).toThrow(
        "HEAD is detached, so the release commit would sit on no branch",
      );
      expect(deps.runGate).not.toHaveBeenCalled();
      expect(deps.updatePackageVersion).not.toHaveBeenCalled();
      expect(deps.commit).not.toHaveBeenCalled();
      expect(deps.createTag).not.toHaveBeenCalled();
    }
  });

  it("releases from a detached HEAD under --allow-branch, which is the same escape as any other", () => {
    const deps = makeDeps({
      currentBranch: mock((_cwd: string): string | null => null),
      defaultBranch: mock((_cwd: string): string | null => null),
    });

    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], { ...FLAGS, "allow-branch": true }));

    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("releases from another branch under --allow-branch, and skips the gate under --allow-unverified", () => {
    const deps = makeDeps({ currentBranch: mock((_cwd: string): string | null => "release/1.1") });

    runCapturingLogs(
      () => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], { ...FLAGS, "allow-branch": true, "allow-unverified": true }),
    );

    expect(deps.runGate).not.toHaveBeenCalled();
    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
  });

  it("runs neither check on a dry run, which writes nothing to check for", () => {
    const deps = makeDeps();

    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], { ...FLAGS, dry: true }));

    expect(deps.runGate).not.toHaveBeenCalled();
    expect(deps.currentBranch).not.toHaveBeenCalled();
  });

  it("names the resume as the recovery when the commit fails with the version and changelog already written", () => {
    const deps = makeDeps({
      commit: mock((_cwd: string, _message: string, _files: string[]): string | null => {
        throw new Error("pre-commit hook failed");
      }),
    });

    expect(() => runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS))).toThrow(
      "Run the release again: it re-derives the release from the working tree and writes only what still differs.",
    );
    expect(deps.createTag).not.toHaveBeenCalled();
  });
});

describe("createReleaseCommand() — an unanswerable branch question and a gate that cannot run", () => {
  const FLAGS = { dry: false, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": false };

  it("releases from any branch when the remote names no publishing branch, saying the question went unanswered", () => {
    const deps = makeDeps({
      currentBranch: mock((_cwd: string): string | null => "develop"),
      defaultBranch: mock((_cwd: string): string | null => null),
    });

    const logs = runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS));

    expect(deps.createTag.mock.calls).toEqual([["/project", "v1.1.0", LANDED]]);
    expect(logs.join("\n")).toContain("remote names no publishing branch — could not confirm develop");
  });

  it("refuses a gate that could not be run in its own words, naming the config field that fixes it", () => {
    const deps = makeDeps({ runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "unrunnable") });

    expect(() => runCapturingLogs(() => void createReleaseCommand({ cwd: "/project" }, deps).run?.([], FLAGS))).toThrow(
      "`bun run verify:push` could not be run",
    );
    expect(deps.createTag).not.toHaveBeenCalled();
  });

  it("runs the gate command the config names, rather than the default", () => {
    const deps = makeDeps();

    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project", gateCommand: ["make", "check"] }, deps).run?.([], FLAGS));

    expect(deps.runGate.mock.calls[0]).toEqual(["/project", ["make", "check"]]);
  });

  it("names the configured command in both refusals, since the default is not what ran", () => {
    const failing = makeDeps({ runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "failed") });
    expect(() =>
      runCapturingLogs(() => void createReleaseCommand({ cwd: "/project", gateCommand: ["make", "check"] }, failing).run?.([], FLAGS)),
    ).toThrow("`make check` failed");

    const absent = makeDeps({ runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "unrunnable") });
    expect(() =>
      runCapturingLogs(() => void createReleaseCommand({ cwd: "/project", gateCommand: ["make", "check"] }, absent).run?.([], FLAGS)),
    ).toThrow("`make check` could not be run");
  });
});

describe("defineReleaseConfig()", () => {
  it("returns its argument unchanged", () => {
    const config = { gateCommand: ["bun", "run", "verify:push"] };

    expect(defineReleaseConfig(config)).toBe(config);
  });
});

describe("createReleaseBinCommand()", () => {
  const RELEASE = createReleaseBinCommand();

  it("is named for the bin it backs", () => {
    expect(RELEASE.name).toBe("release");
  });

  it("keeps the optional explicit-version argument the release command accepts", () => {
    expect(RELEASE.args).toEqual({ kind: "range", min: 0, max: 1 });
  });

  it("carries the release flags alongside the two config-loading ones", () => {
    expect(Object.keys(RELEASE.flags).sort()).toEqual([
      "allow-branch",
      "allow-dirty",
      "allow-empty-changelog",
      "allow-unverified",
      "config",
      "dry",
      "root",
    ]);
  });

  it("keeps --dry's short form, which is what a release is most often invoked with", () => {
    expect(RELEASE.flags.dry.short).toBe("n");
  });
  it("refuses a release with neither --root nor a stated root", async () => {
    await expect(RELEASE.run?.([], { dry: true } as never)).rejects.toThrow("Cannot determine the application root");
  });
});

describe("the gate and release bins agree on how a config module is named", () => {
  const gate = createGateBinCommand();
  const release = createReleaseBinCommand();

  it("spells the flags identically, so one habit serves both", () => {
    expect(gate.flags.config.type).toBe(release.flags.config.type);
    expect(gate.flags.root.type).toBe(release.flags.root.type);
  });

  it("defaults both config paths into the same directory", () => {
    expect([dirname(DEFAULT_STEPS_CONFIG), dirname(DEFAULT_RELEASE_CONFIG)]).toEqual(["config", "config"]);
  });
});

describe("createReleaseBinCommand() — the config module", () => {
  const FLAGS = { dry: true, "allow-dirty": true, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": true };

  async function refusal(source: string): Promise<{ thrown: string; manifest: string }> {
    const root = mkdtempSync(join(tmpdir(), "forge-release-config-"));
    const manifest = '{ "version": "1.0.0" }\n';
    try {
      writeFileSync(join(root, "package.json"), manifest);
      mkdirSync(join(root, "config"));
      writeFileSync(join(root, "config/release.config.ts"), source);
      let thrown = "";
      try {
        await createReleaseBinCommand().run?.([], { ...FLAGS, root, config: undefined });
      } catch (err) {
        thrown = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      return { thrown, manifest: readFileSync(join(root, "package.json"), "utf-8") };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("refuses a cwd in the module, which would release a repository other than --root", async () => {
    expect(await refusal('export const releaseConfig = { cwd: "/elsewhere" };\n')).toEqual({
      thrown: 'CliError: config/release.config.ts: cwd: Invalid key: Expected never but received "cwd"',
      manifest: '{ "version": "1.0.0" }\n',
    });
  });

  it("refuses a field of the wrong type before anything is written", async () => {
    expect(await refusal("export const releaseConfig = { tagPrefix: 1 };\n")).toEqual({
      thrown: "CliError: config/release.config.ts: tagPrefix: Invalid type: Expected string but received 1",
      manifest: '{ "version": "1.0.0" }\n',
    });
  });

  it("refuses an empty gate command, which names no program to run", async () => {
    expect(await refusal("export const releaseConfig = { gateCommand: [] };\n")).toEqual({
      thrown: "CliError: config/release.config.ts: gateCommand: Invalid length: Expected >=1 but received 0",
      manifest: '{ "version": "1.0.0" }\n',
    });
  });
});

const SECTIONS_FILE = "config/changelog-sections.json";
const RELEASE_FILES = ["package.json", "CHANGELOG.md", SECTIONS_FILE];
const FIRST_HEAD = "1".repeat(40);
const FIRST_PARENT = "0".repeat(40);
const MANIFEST_1_0_0 = '{\n  "name": "fixture",\n  "version": "1.0.0"\n}\n';
const MANIFEST_1_1_0 = '{\n  "name": "fixture",\n  "version": "1.1.0"\n}\n';

const RESUME_FLAGS = { dry: false, "allow-dirty": false, "allow-empty-changelog": false, "allow-branch": false, "allow-unverified": false };

interface Repo {
  head: Record<string, string>;
  parentHead: Record<string, string>;
  work: Record<string, string>;
  headSha: string;
  parentSha: string;
  subject: string;
  committed: string[];
  tags: string[];
  remote: string[] | null;
  today: Date;
  untracked: string[];
  records: Map<string, GateRecord>;
}

function treeOf(files: Record<string, string>): string {
  return createHash("sha1")
    .update(JSON.stringify(Object.entries(files).sort()))
    .digest("hex");
}

function differingPaths(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path]);
}

function createFakeRepo(seed: Partial<Repo> = {}) {
  const head = seed.head ?? { "package.json": MANIFEST_1_0_0, "CHANGELOG.md": WRITTEN, [SECTIONS_FILE]: "{}\n" };
  const repo: Repo = {
    head,
    parentHead: {},
    work: { ...head },
    headSha: FIRST_HEAD,
    parentSha: FIRST_PARENT,
    subject: "feat: a thing",
    committed: ["src/a.ts"],
    tags: ["v1.0.0"],
    remote: ["v1.0.0"],
    today: new Date(2026, 1, 3),
    untracked: [],
    records: new Map(),
    ...seed,
  };
  let sequence = 1;

  const land = (message: string, files: readonly string[]): string | null => {
    const changed = files.filter((path) => repo.work[path] !== repo.head[path]);
    if (changed.length === 0) return null;
    sequence += 1;
    repo.parentSha = repo.headSha;
    repo.headSha = String(sequence).repeat(40);
    repo.parentHead = repo.head;
    const next = { ...repo.head };
    for (const path of changed) {
      const content = repo.work[path];
      if (content === undefined) delete next[path];
      else next[path] = content;
    }
    repo.head = next;
    repo.committed = changed;
    repo.subject = message;
    return repo.headSha;
  };

  const deps: MockDeps = {
    resolveVersion: mock(({ explicit }: { explicit?: string }): VersionResult => {
      if (repo.tags.includes("v1.1.0")) return { version: "1.1.0", reason: "in-sync", previous: "v1.1.0" };
      if (explicit !== undefined) return { version: explicit, reason: "explicit", previous: "v1.0.0" };
      return { version: "1.1.0", reason: "auto-minor", previous: "v1.0.0" };
    }),
    updatePackageVersion: mock((_cwd: string, version: string): void => {
      repo.work["package.json"] = packageWithVersion(repo.work["package.json"] ?? "{}", version);
    }),
    commit: mock((_cwd: string, message: string, files: string[]): string | null => land(message, files)),
    committedPaths: mock((_cwd: string): string[] => [...repo.committed]),
    tagExists: mock((_cwd: string, tag: string): boolean => repo.tags.includes(tag)),
    createTag: mock((_cwd: string, tag: string): void => {
      repo.tags.push(tag);
    }),
    readChangelog: mock((_cwd: string, file: string): string | null => repo.work[file] ?? null),
    writeChangelog: mock((_cwd: string, file: string, source: string): void => {
      repo.work[file] = source;
    }),
    writeChangelogSections: mock((_cwd: string, file: string, source: string): void => {
      repo.work[file] = changelogSectionsSource(source);
    }),
    readRepositoryUrl: mock((_cwd: string): string | null => "https://x/repo"),
    tagIsAncestorOfHead: mock((_cwd: string, _tag: string): boolean => true),
    remoteTags: mock((_cwd: string): string[] | null => (repo.remote === null ? null : [...repo.remote])),
    currentBranch: mock((_cwd: string): string | null => "main"),
    defaultBranch: mock((_cwd: string): string | null => "main"),
    runGate: mock((_cwd: string, _command: readonly string[]): GateOutcome => "passed"),
    now: mock((): Date => repo.today),
    readFileAtRef: mock((_cwd: string, ref: string, path: string): string | null => {
      if (ref !== "HEAD") throw new Error(`the fake answers HEAD only, not ${ref}`);
      return repo.head[path] ?? null;
    }),
    lastCommitSubject: mock((_cwd: string): string => repo.subject),
    resolveCommit: mock((_cwd: string, _ref: string): string => repo.headSha),
    resolveTree: mock((_cwd: string, ref: string): string => {
      if (ref === "HEAD" || ref === repo.headSha) return treeOf(repo.head);
      if (ref === "HEAD^") return treeOf(repo.parentHead);
      throw new Error(`the fake resolves HEAD and HEAD^ only, not ${ref}`);
    }),
    worktreeHash: mock((_cwd: string): string | undefined => treeOf(repo.work)),
    worktreeChanges: mock((_cwd: string): readonly string[] | undefined =>
      [...new Set([...differingPaths(repo.head, repo.work), ...repo.untracked])].sort(),
    ),
    readWorkingFile: mock((_cwd: string, path: string): string | null => repo.work[path] ?? null),
    restoreFile: mock((_cwd: string, path: string, source: string | null): void => {
      if (source === null) delete repo.work[path];
      else repo.work[path] = source;
    }),
    readGateRecord: mock((_cwd: string, tag: string): GateRecord | null => repo.records.get(tag) ?? null),
    writeGateRecord: mock((_cwd: string, tag: string, record: GateRecord): void => {
      repo.records.set(tag, record);
    }),
    gatedTier: mock((_cwd: string, _tree: string): GateTier | undefined => undefined),
    recordVerifiedCommit: mock((_cwd: string, _commit: string, _record: VerifiedCommit): boolean => true),
  };

  const run = (args: string[] = [], flags = RESUME_FLAGS, config: Omit<Parameters<typeof createReleaseCommand>[0], "cwd"> = {}): string[] =>
    runCapturingLogs(() => void createReleaseCommand({ cwd: "/project", ...config }, deps).run?.(args, flags));

  const clear = (): void => {
    for (const fn of Object.values(deps)) fn.mockClear();
  };

  return { repo, deps, land, run, clear };
}

function outcomeOf(run: () => unknown): string {
  try {
    run();
    return "ok";
  } catch (err) {
    return err instanceof ReleaseError ? err.kind : `threw ${String(err)}`;
  }
}

function errorFrom(run: () => unknown): ReleaseError {
  try {
    run();
  } catch (err) {
    if (err instanceof ReleaseError) return err;
    throw err;
  }
  throw new Error("expected a ReleaseError");
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function releaseCalls(deps: MockDeps): Record<string, number> {
  return {
    updatePackageVersion: deps.updatePackageVersion.mock.calls.length,
    writeChangelog: deps.writeChangelog.mock.calls.length,
    commit: deps.commit.mock.calls.length,
    createTag: deps.createTag.mock.calls.length,
  };
}

function writtenRepo(seed: Partial<Repo> = {}, flags = RESUME_FLAGS) {
  const fake = createFakeRepo(seed);
  fake.deps.commit.mockImplementation((): string | null => {
    throw new ReleaseError("git-error", "git commit-tree failed: interrupted");
  });
  outcomeOf(() => fake.run([], flags));
  fake.deps.commit.mockImplementation((_cwd: string, message: string, files: string[]): string | null => fake.land(message, files));
  fake.clear();
  return fake;
}

function committedRepo(seed: Partial<Repo> = {}) {
  const fake = writtenRepo(seed);
  fake.land("chore: release 1.1.0", RELEASE_FILES);
  return fake;
}

describe("createReleaseCommand() — resuming a release from the state the repository is in", () => {
  type Start = "fresh" | "written" | "committed" | "tagged" | "bumped-only" | "version-mismatch";

  function startIn(start: Start) {
    const fake =
      start === "fresh" || start === "bumped-only"
        ? createFakeRepo()
        : start === "written" || start === "version-mismatch"
          ? writtenRepo()
          : committedRepo();
    if (start === "tagged") fake.repo.tags.push("v1.1.0");
    if (start === "bumped-only") fake.repo.work["package.json"] = MANIFEST_1_1_0;
    return { fake, args: start === "version-mismatch" ? ["1.2.0"] : [] };
  }

  const none = { updatePackageVersion: 0, writeChangelog: 0, commit: 0, createTag: 0 };
  const cases: { start: Start; outcomes: string[]; calls: Record<string, number> }[] = [
    { start: "fresh", outcomes: ["ok", "ok"], calls: { updatePackageVersion: 1, writeChangelog: 1, commit: 1, createTag: 1 } },
    { start: "written", outcomes: ["ok", "ok"], calls: { ...none, commit: 1, createTag: 1 } },
    { start: "committed", outcomes: ["ok", "ok"], calls: { ...none, createTag: 1 } },
    { start: "tagged", outcomes: ["ok", "ok"], calls: none },
    { start: "bumped-only", outcomes: ["ok", "ok"], calls: { ...none, writeChangelog: 1, commit: 1, createTag: 1 } },
    { start: "version-mismatch", outcomes: ["version-mismatch", "version-mismatch"], calls: none },
  ];

  for (const { start, outcomes, calls } of cases) {
    it(`${start}: two consecutive runs write and commit and tag at most once`, () => {
      const { fake, args } = startIn(start);

      const seen = [outcomeOf(() => fake.run(args)), outcomeOf(() => fake.run(args))];

      expect({ outcomes: seen, calls: releaseCalls(fake.deps) }).toEqual({ outcomes, calls });
    });
  }
});

describe("createReleaseCommand() — the dry-run summary", () => {
  it("names the previous and next version, the tag and the changelog, and writes nothing", () => {
    expect(createFakeRepo().run([], { ...RESUME_FLAGS, dry: true })).toEqual([
      "  previous:  v1.0.0",
      "  next:      1.1.0  (auto-minor)",
      "  tag:       v1.1.0",
      "  changelog: [Unreleased] → [1.1.0] — 2026-02-03",
      "\nDry run — no changes made.",
    ]);
  });
});

describe("createReleaseCommand() — the release date on a resumed run", () => {
  it("keeps the date the written heading carries when resumed on a later day", () => {
    const fake = writtenRepo();
    const changelog = fake.repo.work["CHANGELOG.md"];
    fake.repo.today = new Date(2026, 2, 9);

    const logs = fake.run([], { ...RESUME_FLAGS, dry: true });

    expect({ row: logs[3], changelog: fake.repo.work["CHANGELOG.md"] }).toEqual({
      row: "  changelog: [1.1.0] — 2026-02-03  (already written)",
      changelog,
    });
  });

  it("resumes a written release on a later day instead of refusing it as partial", () => {
    const fake = writtenRepo();
    fake.repo.today = new Date(2026, 2, 9);

    fake.run();

    expect(fake.repo.head["CHANGELOG.md"]?.split("\n").filter((line) => line.startsWith("## [1.1.0]"))).toEqual(["## [1.1.0] — 2026-02-03"]);
  });

  it("reads a committed release's date from HEAD's heading", () => {
    const fake = committedRepo();
    fake.repo.today = new Date(2026, 2, 9);

    expect(fake.run([], { ...RESUME_FLAGS, dry: true })[3]).toBe("  changelog: [1.1.0] — 2026-02-03  (already committed)");
  });
});

describe("createReleaseCommand() — the explicit version on a resumed run", () => {
  it("resumes a written release named by its own version", () => {
    const fake = writtenRepo();

    fake.run(["1.1.0"]);

    expect({ subject: fake.repo.subject, tags: fake.repo.tags }).toEqual({ subject: "chore: release 1.1.0", tags: ["v1.0.0", "v1.1.0"] });
  });

  it("refuses another version over a written release, naming the one to finish", () => {
    const fake = writtenRepo();

    const err = errorFrom(() => fake.run(["1.2.0"]));

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "version-mismatch",
      message:
        "package.json holds 1.1.0 from a release that was written and never committed, so 1.2.0 cannot be released over it.\n" +
        "Finish 1.1.0 first: run the release again with 1.1.0.",
    });
    expect(fake.repo.work["package.json"]).toBe(MANIFEST_1_1_0);
  });

  it("refuses another version on top of an untagged release commit, naming the one to finish", () => {
    const fake = committedRepo();

    const err = errorFrom(() => fake.run(["1.2.0"]));

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "version-mismatch",
      message:
        "HEAD is the release commit for 1.1.0, which was never tagged, so 1.2.0 cannot be released on top of it.\n" +
        "Finish 1.1.0 first: run the release again with 1.1.0.",
    });
    expect(fake.deps.runGate).not.toHaveBeenCalled();
  });

  it("releases on top of a release commit that was tagged", () => {
    const fake = committedRepo();
    fake.repo.tags.push("v1.1.0");
    fake.deps.resolveVersion.mockImplementation((): VersionResult => ({ version: "1.2.0", reason: "explicit", previous: "v1.1.0" }));
    fake.repo.remote = ["v1.0.0", "v1.1.0"];

    expect(outcomeOf(() => fake.run(["1.2.0"], { ...RESUME_FLAGS, "allow-empty-changelog": true }))).toBe("ok");
  });
});

describe("createReleaseCommand() — a malformed manifest", () => {
  it("refuses a package.json that names no version as manifest-malformed", () => {
    const fake = createFakeRepo();
    fake.repo.work["package.json"] = "{}\n";

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "manifest-malformed",
      message: "package.json is missing, does not parse, or names no version.",
    });
  });
});

describe("createReleaseCommand() — a working tree holding part of a release", () => {
  it("finishes a bumped package.json with no promotion by promoting the changelog, leaving package.json as it is", () => {
    const fake = createFakeRepo();
    fake.repo.work["package.json"] = MANIFEST_1_1_0;

    fake.run();

    expect({ calls: releaseCalls(fake.deps), committed: fake.repo.committed.sort() }).toEqual({
      calls: { updatePackageVersion: 0, writeChangelog: 1, commit: 1, createTag: 1 },
      committed: [...RELEASE_FILES].sort(),
    });
  });

  it("refuses an edit to a released section other than the one being released, since that section shipped", () => {
    const fake = writtenRepo();
    fake.repo.work["CHANGELOG.md"] = `${fake.repo.work["CHANGELOG.md"]}\n- added by hand`;

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "release-partial",
      message:
        "CHANGELOG.md changes [1.0.0] against HEAD, and those sections shipped with their tags, so the release will not carry the edit.\n" +
        "Restore them from HEAD (`git show HEAD:./CHANGELOG.md` prints it), then release again.",
    });
  });

  it("refuses a version whose own section sits below a newer one, and writes nothing", () => {
    const newer = WRITTEN.replace(
      "## [1.0.0]",
      "## [1.2.0] — 2026-01-03\n\n- newer\n\n---\n\n## [1.1.0] — 2026-01-02\n\n- older\n\n---\n\n## [1.0.0]",
    );
    const fake = createFakeRepo({ head: { "package.json": MANIFEST_1_0_0, "CHANGELOG.md": newer, [SECTIONS_FILE]: "{}\n" } });

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message, calls: releaseCalls(fake.deps) }).toEqual({
      kind: "changelog-malformed",
      message: "CHANGELOG.md could not be reopened:\n  [1.1.0] is not the newest released section, so it cannot be reopened",
      calls: { updatePackageVersion: 0, writeChangelog: 0, commit: 0, createTag: 0 },
    });
  });

  it("refuses a package.json changing more than its version against HEAD", () => {
    const fake = writtenRepo();
    fake.repo.work["package.json"] = MANIFEST_1_1_0.replace('"version"', '"private": true,\n  "version"');

    expect(outcomeOf(() => fake.run())).toBe("release-partial");
  });

  it("bumps a package.json that was put back, and rewrites nothing else", () => {
    const fake = writtenRepo();
    fake.repo.work["package.json"] = MANIFEST_1_0_0;

    fake.run();

    expect({ ...releaseCalls(fake.deps), sections: fake.deps.writeChangelogSections.mock.calls.length }).toEqual({
      updatePackageVersion: 1,
      writeChangelog: 0,
      commit: 1,
      createTag: 1,
      sections: 0,
    });
  });

  it("regenerates a sections manifest that does not record the promotion, and rewrites nothing else", () => {
    const fake = writtenRepo();
    fake.repo.work[SECTIONS_FILE] = "{}\n";

    fake.run();

    expect({ ...releaseCalls(fake.deps), sections: fake.deps.writeChangelogSections.mock.calls.length }).toEqual({
      updatePackageVersion: 0,
      writeChangelog: 0,
      commit: 1,
      createTag: 1,
      sections: 1,
    });
  });

  it("writes what a bumped package.json lacks once, and nothing on the run after", () => {
    const fake = createFakeRepo();
    fake.repo.work["package.json"] = MANIFEST_1_1_0;

    fake.run();
    const first = { ...releaseCalls(fake.deps), sections: fake.deps.writeChangelogSections.mock.calls.length };
    fake.clear();
    fake.run();

    expect({ first, second: { ...releaseCalls(fake.deps), sections: fake.deps.writeChangelogSections.mock.calls.length } }).toEqual({
      first: { updatePackageVersion: 0, writeChangelog: 1, commit: 1, createTag: 1, sections: 1 },
      second: { updatePackageVersion: 0, writeChangelog: 0, commit: 0, createTag: 0, sections: 0 },
    });
  });

  it("tags HEAD with no commit when the release files were committed under another subject", () => {
    const fake = writtenRepo();
    fake.land("chore: bump", RELEASE_FILES);

    fake.run();

    expect({ calls: releaseCalls(fake.deps), tags: fake.repo.tags }).toEqual({
      calls: { updatePackageVersion: 0, writeChangelog: 0, commit: 0, createTag: 1 },
      tags: ["v1.0.0", "v1.1.0"],
    });
  });

  it("tags a release commit that also changed a path outside the staged set, without a second commit", () => {
    const fake = writtenRepo();
    fake.repo.work["src/a.ts"] = "export {};\n";
    fake.land("chore: release 1.1.0", [...RELEASE_FILES, "src/a.ts"]);

    fake.run();

    expect({ commit: fake.deps.commit.mock.calls.length, tags: fake.repo.tags }).toEqual({ commit: 0, tags: ["v1.0.0", "v1.1.0"] });
  });

  it("writes and commits the release over a commit that has its subject and another version", () => {
    const fake = createFakeRepo({ subject: "chore: release 1.1.0", committed: [...RELEASE_FILES] });

    fake.run();

    expect({ calls: releaseCalls(fake.deps), tagged: fake.repo.head["package.json"] }).toEqual({
      calls: { updatePackageVersion: 1, writeChangelog: 1, commit: 1, createTag: 1 },
      tagged: MANIFEST_1_1_0,
    });
  });

  it("commits the file a release commit left out, then tags", () => {
    const fake = writtenRepo();
    fake.land("chore: release 1.1.0", ["package.json", "CHANGELOG.md"]);

    fake.run();

    expect({ commits: fake.deps.commit.mock.calls, tags: fake.repo.tags }).toEqual({
      commits: [["/project", "chore: release 1.1.0", [SECTIONS_FILE], "2".repeat(40)]],
      tags: ["v1.0.0", "v1.1.0"],
    });
  });

  it("accepts a release commit that is a subset of the staged set holding every file forge writes", () => {
    const fake = writtenRepo({ head: { "package.json": MANIFEST_1_0_0, "CHANGELOG.md": WRITTEN, "bun.lock": "lock\n", [SECTIONS_FILE]: "{}\n" } });
    fake.land("chore: release 1.1.0", ["package.json", "CHANGELOG.md", "bun.lock", SECTIONS_FILE]);

    fake.run([], RESUME_FLAGS, { stageFiles: ["package.json", "CHANGELOG.md", "bun.lock"] });

    expect({ commit: fake.deps.commit.mock.calls.length, tags: fake.repo.tags }).toEqual({ commit: 0, tags: ["v1.0.0", "v1.1.0"] });
  });

  it("reports a working tree git cannot list as a git error", () => {
    const fake = createFakeRepo();
    fake.deps.worktreeChanges.mockImplementation((): readonly string[] | undefined => undefined);

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "git-error",
      message: "Cannot list what the working tree at /project changes against HEAD.",
    });
  });
});

describe("createReleaseCommand() — the clean-tree check on a written release", () => {
  it("refuses a change beyond the release files, naming it", () => {
    const fake = writtenRepo();
    fake.repo.untracked = ["src/new.ts"];

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "working-tree-dirty",
      message:
        "Working tree changes src/new.ts, which the 1.1.0 release does not carry. Commit them or have the user set them aside, or run the release with --allow-dirty.",
    });
  });

  it("commits only the release files past that change under --allow-dirty", () => {
    const fake = writtenRepo();
    fake.repo.untracked = ["src/new.ts"];

    fake.run([], { ...RESUME_FLAGS, "allow-dirty": true });

    expect(fake.deps.commit.mock.calls).toEqual([["/project", "chore: release 1.1.0", RELEASE_FILES, FIRST_HEAD]]);
  });

  it("refuses a dirty tree on a committed release", () => {
    const fake = committedRepo();
    fake.repo.untracked = ["src/new.ts"];

    expect(outcomeOf(() => fake.run())).toBe("working-tree-dirty");
  });
});

describe("createReleaseCommand() — a release already tagged", () => {
  it("says it is already at the version, and prints the push when the remote lacks the tag", () => {
    const fake = committedRepo();
    fake.repo.tags.push("v1.1.0");

    expect(fake.run()).toEqual([
      "Already at 1.1.0 — nothing to release.",
      "v1.1.0 is not on the remote yet. The user pushes it from the host:\n  git push origin refs/tags/v1.1.0",
    ]);
  });

  it("prints no push when the remote carries the tag", () => {
    const fake = committedRepo();
    fake.repo.tags.push("v1.1.0");
    fake.repo.remote = ["v1.0.0", "v1.1.0"];

    expect(fake.run()).toEqual(["Already at 1.1.0 — nothing to release."]);
  });

  it("prints no push when the remote cannot be reached", () => {
    const fake = committedRepo();
    fake.repo.tags.push("v1.1.0");
    fake.repo.remote = null;

    expect(fake.run()).toEqual(["  (remote unreachable — could not confirm v1.1.0 is pushed)", "Already at 1.1.0 — nothing to release."]);
  });

  it("prints the push for a resolved version whose tag already exists locally", () => {
    const fake = createFakeRepo();
    fake.repo.tags.push("v1.1.0");
    fake.deps.resolveVersion.mockImplementation((): VersionResult => ({ version: "1.1.0", reason: "auto-minor", previous: "v1.0.0" }));

    expect(fake.run()).toEqual([
      "\nTag v1.1.0 already exists — nothing to release.",
      "v1.1.0 is not on the remote yet. The user pushes it from the host:\n  git push origin refs/tags/v1.1.0",
    ]);
  });
});

describe("createReleaseCommand() — the gate record", () => {
  const PUT_BACK = `The release put back ${RELEASE_FILES.join(", ")} as it found them.`;
  const SKIPPED = "\n`bun run verify:push` already passed on these v1.1.0 files — not running it again.";

  it("records the version, HEAD's tree, the tree the gate judged, each staged file's sha256, the gate command and when it passed", () => {
    const fake = createFakeRepo();
    const baseTree = treeOf(fake.repo.head);

    fake.run();

    expect(fake.deps.writeGateRecord.mock.calls).toEqual([
      [
        "/project",
        "v1.1.0",
        {
          version: "1.1.0",
          baseTree,
          tree: treeOf(fake.repo.head),
          files: Object.fromEntries(RELEASE_FILES.map((path) => [path, sha256Hex(fake.repo.work[path] ?? "")])),
          gateCommand: ["bun", "run", "verify:push"],
          passedAt: new Date(2026, 1, 3).toISOString(),
        },
      ],
    ]);
  });

  it("skips the gate on a written release whose record matches HEAD and the working files", () => {
    const fake = writtenRepo();

    const logs = fake.run();

    expect({ gate: fake.deps.runGate.mock.calls.length, skipped: logs.includes(SKIPPED) }).toEqual({ gate: 0, skipped: true });
  });

  it("runs the gate again on a written release when HEAD is no longer the record's base", () => {
    const fake = writtenRepo();
    fake.repo.head["src/b.ts"] = "export const b = 1;\n";
    fake.repo.work["src/b.ts"] = "export const b = 1;\n";

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("does not take HEAD^ as a written release's base", () => {
    const fake = writtenRepo();
    const record = fake.repo.records.get("v1.1.0");
    if (record === undefined) throw new Error("expected a gate record");
    fake.repo.records.set("v1.1.0", { ...record, baseTree: treeOf(fake.repo.parentHead) });

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("runs the gate again on a written release when a file no longer hashes as recorded", () => {
    const fake = writtenRepo();
    const record = fake.repo.records.get("v1.1.0");
    if (record === undefined) throw new Error("expected a gate record");
    fake.repo.records.set("v1.1.0", { ...record, files: { ...record.files, "package.json": sha256Hex("something else") } });

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("runs the gate again when the record names another gate command", () => {
    const fake = writtenRepo();

    fake.run([], RESUME_FLAGS, { gateCommand: ["bun", "run", "verify:review"] });

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:review"]]]);
  });

  it("runs the gate again when the record covers another file set", () => {
    const fake = writtenRepo();
    const record = fake.repo.records.get("v1.1.0");
    if (record === undefined) throw new Error("expected a gate record");
    fake.repo.records.set("v1.1.0", { ...record, files: { ...record.files, "bun.lock": sha256Hex("lock\n") } });

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("skips the gate on a committed release whose record matches HEAD^ and HEAD's blobs", () => {
    const fake = committedRepo();

    const logs = fake.run();

    expect({ gate: fake.deps.runGate.mock.calls.length, skipped: logs.includes(SKIPPED) }).toEqual({ gate: 0, skipped: true });
  });

  it("runs the gate again on a committed release whose HEAD blob differs from what the gate passed", () => {
    const fake = writtenRepo();
    fake.repo.work["CHANGELOG.md"] = `${fake.repo.work["CHANGELOG.md"]}\n- edited before the host commit`;
    fake.land("chore: release 1.1.0", RELEASE_FILES);

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("reopens a committed release whose [V] body was edited after the host commit, and gates the new bytes", () => {
    const fake = committedRepo();
    fake.repo.work["CHANGELOG.md"] = (fake.repo.work["CHANGELOG.md"] ?? "").replace("- a thing", "- a thing\n- edited after the host commit");

    fake.run();

    expect({ gate: fake.deps.runGate.mock.calls.length, commits: fake.deps.commit.mock.calls }).toEqual({
      gate: 1,
      commits: [["/project", "chore: release 1.1.0", ["CHANGELOG.md", SECTIONS_FILE], "2".repeat(40)]],
    });
  });

  it("runs the gate again on a committed release whose parent is not the record's base", () => {
    const fake = committedRepo();
    fake.repo.parentHead = { ...fake.repo.parentHead, "src/b.ts": "export const b = 1;\n" };

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it.each([
    { what: "that also carries another file", subject: "chore: release 1.1.0", files: [...RELEASE_FILES, "src/a.ts"] },
    { what: "under another subject", subject: "chore: bump", files: RELEASE_FILES },
  ])("runs the gate again before tagging a release commit $what, though the record matches its release files", ({ subject, files }) => {
    const fake = writtenRepo();
    fake.repo.work["src/a.ts"] = "export {};\n";
    fake.land(subject, files);
    fake.repo.work = { ...fake.repo.head };

    fake.run();

    expect({ gate: fake.deps.runGate.mock.calls, tags: fake.repo.tags }).toEqual({
      gate: [["/project", ["bun", "run", "verify:push"]]],
      tags: ["v1.0.0", "v1.1.0"],
    });
  });

  it("never consults a record on a fresh release", () => {
    const fake = createFakeRepo();
    fake.repo.records.set("v1.1.0", {
      version: "1.1.0",
      baseTree: treeOf(fake.repo.head),
      tree: treeOf(fake.repo.head),
      files: {},
      gateCommand: ["bun", "run", "verify:push"],
      passedAt: "2026-01-01T00:00:00.000Z",
    });

    fake.run();

    expect({ read: fake.deps.readGateRecord.mock.calls.length, gate: fake.deps.runGate.mock.calls.length }).toEqual({ read: 0, gate: 1 });
  });

  it("writes no record when the gate was skipped by a matching one", () => {
    const fake = writtenRepo();

    fake.run();

    expect(fake.deps.writeGateRecord).not.toHaveBeenCalled();
  });

  it("writes no record for a gate run under --allow-dirty over changes the release does not carry, so a clean rerun gates again", () => {
    const fake = createFakeRepo();
    fake.repo.untracked = ["scratch.ts"];

    const logs = fake.run([], { ...RESUME_FLAGS, "allow-dirty": true });

    expect({ gate: fake.deps.runGate.mock.calls.length, write: fake.deps.writeGateRecord.mock.calls.length }).toEqual({ gate: 1, write: 0 });
    expect(logs).toContain("  (the gate ran with scratch.ts changed, which the release does not carry, so it is not recorded)");
  });

  it("refuses with no tag or record, and puts its files back, when HEAD moves while the gate runs", () => {
    const fake = createFakeRepo();
    const work = { ...fake.repo.work };
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      fake.repo.headSha = "9".repeat(40);
      return "passed";
    });

    const err = errorFrom(() => fake.run());

    expect({ kind: err.kind, message: err.message, tags: fake.repo.tags, records: fake.repo.records.size, work: fake.repo.work }).toEqual({
      kind: "gate-outdated",
      message:
        "HEAD moved from 11111111 to 99999999 while `bun run verify:push` ran, so it did not judge what v1.1.0 would name, and v1.1.0 was not cut.\n" +
        "Run the release again once nothing writes to this checkout, the gate itself included: ignore the files it leaves behind.\n" +
        PUT_BACK,
      tags: ["v1.0.0"],
      records: 0,
      work,
    });
  });

  for (const [state, start] of [
    ["fresh", createFakeRepo],
    ["written", writtenRepo],
  ] as const) {
    it(`refuses, with no tag or record, when package.json changes while the gate runs on a ${state} release`, () => {
      const fake = start();
      fake.repo.records.clear();
      fake.deps.runGate.mockImplementation((): GateOutcome => {
        fake.repo.work["package.json"] = (fake.repo.work["package.json"] ?? "").replace("fixture", "renamed");
        return "passed";
      });

      const err = errorFrom(() => fake.run());

      expect({ kind: err.kind, tags: fake.repo.tags, records: fake.repo.records.size, commits: fake.deps.commit.mock.calls.length }).toEqual({
        kind: "gate-outdated",
        tags: ["v1.0.0"],
        records: 0,
        commits: 0,
      });
    });
  }

  it("refuses with no tag or record, puts its files back and keeps the edit, when a file the release does not carry changes while the gate runs", () => {
    const fake = createFakeRepo();
    const work = { ...fake.repo.work };
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      fake.repo.work["src/a.ts"] = "export const a = 2;\n";
      return "passed";
    });

    const err = errorFrom(() => fake.run());

    expect({ message: err.message.split("\n")[0], tags: fake.repo.tags, records: fake.repo.records.size, work: fake.repo.work }).toEqual({
      message: "the working tree changed while `bun run verify:push` ran, so it did not judge what v1.1.0 would name, and v1.1.0 was not cut.",
      tags: ["v1.0.0"],
      records: 0,
      work: { ...work, "src/a.ts": "export const a = 2;\n" },
    });
  });

  it("does not run the gate when git cannot hash the working tree, and puts its files back", () => {
    const fake = createFakeRepo();
    const work = { ...fake.repo.work };
    fake.deps.worktreeHash.mockImplementation((): string | undefined => undefined);

    expect({ kind: errorFrom(() => fake.run()).kind, gate: fake.deps.runGate.mock.calls.length }).toEqual({ kind: "git-error", gate: 0 });
    expect(fake.repo.work).toEqual(work);
  });

  it("commits on the HEAD it judged and tags the commit that landed", () => {
    const fake = createFakeRepo();

    fake.run();

    expect({ parent: fake.deps.commit.mock.calls[0]?.[3], tagged: fake.deps.createTag.mock.calls }).toEqual({
      parent: FIRST_HEAD,
      tagged: [["/project", "v1.1.0", fake.repo.headSha]],
    });
  });

  it("writes no record under --allow-unverified", () => {
    const fake = createFakeRepo();

    fake.run([], { ...RESUME_FLAGS, "allow-unverified": true });

    expect({ gate: fake.deps.runGate.mock.calls.length, write: fake.deps.writeGateRecord.mock.calls.length }).toEqual({ gate: 0, write: 0 });
  });

  it("prints a note and still commits and tags when the record cannot be written", () => {
    const fake = createFakeRepo();
    fake.deps.writeGateRecord.mockImplementation((): void => {
      throw new Error("EROFS: read-only file system");
    });

    const logs = fake.run();

    expect({ note: logs.filter((line) => line.startsWith("  (could not record")), subject: fake.repo.subject, tags: fake.repo.tags }).toEqual({
      note: ["  (could not record the gate run, so a resumed release runs it again: EROFS: read-only file system)"],
      subject: "chore: release 1.1.0",
      tags: ["v1.0.0", "v1.1.0"],
    });
  });

  it.each([
    ["failed", "`bun run verify:push` failed, so v1.1.0 was not cut.", "gate-failed"],
    ["unrunnable", "`bun run verify:push` could not be run, so v1.1.0 was not cut.", "gate-unrunnable"],
  ] as const)("puts back every file it wrote when the gate is %s on a fresh release, and says so", (outcome, first, kind) => {
    const fake = createFakeRepo();
    delete fake.repo.head[SECTIONS_FILE];
    delete fake.repo.work[SECTIONS_FILE];
    const work = { ...fake.repo.work };
    fake.deps.runGate.mockImplementation((): GateOutcome => outcome);

    const err = errorFrom(() => fake.run());

    const lines = err.message.split("\n");
    expect([err.kind, lines[0], lines.at(-1)]).toEqual([kind, first, PUT_BACK]);
    expect([fake.repo.work, fake.repo.tags, fake.repo.records.size]).toEqual([work, ["v1.0.0"], 0]);
  });

  it("claims to put nothing back when the gate fails on a release an earlier run wrote", () => {
    const fake = writtenRepo();
    fake.repo.records.clear();
    const work = { ...fake.repo.work };
    fake.deps.runGate.mockImplementation((): GateOutcome => "failed");

    expect(errorFrom(() => fake.run()).message).toBe(
      "`bun run verify:push` failed, so v1.1.0 was not cut.\n" +
        "Fix what it reported and run the release again, or use --allow-unverified to tag anyway.",
    );
    expect(fake.repo.work).toEqual(work);
  });

  it("keeps and names a release file edited while the gate ran, and puts back the others", () => {
    const fake = createFakeRepo();
    const work = { ...fake.repo.work };
    let edited = "";
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      edited = `${fake.repo.work["CHANGELOG.md"]}\n- edited during the gate`;
      fake.repo.work["CHANGELOG.md"] = edited;
      return "failed";
    });

    expect(
      errorFrom(() => fake.run())
        .message.split("\n")
        .slice(-2),
    ).toEqual([
      `The release put back package.json, ${SECTIONS_FILE} as it found them.`,
      "It left CHANGELOG.md alone, because it changed while the gate ran.",
    ]);
    expect(fake.repo.work).toEqual({ ...work, "CHANGELOG.md": edited });
  });

  it("does not undo release files someone committed while the gate ran", () => {
    const fake = createFakeRepo();
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      fake.land("wip", RELEASE_FILES);
      return "passed";
    });

    const err = errorFrom(() => fake.run());

    expect([err.kind, err.message.split("\n").slice(-3), fake.repo.work]).toEqual([
      "gate-outdated",
      RELEASE_FILES.map((path) => `It left ${path} alone, because it was committed while the gate ran.`),
      fake.repo.head,
    ]);
  });

  it("puts its files back when it cannot read what the gate is to judge", () => {
    const fake = createFakeRepo();
    const work = { ...fake.repo.work };
    fake.deps.resolveTree.mockImplementation((): string => {
      throw new ReleaseError("git-error", "git rev-parse failed");
    });

    expect(errorFrom(() => fake.run()).message).toBe(`git rev-parse failed\n${PUT_BACK}`);
    expect([fake.deps.runGate.mock.calls.length, fake.repo.work]).toEqual([0, work]);
  });

  it("names a file it could not put back, and why", () => {
    const fake = createFakeRepo();
    fake.deps.runGate.mockImplementation((): GateOutcome => "failed");
    fake.deps.restoreFile.mockImplementation((): void => {
      throw new Error("EROFS: read-only file system");
    });

    expect(
      errorFrom(() => fake.run())
        .message.split("\n")
        .slice(-3),
    ).toEqual(RELEASE_FILES.map((path) => `It could not put back ${path}: EROFS: read-only file system`));
  });

  it("resumes a release whose tag failed after the commit, tagging it without running the gate again", () => {
    const fake = createFakeRepo();
    let attempts = 0;
    fake.deps.createTag.mockImplementation((_cwd: string, tag: string): void => {
      attempts += 1;
      if (attempts === 1) throw new Error("fatal: cannot lock ref");
      fake.repo.tags.push(tag);
    });
    outcomeOf(() => fake.run());

    fake.run();

    expect({ gate: fake.deps.runGate.mock.calls.length, commit: fake.deps.commit.mock.calls.length, tags: fake.repo.tags }).toEqual({
      gate: 1,
      commit: 1,
      tags: ["v1.0.0", "v1.1.0"],
    });
  });
});

describe("createReleaseCommand() — clearing the release commit for a push", () => {
  type Fake = ReturnType<typeof createFakeRepo>;
  const at = (fake: Fake, tier: GateTier | undefined): Fake => {
    fake.deps.gatedTier.mockImplementation(() => tier);
    return fake;
  };
  const UNCLEARED = `○ this release did not clear ${"2".repeat(40)}`;
  const cleared = (fake: Fake) => fake.deps.recordVerifiedCommit.mock.calls.map(([, commit, record]) => [commit, record.tree, record.passedAt]);
  const interrupted = (tier: GateTier | undefined): Fake => {
    const fake = at(createFakeRepo(), tier);
    fake.deps.commit.mockImplementation((): string | null => {
      throw new ReleaseError("git-error", "interrupted");
    });
    outcomeOf(() => fake.run());
    fake.deps.commit.mockImplementation((_cwd: string, message: string, files: string[]): string | null => fake.land(message, files));
    fake.clear();
    return at(fake, undefined);
  };

  it("asks for the tier of the tree the gate judged, then records the commit it tagged and says so", () => {
    const fake = at(createFakeRepo(), "push");

    const logs = fake.run();

    expect(fake.deps.gatedTier.mock.calls).toEqual([["/project", treeOf(fake.repo.head)]]);
    expect(cleared(fake)).toEqual([["2".repeat(40), treeOf(fake.repo.head), new Date(2026, 1, 3).toISOString()]]);
    expect(logs).toContain(`\n✓ ${"2".repeat(40)} may be pushed`);
  });

  it("keeps the tier on the gate record, so a resumed release that skips the gate records its commit too", () => {
    const fake = interrupted("push");
    fake.repo.today = new Date(2026, 1, 4);

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([]);
    expect(cleared(fake)).toEqual([["2".repeat(40), treeOf(fake.repo.head), new Date(2026, 1, 3).toISOString()]]);
  });

  it.each([undefined, "static", "unit", "runtime"] as const)("records nothing, fresh or resumed, when the gate's receipt names %p", (tier) => {
    const fresh = at(createFakeRepo(), tier);
    const logs = fresh.run();
    const resumed = interrupted(tier);
    resumed.run();

    expect([fresh.repo.tags.includes("v1.1.0"), resumed.repo.tags.includes("v1.1.0")]).toEqual([true, true]);
    expect([cleared(fresh), cleared(resumed)]).toEqual([[], []]);
    expect(logs.filter((line) => line.includes(UNCLEARED))).toHaveLength(1);
  });

  it("records nothing under --allow-unverified, even with a push receipt on record, and says so", () => {
    const fake = at(createFakeRepo(), "push");

    const logs = fake.run([], { ...RESUME_FLAGS, "allow-unverified": true });

    expect([fake.repo.tags.includes("v1.1.0"), cleared(fake)]).toEqual([true, []]);
    expect(logs.filter((line) => line.includes(UNCLEARED))).toHaveLength(1);
  });

  it("records nothing when the gate judged a change the release does not carry", () => {
    const fake = at(createFakeRepo(), "push");
    fake.repo.work["src/new.ts"] = "export {};\n";

    const logs = fake.run([], { ...RESUME_FLAGS, "allow-dirty": true });

    expect([fake.repo.tags.includes("v1.1.0"), cleared(fake)]).toEqual([true, []]);
    expect(logs.filter((line) => line.includes(UNCLEARED))).toHaveLength(1);
  });

  it("clears nothing when a change the release left out is committed on top while the tag is cut", () => {
    const fake = at(createFakeRepo(), "push");
    fake.repo.work["src/new.ts"] = "export {};\n";
    fake.deps.createTag.mockImplementation((_cwd: string, tag: string): void => {
      fake.repo.tags.push(tag);
      fake.land("feat: the change left out", ["src/new.ts"]);
    });

    const logs = fake.run([], { ...RESUME_FLAGS, "allow-dirty": true });

    expect([fake.repo.tags.includes("v1.1.0"), fake.repo.headSha, cleared(fake)]).toEqual([true, "3".repeat(40), []]);
    expect(logs.filter((line) => line.includes(UNCLEARED))).toHaveLength(1);
  });

  it("clears nothing on a resumed release whose record names another tree than the commit's", () => {
    const fake = interrupted("push");
    const record = fake.repo.records.get("v1.1.0");
    if (record === undefined) throw new Error("expected a gate record");
    fake.repo.records.set("v1.1.0", { ...record, tree: "f".repeat(40) });

    fake.run();

    expect([fake.repo.tags.includes("v1.1.0"), cleared(fake)]).toEqual([true, []]);
  });

  describe("with a stageFiles path the commit does not hold", () => {
    const CONFIG = { stageFiles: ["package.json", "CHANGELOG.md", "bun.lock"] };
    const committedWithLock = (): Fake => {
      const fake = at(committedRepo(), "push");
      fake.repo.head["bun.lock"] = "broken\n";
      fake.repo.work["bun.lock"] = "fixed\n";
      fake.repo.records.clear();
      return fake;
    };

    it("refuses to resume a committed release over it, before the gate runs", () => {
      const fake = committedWithLock();

      expect(outcomeOf(() => fake.run([], RESUME_FLAGS, CONFIG))).toBe("working-tree-dirty");
      expect([fake.deps.runGate.mock.calls, fake.deps.writeGateRecord.mock.calls, cleared(fake)]).toEqual([[], [], []]);
    });

    it("records neither the gate nor the commit when --allow-dirty resumes a committed release over it", () => {
      const fake = committedWithLock();

      fake.run([], { ...RESUME_FLAGS, "allow-dirty": true }, CONFIG);

      expect(fake.deps.runGate.mock.calls).toHaveLength(1);
      expect([fake.repo.tags.includes("v1.1.0"), fake.deps.writeGateRecord.mock.calls, cleared(fake)]).toEqual([true, [], []]);
    });

    it("clears nothing when the gate judged a changelog edit stageFiles leaves out", () => {
      const fake = at(createFakeRepo(), "push");
      fake.repo.work["CHANGELOG.md"] = (fake.repo.work["CHANGELOG.md"] ?? "").replace("- a thing", "- a thing\n- another");

      fake.run([], RESUME_FLAGS, { stageFiles: ["package.json"] });

      expect([fake.repo.tags.includes("v1.1.0"), cleared(fake)]).toEqual([true, []]);
    });
  });

  it("clears a clean committed release its own gate run judged", () => {
    const fake = at(committedRepo(), "push");
    fake.repo.records.clear();
    const head = fake.repo.headSha;

    fake.run();

    expect([fake.deps.runGate.mock.calls.length, cleared(fake).map(([commit]) => commit)]).toEqual([1, [head]]);
  });

  it("records nothing when the tag could not be cut", () => {
    const fake = at(createFakeRepo(), "push");
    fake.deps.createTag.mockImplementation((): void => {
      throw new Error("no tag");
    });

    expect([outcomeOf(() => fake.run()), cleared(fake)]).toEqual(["git-error", []]);
  });

  it("still tags, and says a push will be refused, when the record cannot be written", () => {
    const fake = at(createFakeRepo(), "push");
    fake.deps.recordVerifiedCommit.mockImplementation(() => false);

    const logs = fake.run();

    expect(fake.repo.tags).toContain("v1.1.0");
    expect(logs.some((line) => line.includes("its record could not be written"))).toBe(true);
  });
});

describe("forge release end to end in a real repository", () => {
  const CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n- a thing\n\n---\n\n## [1.0.0] — 2026-01-01\n\nbody\n";

  function git(root: string, args: string[]): string {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf-8", env: worktreeGitEnv() });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout;
  }

  function releaseRepo({ ignoresForge = true, sectionsFile = SECTIONS_FILE } = {}): { root: string; gateLog: string; scratch: string } {
    const scratch = mkdtempSync(join(tmpdir(), "forge-release-gate-"));
    const gateLog = join(scratch, "runs");
    writeFileSync(gateLog, "");
    const root = worktreeFixture({
      "package.json": MANIFEST_1_0_0,
      "CHANGELOG.md": CHANGELOG,
      [SECTIONS_FILE]: "{}\n",
      "config/release.config.ts": `export const releaseConfig = { sectionsFile: ${JSON.stringify(sectionsFile)}, gateCommand: ["sh", "-c", "echo ran >> '${gateLog}'"] };\n`,
      ...(ignoresForge ? { ".gitignore": ".forge/\n" } : {}),
      "src/a.ts": "export {};\n",
    });
    const config = join(root, ".git", "config");
    writeFileSync(config, `${readFileSync(config, "utf-8")}[user]\n\tname = gate\n\temail = gate@fixture.invalid\n[commit]\n\tgpgsign = false\n`);
    git(root, ["tag", "v1.0.0"]);
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
    git(root, ["commit", "-q", "-am", "feat: a thing"]);
    return { root, gateLog, scratch };
  }

  async function release(root: string, flags: Partial<typeof RESUME_FLAGS> = {}): Promise<string[]> {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => logs.push(msg);
    try {
      await createReleaseBinCommand().run?.([], { ...RESUME_FLAGS, ...flags, root, config: undefined });
    } finally {
      console.log = origLog;
    }
    return logs;
  }

  function releaseHeadings(source: string): string[] {
    return source.split("\n").filter((line) => line.startsWith("## [1.0.1]"));
  }

  function snapshot(root: string, gateLog: string) {
    const work = readFileSync(join(root, "CHANGELOG.md"), "utf-8");
    return {
      workHeadings: releaseHeadings(work).length,
      headHeadings: releaseHeadings(git(root, ["show", "HEAD:CHANGELOG.md"])).length,
      version: JSON.parse(readFileSync(join(root, "package.json"), "utf-8")).version,
      tagged: git(root, ["tag", "--list", "v1.0.1"]).trim() === "v1.0.1",
      gateRuns: readFileSync(gateLog, "utf-8").split("\n").filter(Boolean).length,
    };
  }

  function cleanup(fixture: { root: string; scratch: string }): void {
    rmSync(fixture.root, { recursive: true, force: true });
    rmSync(fixture.scratch, { recursive: true, force: true });
  }

  it("commits and tags once, and a rerun finds it already released", async () => {
    const fixture = releaseRepo();
    try {
      await release(fixture.root);
      const rerun = await release(fixture.root);

      expect({
        rerun,
        state: snapshot(fixture.root, fixture.gateLog),
        record: existsSync(join(fixture.root, ".git", "forge-release", "v1.0.1.json")),
        forgeDir: existsSync(join(fixture.root, ".forge")),
      }).toEqual({
        rerun: ["  (remote unreachable — could not confirm v1.0.1 is pushed)", "Already at 1.0.1 — nothing to release."],
        state: { workHeadings: 1, headHeadings: 1, version: "1.0.1", tagged: true, gateRuns: 1 },
        record: true,
        forgeDir: false,
      });
    } finally {
      cleanup(fixture);
    }
  });

  it.each([
    ["push", true, "* -text\n"],
    ["runtime", false, "* -text\n"],
    ["push", true, "*.bat text eol=crlf\n"],
  ] as const)("clears the release commit from the receipt a real %s gate leaves: %p, under .gitattributes %j", async (tier, clears, attributes) => {
    const fixture = releaseRepo();
    const { root } = fixture;
    try {
      const bin = join(import.meta.dir, "../root/bin.ts");
      const gate = ["bun", bin, "verify", "--root", root, "--tier", tier];
      writeFileSync(join(root, "config/release.config.ts"), `export const releaseConfig = { gateCommand: ${JSON.stringify(gate)} };\n`);
      const rows = `[{ label: "ok", run: () => ({ ok: true, findings: [], summary: "" }) }]`;
      writeFileSync(
        join(root, DEFAULT_STEPS_CONFIG),
        `export const stepsConfig = { tiers: { static: ${rows}, unit: ${rows}, runtime: ${rows}, push: ${rows} } };\n`,
      );
      writeFileSync(join(root, ".gitattributes"), attributes);
      writeFileSync(join(root, "run.bat"), "echo a\r\n");
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", "chore: gate"]);

      await release(root);

      const commit = git(root, ["rev-parse", "v1.0.1^{commit}"]).trim();
      expect(existsSync(join(root, ".git", "forge-verified", commit))).toBe(clears);
    } finally {
      cleanup(fixture);
    }
  });

  it("cuts a release whose commit the push hook takes to main, then as a tag, then to production, in that order alone", async () => {
    const fixture = releaseRepo();
    const { root, scratch } = fixture;
    try {
      const remote = join(scratch, "remote.git");
      git(root, ["init", "-q", "--bare", remote]);
      git(root, ["remote", "add", "origin", remote]);
      const gate = ["bun", join(import.meta.dir, "../root/bin.ts"), "verify", "--root", root, "--tier", "push"];
      writeFileSync(join(root, "config/release.config.ts"), `export const releaseConfig = { gateCommand: ${JSON.stringify(gate)} };\n`);
      const rows = `[{ label: "ok", run: () => ({ ok: true, findings: [], summary: "" }) }]`;
      writeFileSync(
        join(root, DEFAULT_STEPS_CONFIG),
        `export const stepsConfig = { tiers: { static: ${rows}, unit: ${rows}, runtime: ${rows}, push: ${rows} } };\n`,
      );
      const manifest = JSON.parse(MANIFEST_1_0_0);
      writeFileSync(join(root, "package.json"), `${JSON.stringify({ ...manifest, scripts: { "verify:push": gate.join(" ") } }, null, 2)}\n`);
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", "chore: gate"]);
      git(root, ["push", "-q", "origin", "HEAD:refs/heads/main", "v1.0.0"]);
      git(root, ["config", "hook.forge-production.command", `sh '${join(import.meta.dir, "../gate/hooks/pre-push.sh")}'`]);
      git(root, ["config", "hook.forge-production.event", "pre-push"]);

      await release(root, { "allow-branch": true });

      const takes = (ref: string): boolean => spawnSync("git", ["push", "-q", "origin", ref], { cwd: root, env: worktreeGitEnv() }).status === 0;
      const [main, tag, production] = ["HEAD:refs/heads/main", "refs/tags/v1.0.1", "HEAD:refs/heads/production"] as const;
      expect([takes(tag), takes(production)]).toEqual([false, false]);
      expect([takes(main), takes(tag), takes(production)]).toEqual([true, true, true]);
    } finally {
      cleanup(fixture);
    }
  });

  it("leaves a clean checkout when the gate fails, though the gate saw the release written", async () => {
    const fixture = releaseRepo();
    const { root, gateLog } = fixture;
    try {
      const gate = ["sh", "-c", `git status --porcelain >> '${gateLog}'; exit 1`];
      writeFileSync(join(root, "config/release.config.ts"), `export const releaseConfig = { gateCommand: ${JSON.stringify(gate)} };\n`);
      git(root, ["rm", "-q", "--cached", SECTIONS_FILE]);
      rmSync(join(root, SECTIONS_FILE));
      git(root, ["commit", "-q", "-am", "chore: gate"]);

      const thrown = await release(root).catch((error: unknown) => error);

      expect([thrown instanceof ReleaseError && thrown.kind, git(root, ["status", "--porcelain"])]).toEqual(["gate-failed", ""]);
      expect(readFileSync(gateLog, "utf-8")).toBe(` M CHANGELOG.md\n M package.json\n?? ${SECTIONS_FILE}\n`);
    } finally {
      cleanup(fixture);
    }
  });

  it("gates again over a record an older forge wrote, which names no tree", async () => {
    const fixture = releaseRepo();
    const { root, gateLog } = fixture;
    try {
      await release(root);
      git(root, ["tag", "-d", "v1.0.1"]);
      const path = join(root, ".git", "forge-release", "v1.0.1.json");
      const { tree, ...older } = JSON.parse(readFileSync(path, "utf-8"));
      await release(root);
      const resumed = snapshot(root, gateLog).gateRuns;
      git(root, ["tag", "-d", "v1.0.1"]);
      writeFileSync(path, JSON.stringify(older));

      await release(root);

      expect([tree, resumed, snapshot(root, gateLog).gateRuns]).toEqual([git(root, ["rev-parse", "HEAD^{tree}"]).trim(), 1, 2]);
    } finally {
      cleanup(fixture);
    }
  });

  it("creates the directory of a sectionsFile the repository does not have yet, and tags the release", async () => {
    const fixture = releaseRepo({ sectionsFile: "release/digests/sections.json" });
    try {
      await release(fixture.root);
      expect([
        Object.keys(JSON.parse(git(fixture.root, ["show", "v1.0.1:release/digests/sections.json"]))),
        snapshot(fixture.root, fixture.gateLog).tagged,
      ]).toEqual([["1.0.1", "1.0.0"], true]);
    } finally {
      cleanup(fixture);
    }
  });

  it.each(["--skip-worktree", "--assume-unchanged"])("refuses an edit %s hides from git status, which the tag would not hold", async (flag) => {
    const fixture = releaseRepo();
    const { root, gateLog } = fixture;
    try {
      git(root, ["update-index", flag, "src/a.ts"]);
      writeFileSync(join(root, "src/a.ts"), "export const hidden = 1;\n");

      const thrown = await release(root).catch((error: unknown) => error);

      expect({
        porcelain: git(root, ["status", "--porcelain"]),
        refusal: thrown instanceof ReleaseError ? [thrown.kind, thrown.message.includes("src/a.ts")] : String(thrown),
        tagged: git(root, ["tag", "--list", "v1.0.1"]).trim(),
        gateRuns: readFileSync(gateLog, "utf-8"),
      }).toEqual({ porcelain: "", refusal: ["working-tree-dirty", true], tagged: "", gateRuns: "" });
    } finally {
      cleanup(fixture);
    }
  });

  it("leaves no gate record in a work tree that ignores nothing, since the record lives in the git directory", async () => {
    const fixture = releaseRepo({ ignoresForge: false });
    const { root, gateLog } = fixture;
    try {
      await release(root);

      expect({ untracked: git(root, ["ls-files", "--others", "--exclude-standard"]).trim(), final: snapshot(root, gateLog) }).toEqual({
        untracked: "",
        final: { workHeadings: 1, headHeadings: 1, version: "1.0.1", tagged: true, gateRuns: 1 },
      });
    } finally {
      cleanup(fixture);
    }
  });

  it("refuses an untracked file the release does not carry when status.showUntrackedFiles=no hides it from git status", async () => {
    const fixture = releaseRepo();
    const { root, gateLog } = fixture;
    try {
      git(root, ["config", "status.showUntrackedFiles", "no"]);
      writeFileSync(join(root, "src/new.ts"), "export const fresh = 1;\n");

      let thrown: unknown;
      try {
        await release(root);
      } catch (error) {
        thrown = error;
      }

      expect({
        porcelain: git(root, ["status", "--porcelain"]),
        refusal: thrown instanceof ReleaseError ? thrown.kind : String(thrown),
        tagged: git(root, ["tag", "--list", "v1.0.1"]).trim(),
        gateRuns: readFileSync(gateLog, "utf-8"),
      }).toEqual({ porcelain: "", refusal: "working-tree-dirty", tagged: "", gateRuns: "" });
    } finally {
      cleanup(fixture);
    }
  });

  it("commits and tags past a pre-commit hook that would refuse, since the release commit runs no git hook", async () => {
    const fixture = releaseRepo();
    const { root, gateLog } = fixture;
    try {
      const hook = join(root, ".git", "hooks", "pre-commit");
      writeFileSync(hook, "#!/bin/sh\nexit 1\n");
      chmodSync(hook, 0o755);

      await release(root);

      expect(snapshot(root, gateLog)).toEqual({ workHeadings: 1, headHeadings: 1, version: "1.0.1", tagged: true, gateRuns: 1 });
    } finally {
      cleanup(fixture);
    }
  });

  describe("over a real push gate, run by the default gate command", () => {
    const TOOLING = join(import.meta.dir, "..");
    const WHOLE = ["suite", "changelog", "source"];

    function gatedRepo() {
      const fixture = releaseRepo();
      const { root, scratch } = fixture;
      const [runs, red] = [join(scratch, "steps"), join(scratch, "red")];
      const verify = `bun ${join(TOOLING, "root/bin.ts")} verify --root . --tier push`;
      writeFileSync(
        join(root, "package.json"),
        `${JSON.stringify({ ...JSON.parse(MANIFEST_1_0_0), scripts: { "verify:push": verify } }, null, 2)}\n`,
      );
      rmSync(join(root, DEFAULT_RELEASE_CONFIG));
      writeFileSync(
        join(root, DEFAULT_STEPS_CONFIG),
        [
          'import { appendFileSync, existsSync } from "node:fs";',
          `import { worktreePushedBase } from ${JSON.stringify(join(TOOLING, "cli/worktree.ts"))};`,
          "const row = (label, options) => ({",
          "  label,",
          "  run: () => {",
          `    appendFileSync(${JSON.stringify(runs)}, label + "\\n");`,
          `    return { ok: !(label === "changelog" && existsSync(${JSON.stringify(red)})), findings: [], summary: "" };`,
          "  },",
          "  ...options,",
          "});",
          "export const stepsConfig = {",
          "  tiers: {",
          "    push: [",
          '      row("suite", { releaseCarries: "restamped", stamp: (cwd) => worktreePushedBase(cwd) ?? "none" }),',
          '      row("changelog", { watches: ["CHANGELOG.md"] }),',
          '      row("source", { watches: ["src/**"] }),',
          "    ],",
          "  },",
          "};",
          "",
        ].join("\n"),
      );
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", "chore: gate"]);
      const takeRuns = (): string[] => {
        const ran = existsSync(runs) ? readFileSync(runs, "utf-8").split("\n").filter(Boolean) : [];
        rmSync(runs, { force: true });
        return ran;
      };
      return { ...fixture, red, takeRuns };
    }

    const commitAt = (root: string, ref: string): string => git(root, ["rev-parse", `${ref}^{commit}`]).trim();

    function pushGate(root: string): void {
      const ran = spawnSync("bun", ["run", "verify:push"], { cwd: root, encoding: "utf-8", env: worktreeGitEnv() });
      if (ran.status !== 0) throw new Error(`verify:push failed: ${ran.stdout}${ran.stderr}`);
    }

    it.each([
      ["", false],
      [", though `origin/main` moved the base the carried step is stamped with", true],
    ] as const)("tags the same commit with no step run when only the tag of a re-cut release was lost%s", async (_when, moved) => {
      const fixture = gatedRepo();
      const { root, takeRuns } = fixture;
      try {
        await release(root);
        const first = takeRuns();
        const changelog = join(root, "CHANGELOG.md");
        writeFileSync(changelog, readFileSync(changelog, "utf-8").replace("_Nothing yet._", "- a late entry"));
        git(root, ["commit", "-q", "-am", "docs: a late entry"]);
        git(root, ["tag", "-d", "v1.0.1"]);
        await release(root);
        const second = takeRuns();
        const recut = commitAt(root, "v1.0.1");
        const recutPaths = git(root, ["diff", "--name-only", `${recut}^`, recut])
          .trim()
          .split("\n");
        if (moved) git(root, ["update-ref", "refs/remotes/origin/main", `${recut}^`]);
        git(root, ["tag", "-d", "v1.0.1"]);

        const logs = await release(root);

        expect({ first, second, recutPaths }).toEqual({ first: WHOLE, second: WHOLE, recutPaths: ["CHANGELOG.md", SECTIONS_FILE] });
        expect({
          gateAsked: logs.some((line) => line.startsWith("\nRunning `bun run verify:push")),
          third: takeRuns(),
          tagged: commitAt(root, "v1.0.1"),
          head: commitAt(root, "HEAD"),
          cleared: existsSync(join(root, ".git/forge-verified", recut)),
        }).toEqual({ gateAsked: true, third: [], tagged: recut, head: recut, cleared: true });
      } finally {
        cleanup(fixture);
      }
    });

    it("runs only the step that reads the changelog over a commit the push gate passed, and clears the release commit", async () => {
      const fixture = gatedRepo();
      const { root, takeRuns } = fixture;
      try {
        pushGate(root);
        const passed = takeRuns();

        await release(root);

        expect({
          passed,
          released: takeRuns(),
          subject: git(root, ["log", "-1", "--format=%s", "v1.0.1"]).trim(),
          cleared: existsSync(join(root, ".git/forge-verified", commitAt(root, "v1.0.1"))),
        }).toEqual({ passed: WHOLE, released: ["changelog"], subject: "chore: release 1.0.1", cleared: true });
      } finally {
        cleanup(fixture);
      }
    });

    it("tags nothing when a carried release is red, and carries it again once fixed", async () => {
      const fixture = gatedRepo();
      const { root, red, takeRuns } = fixture;
      try {
        pushGate(root);
        takeRuns();
        writeFileSync(red, "");
        const thrown = await release(root).catch((error: unknown) => error);
        const failed = {
          kind: thrown instanceof ReleaseError ? thrown.kind : String(thrown),
          ran: takeRuns(),
          tag: git(root, ["tag", "--list", "v1.0.1"]).trim(),
          status: git(root, ["status", "--porcelain"]),
        };
        rmSync(red);

        await release(root);

        expect(failed).toEqual({ kind: "gate-failed", ran: ["changelog"], tag: "", status: "" });
        expect({ ran: takeRuns(), tagged: commitAt(root, "v1.0.1") }).toEqual({ ran: ["changelog"], tagged: commitAt(root, "HEAD") });
      } finally {
        cleanup(fixture);
      }
    });
  });

  it("clears no commit when the released app sits below the top of the repository, whose rest its gate did not judge", async () => {
    const fixture = releaseRepo();
    const { root, scratch } = fixture;
    try {
      const app = join(root, "app");
      mkdirSync(app);
      for (const entry of ["package.json", "CHANGELOG.md", "config", "src"]) git(root, ["mv", entry, `app/${entry}`]);
      const verify = `bun ${join(import.meta.dir, "../root/bin.ts")} verify --root . --tier push`;
      writeFileSync(
        join(app, "package.json"),
        `${JSON.stringify({ ...JSON.parse(MANIFEST_1_0_0), scripts: { "verify:push": verify } }, null, 2)}\n`,
      );
      writeFileSync(join(app, DEFAULT_RELEASE_CONFIG), "export const releaseConfig = {};\n");
      writeFileSync(
        join(app, DEFAULT_STEPS_CONFIG),
        'export const stepsConfig = { tiers: { push: [{ label: "a", run: () => ({ ok: true, findings: [], summary: "" }) }] } };\n',
      );
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", "chore: move"]);

      const logs = await release(app);

      expect(git(root, ["tag", "--list", "v1.0.1"]).trim()).toBe("v1.0.1");
      expect(existsSync(join(root, ".git/forge-verify-receipt.json"))).toBe(true);
      expect(logs.filter((line) => line.includes("did not clear"))).toHaveLength(1);
      expect(existsSync(join(root, ".git/forge-verified"))).toBe(false);
    } finally {
      cleanup({ root, scratch });
    }
  });

  it("runs a `gateCommand` of the app's own exactly as written, adding no flag", async () => {
    const fixture = releaseRepo();
    const { root, scratch } = fixture;
    try {
      const args = join(scratch, "args");
      const gateCommand = ["sh", "-c", `printf '[%s]' "$@" > '${args}'`, "gate", "verify", "--tier", "push"];
      writeFileSync(join(root, DEFAULT_RELEASE_CONFIG), `export const releaseConfig = { gateCommand: ${JSON.stringify(gateCommand)} };\n`);
      git(root, ["commit", "-q", "-am", "chore: gate"]);

      await release(root);

      expect(readFileSync(args, "utf-8")).toBe("[verify][--tier][push]");
    } finally {
      cleanup(fixture);
    }
  });

  describe("forge release across linked worktrees", () => {
    const ALLOW_BRANCH = { "allow-branch": true };

    function linkedRepo(): { root: string; gateLog: string; scratch: string; task: string } {
      const fixture = releaseRepo();
      const { root, scratch } = fixture;
      git(root, ["checkout", "-q", "--detach"]);
      writeFileSync(join(root, "src/a.ts"), "export const a = 'dirty';\n");
      writeFileSync(join(root, "scratch.txt"), "notes\n");
      const task = join(scratch, "task");
      git(root, ["worktree", "add", "-q", "--detach", task, "HEAD"]);
      return { ...fixture, task };
    }

    it("previews with --dry in a detached worktree while a sibling worktree is dirty", async () => {
      const fixture = linkedRepo();
      const { root, task, gateLog } = fixture;
      try {
        const head = git(task, ["rev-parse", "HEAD"]).trim();

        const logs = await release(task, { dry: true, ...ALLOW_BRANCH });

        expect({
          dryRun: logs.includes("\nDry run — no changes made."),
          head: git(task, ["rev-parse", "HEAD"]).trim(),
          taskStatus: git(task, ["status", "--porcelain"]).trim(),
          rootStatus: git(root, ["status", "--porcelain"]).split("\n").filter(Boolean).sort(),
          gateRuns: snapshot(task, gateLog).gateRuns,
        }).toEqual({ dryRun: true, head, taskStatus: "", rootStatus: [" M src/a.ts", "?? scratch.txt"], gateRuns: 0 });
      } finally {
        cleanup(fixture);
      }
    });

    it("commits and tags on a branch of a linked worktree, recording the gate in the shared git directory", async () => {
      const fixture = linkedRepo();
      const { root, task, gateLog } = fixture;
      try {
        git(task, ["switch", "-q", "-c", "task/rel-1"]);
        const tail = (await release(task, ALLOW_BRANCH)).slice(-2);

        expect({
          tail,
          subject: git(task, ["log", "-1", "--format=%s", "task/rel-1"]).trim(),
          tagged: git(root, ["rev-parse", "v1.0.1^{commit}"]).trim() === git(task, ["rev-parse", "HEAD"]).trim(),
          shared: existsSync(join(root, ".git", "forge-release", "v1.0.1.json")),
          ownGitDir: existsSync(join(root, ".git", "worktrees", "task", "forge-release")),
          inTask: existsSync(join(task, ".forge")),
          gateRuns: snapshot(task, gateLog).gateRuns,
        }).toEqual({
          tail: ["\nTagged v1.0.1. Push from the host:", "  git push && git push origin refs/tags/v1.0.1"],
          subject: "chore: release 1.0.1",
          tagged: true,
          shared: true,
          ownGitDir: false,
          inTask: false,
          gateRuns: 1,
        });
      } finally {
        cleanup(fixture);
      }
    });
  });
});

const laterDay = new Date(2026, 2, 9);

type Workflow = "commit-all" | "commit-code-only" | "unreleased-entry" | "v-body-entry" | "edit-after-host-commit";

function afterWorkflow(workflow: Workflow) {
  const fake = writtenRepo();
  const changelog = (): string => fake.repo.work["CHANGELOG.md"] ?? "";
  if (workflow === "commit-all") {
    fake.repo.work["src/a.ts"] = "export const a = 2;\n";
    fake.land("fix: more work", [...RELEASE_FILES, "src/a.ts"]);
  }
  if (workflow === "commit-code-only") {
    fake.repo.work["src/a.ts"] = "export const a = 2;\n";
    fake.land("fix: more work", ["src/a.ts"]);
  }
  if (workflow === "unreleased-entry")
    fake.repo.work["CHANGELOG.md"] = changelog().replace("## [Unreleased]\n\n_Nothing yet._", "## [Unreleased]\n\n- a later thing");
  if (workflow === "v-body-entry") fake.repo.work["CHANGELOG.md"] = changelog().replace("- a thing", "- a thing\n- another thing");
  if (workflow === "edit-after-host-commit") {
    fake.land("chore: release 1.1.0", RELEASE_FILES);
    fake.repo.work["CHANGELOG.md"] = changelog().replace("- a thing", "- a thing\n- an edit");
  }
  fake.repo.today = laterDay;
  return fake;
}

function releaseSection(changelog: string): { headings: string[]; entries: string[] } {
  const lines = changelog.split("\n");
  const headings = lines.filter((line) => line.startsWith("## [1.1.0]"));
  const from = lines.findIndex((line) => line.startsWith("## [1.1.0]"));
  const to = lines.findIndex((line, i) => i > from && line.startsWith("## ["));
  return { headings, entries: lines.slice(from + 1, to).filter((line) => line.startsWith("- ")) };
}

function writesBy(deps: MockDeps): number {
  return deps.updatePackageVersion.mock.calls.length + deps.writeChangelog.mock.calls.length + deps.writeChangelogSections.mock.calls.length;
}

describe("createReleaseCommand() — re-cutting an open release after the user moved on", () => {
  const cases: { workflow: Workflow; commits: string[]; date: string; entries: string[] }[] = [
    { workflow: "commit-all", commits: [], date: "2026-02-03", entries: ["- a thing"] },
    { workflow: "commit-code-only", commits: RELEASE_FILES, date: "2026-02-03", entries: ["- a thing"] },
    { workflow: "unreleased-entry", commits: RELEASE_FILES, date: "2026-03-09", entries: ["- a thing", "- a later thing"] },
    { workflow: "v-body-entry", commits: RELEASE_FILES, date: "2026-03-09", entries: ["- a thing", "- another thing"] },
    { workflow: "edit-after-host-commit", commits: ["CHANGELOG.md", SECTIONS_FILE], date: "2026-03-09", entries: ["- a thing", "- an edit"] },
  ];

  for (const { workflow, commits, date, entries } of cases) {
    it(`${workflow}: commits only what differs from HEAD, tags once, and the rerun writes nothing`, () => {
      const fake = afterWorkflow(workflow);

      fake.run();
      const commitCalls = fake.deps.commit.mock.calls.map((call) => call[2]);
      fake.clear();
      const rerun = fake.run();

      expect({
        commitCalls,
        tags: fake.repo.tags,
        rerun,
        writes: writesBy(fake.deps),
        section: releaseSection(fake.repo.head["CHANGELOG.md"] ?? ""),
      }).toEqual({
        commitCalls: commits.length === 0 ? [] : [commits],
        tags: ["v1.0.0", "v1.1.0"],
        rerun: [
          "Already at 1.1.0 — nothing to release.",
          "v1.1.0 is not on the remote yet. The user pushes it from the host:\n  git push origin refs/tags/v1.1.0",
        ],
        writes: 0,
        section: { headings: [`## [1.1.0] — ${date}`], entries },
      });
    });
  }

  it("writes the changelog and its manifest, never package.json, for an entry added after the write", () => {
    const fake = afterWorkflow("unreleased-entry");

    fake.run();

    expect({
      pkg: fake.deps.updatePackageVersion.mock.calls.length,
      changelog: fake.deps.writeChangelog.mock.calls.length,
      sections: fake.repo.work[SECTIONS_FILE],
    }).toEqual({ pkg: 0, changelog: 1, sections: changelogSectionsSource(fake.repo.work["CHANGELOG.md"] ?? "") });
  });

  it("names on the changelog row the files this run rewrites", () => {
    expect(afterWorkflow("unreleased-entry").run([], { ...RESUME_FLAGS, dry: true })[3]).toBe(
      "  changelog: [1.1.0] — 2026-03-09  (rewrites CHANGELOG.md, config/changelog-sections.json)",
    );
  });

  it("names a run that rewrites only the sections manifest, rather than calling the release already written", () => {
    const fake = writtenRepo();
    fake.repo.work[SECTIONS_FILE] = "{}\n";

    expect(fake.run([], { ...RESUME_FLAGS, dry: true })[3]).toBe("  changelog: [1.1.0] — 2026-02-03  (rewrites config/changelog-sections.json)");
  });
});

describe("createReleaseCommand() — the re-dating rule", () => {
  it("keeps [V]'s date on a pure resume, however late the rerun", () => {
    const fake = writtenRepo();
    fake.repo.today = new Date(2027, 5, 1);

    fake.run();

    expect({ writes: writesBy(fake.deps), section: releaseSection(fake.repo.work["CHANGELOG.md"] ?? "").headings }).toEqual({
      writes: 0,
      section: ["## [1.1.0] — 2026-02-03"],
    });
  });

  it("takes now() for [V] once its content changed", () => {
    const fake = afterWorkflow("unreleased-entry");

    fake.run();

    expect(releaseSection(fake.repo.work["CHANGELOG.md"] ?? "").headings).toEqual(["## [1.1.0] — 2026-03-09"]);
  });

  it("keeps a re-dated [V] on the rerun after the content change, rather than re-dating again", () => {
    const fake = afterWorkflow("unreleased-entry");
    fake.run();
    fake.repo.today = new Date(2026, 3, 20);
    fake.clear();

    fake.run();

    expect({ writes: writesBy(fake.deps), headings: releaseSection(fake.repo.work["CHANGELOG.md"] ?? "").headings }).toEqual({
      writes: 0,
      headings: ["## [1.1.0] — 2026-03-09"],
    });
  });

  it("takes now() for an entry written into [V]'s own body, which the sections manifest no longer records", () => {
    const fake = afterWorkflow("v-body-entry");

    fake.run();

    expect(releaseSection(fake.repo.work["CHANGELOG.md"] ?? "")).toEqual({
      headings: ["## [1.1.0] — 2026-03-09"],
      entries: ["- a thing", "- another thing"],
    });
  });

  it("re-dates a release committed on HEAD only when an entry reached its working [Unreleased]", () => {
    const kept = committedRepo();
    kept.repo.today = laterDay;
    const keptRow = kept.run([], { ...RESUME_FLAGS, dry: true })[3];

    const edited = committedRepo();
    edited.repo.today = laterDay;
    edited.repo.work["CHANGELOG.md"] = (edited.repo.work["CHANGELOG.md"] ?? "").replace(
      "## [Unreleased]\n\n_Nothing yet._",
      "## [Unreleased]\n\n- a later thing",
    );
    const editedRow = edited.run([], { ...RESUME_FLAGS, dry: true })[3];

    expect([keptRow, editedRow]).toEqual([
      "  changelog: [1.1.0] — 2026-02-03  (already committed)",
      "  changelog: [1.1.0] — 2026-03-09  (rewrites CHANGELOG.md, config/changelog-sections.json)",
    ]);
  });
});

describe("createReleaseCommand() — what an open release refuses", () => {
  function refusal(fake: ReturnType<typeof createFakeRepo>, args: string[] = [], flags = RESUME_FLAGS) {
    const err = errorFrom(() => fake.run(args, flags));
    return {
      kind: err.kind,
      message: err.message,
      writes: writesBy(fake.deps),
      commits: fake.deps.commit.mock.calls.length,
      gate: fake.deps.runGate.mock.calls.length,
    };
  }

  const PKG_BEYOND = {
    kind: "release-partial",
    message:
      "package.json changes more than its version against HEAD, and a release commits only the version.\n" +
      "Commit that change first, or restore it with `git show HEAD:./package.json > package.json`, then release again.",
    writes: 0,
    commits: 0,
    gate: 0,
  };

  it("refuses a written package.json that changes more than its version", () => {
    const fake = writtenRepo();
    fake.repo.work["package.json"] = MANIFEST_1_1_0.replace('"version"', '"private": true,\n  "version"');

    expect(refusal(fake)).toEqual(PKG_BEYOND);
  });

  it("refuses an unbumped package.json that changes more than its version", () => {
    const fake = createFakeRepo();
    fake.repo.work["package.json"] = MANIFEST_1_0_0.replace('"version"', '"private": true,\n  "version"');

    expect(refusal(fake)).toEqual(PKG_BEYOND);
  });

  it("refuses a re-dated shipped section, naming it", () => {
    const fake = writtenRepo();
    fake.repo.work["CHANGELOG.md"] = (fake.repo.work["CHANGELOG.md"] ?? "").replace("## [1.0.0] — 2026-01-01", "## [1.0.0] — 2026-01-02");

    expect(refusal(fake)).toEqual({
      kind: "release-partial",
      message:
        "CHANGELOG.md changes [1.0.0] against HEAD, and those sections shipped with their tags, so the release will not carry the edit.\n" +
        "Restore them from HEAD (`git show HEAD:./CHANGELOG.md` prints it), then release again.",
      writes: 0,
      commits: 0,
      gate: 0,
    });
  });

  it("refuses an edit to shipped history even after the host commit", () => {
    const fake = committedRepo();
    fake.repo.work["CHANGELOG.md"] = (fake.repo.work["CHANGELOG.md"] ?? "").replace("body", "body, rewritten");

    expect(outcomeOf(() => fake.run())).toBe("release-partial");
  });

  const finish = "\nFinish 1.1.0 first: run the release again with 1.1.0.";

  const untagged: { detection: string; setup: () => ReturnType<typeof createFakeRepo>; message: string }[] = [
    {
      detection: "HEAD is forge's release commit for W",
      setup: () => committedRepo(),
      message: `HEAD is the release commit for 1.1.0, which was never tagged, so 1.2.0 cannot be released on top of it.${finish}`,
    },
    {
      detection: "HEAD's package.json and newest section are W under another subject",
      setup: () => {
        const fake = writtenRepo();
        fake.land("chore: bump", RELEASE_FILES);
        return fake;
      },
      message: `HEAD holds 1.1.0 from a release that was committed and never tagged, so 1.2.0 cannot be released on top of it.${finish}`,
    },
    {
      detection: "the working package.json holds W",
      setup: () => writtenRepo(),
      message: `package.json holds 1.1.0 from a release that was written and never committed, so 1.2.0 cannot be released over it.${finish}`,
    },
    {
      detection: "the working changelog's newest section is W",
      setup: () => {
        const fake = writtenRepo();
        fake.repo.work["package.json"] = MANIFEST_1_0_0;
        return fake;
      },
      message: `CHANGELOG.md holds a [1.1.0] section from a release that was never tagged, so 1.2.0 cannot be released over it.${finish}`,
    },
  ];

  for (const { detection, setup, message } of untagged) {
    it(`refuses 1.2.0 over an untagged 1.1.0 when ${detection}`, () => {
      expect(refusal(setup(), ["1.2.0"])).toEqual({ kind: "version-mismatch", message, writes: 0, commits: 0, gate: 0 });
    });
  }

  it("refuses a release left empty once reopened, unless --allow-empty-changelog", () => {
    const fake = writtenRepo(
      { head: { "package.json": MANIFEST_1_0_0, "CHANGELOG.md": EMPTY, [SECTIONS_FILE]: "{}\n" } },
      { ...RESUME_FLAGS, "allow-empty-changelog": true },
    );

    const refused = refusal(fake);
    const allowed = outcomeOf(() => fake.run([], { ...RESUME_FLAGS, "allow-empty-changelog": true }));

    expect({ refused, allowed }).toEqual({
      refused: {
        kind: "changelog-empty",
        message:
          "CHANGELOG.md has an empty [Unreleased] section, but commits exist since v1.0.0. " +
          "Write the entry, or use --allow-empty-changelog for a genuinely entry-free release.",
        writes: 0,
        commits: 0,
        gate: 0,
      },
      allowed: "ok",
    });
  });

  it("refuses a stray path on a re-cut, naming it", () => {
    const fake = afterWorkflow("v-body-entry");
    fake.repo.untracked = ["src/new.ts"];

    expect(refusal(fake)).toEqual({
      kind: "working-tree-dirty",
      message:
        "Working tree changes src/new.ts, which the 1.1.0 release does not carry. Commit them or have the user set them aside, or run the release with --allow-dirty.",
      writes: 0,
      commits: 0,
      gate: 0,
    });
  });

  it("does not count a path the config stages as stray", () => {
    const fake = writtenRepo({ head: { "package.json": MANIFEST_1_0_0, "CHANGELOG.md": WRITTEN, "bun.lock": "lock\n", [SECTIONS_FILE]: "{}\n" } });
    fake.repo.work["bun.lock"] = "lock, updated\n";

    fake.run([], RESUME_FLAGS, { stageFiles: ["package.json", "CHANGELOG.md", "bun.lock"] });

    expect(fake.deps.commit.mock.calls.map((call) => call[2])).toEqual([["package.json", "CHANGELOG.md", "bun.lock", SECTIONS_FILE]]);
  });
});

describe("createReleaseCommand() — the gate's place around the write", () => {
  function orderOf(fake: ReturnType<typeof createFakeRepo>): string[] {
    const order: string[] = [];
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      order.push("gate");
      return "passed";
    });
    fake.deps.writeChangelog.mockImplementation((_cwd: string, file: string, source: string): void => {
      order.push("write");
      fake.repo.work[file] = source;
    });
    return order;
  }

  it("writes a fresh release before gating it", () => {
    const fake = createFakeRepo();
    const order = orderOf(fake);

    fake.run();

    expect(order).toEqual(["write", "gate"]);
  });

  it("commits the exact tree the gate saw on a fresh release", () => {
    const fake = createFakeRepo();
    const seen: string[] = [];
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      seen.push(treeOf(fake.repo.work));
      return "passed";
    });

    fake.run();

    expect(seen).toEqual([treeOf(fake.repo.head)]);
  });

  it("writes a re-cut before gating it, so the gate runs over the bytes the release commits", () => {
    const fake = afterWorkflow("v-body-entry");
    const seen: (string | undefined)[] = [];
    fake.deps.runGate.mockImplementation((): GateOutcome => {
      seen.push(fake.repo.work["CHANGELOG.md"]);
      return "passed";
    });

    fake.run();

    expect(seen).toEqual([fake.repo.head["CHANGELOG.md"]]);
  });

  it("puts a re-cut back as the user left it when its gate fails, entry included", () => {
    const fake = afterWorkflow("unreleased-entry");
    const work = { ...fake.repo.work };
    fake.deps.runGate.mockImplementation((): GateOutcome => "failed");

    const err = errorFrom(() => fake.run());

    expect([err.message.split("\n").at(-1), fake.repo.work]).toEqual([
      `The release put back CHANGELOG.md, ${SECTIONS_FILE} as it found them.`,
      work,
    ]);
  });

  it("re-gates a re-cut whose bytes changed on the same HEAD", () => {
    const fake = afterWorkflow("unreleased-entry");

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("re-gates a resume whose bytes are unchanged on a new HEAD", () => {
    const fake = afterWorkflow("commit-code-only");

    fake.run();

    expect(fake.deps.runGate.mock.calls).toEqual([["/project", ["bun", "run", "verify:push"]]]);
  });

  it("skips the gate on the rerun after a re-cut, now that HEAD and the bytes are the ones it passed", () => {
    const fake = afterWorkflow("unreleased-entry");
    fake.run();
    fake.clear();

    fake.run();

    expect(fake.deps.runGate.mock.calls.length).toBe(0);
  });

  it("records a re-cut's gate against HEAD, not HEAD^", () => {
    const fake = afterWorkflow("edit-after-host-commit");
    const head = treeOf(fake.repo.head);

    fake.run();

    expect(fake.repo.records.get("v1.1.0")?.baseTree).toBe(head);
  });
});
