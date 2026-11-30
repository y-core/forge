import { describe, expect, it, mock } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SpawnOutcome, SpawnSync } from "../cli/types";
import { worktreeGitEnv } from "../cli/worktree";
import { worktreeFixture } from "../cli/worktree.fixture";
import * as git from "./git";
import { ReleaseError } from "./types";

// The injected seam, not `mock.module`: a module mock is process-global and Bun never restores it,
// so it reaches whatever loads `node:child_process` after this file and decides by load order.
const mockSpawnSync = mock<SpawnSync>(() => answered(""));

function answered(stdout: string): SpawnOutcome {
  return { status: 0, stdout, stderr: "" };
}

function failed(status: number, stderr: string, stdout = ""): SpawnOutcome {
  return { status, stderr, stdout };
}

const gitExec = (args: string[], cwd: string) => git.gitExec(args, cwd, mockSpawnSync);
const isWorkingTreeClean = (cwd: string) => git.isWorkingTreeClean(cwd, mockSpawnSync);
const getLatestTag = (cwd: string, prefix: string) => git.getLatestTag(cwd, prefix, mockSpawnSync);
const getCommitsSinceTag = (cwd: string, tag: string) => git.getCommitsSinceTag(cwd, tag, mockSpawnSync);
const getLastCommitMessage = (cwd: string) => git.getLastCommitMessage(cwd, mockSpawnSync);
const createTag = (cwd: string, tag: string) => git.createTag(cwd, tag, undefined, mockSpawnSync);
const commit = (cwd: string, message: string, files: string[]) => git.commit(cwd, message, files, mockSpawnSync);
const tagExists = (cwd: string, tag: string) => git.tagExists(cwd, tag, mockSpawnSync);
const readFileAtRef = (cwd: string, ref: string, path: string) => git.readFileAtRef(cwd, ref, path, mockSpawnSync);
const tagIsAncestorOfHead = (cwd: string, tag: string) => git.tagIsAncestorOfHead(cwd, tag, mockSpawnSync);
const remoteTags = (cwd: string, remote?: string) => git.remoteTags(cwd, remote, mockSpawnSync);
const currentBranch = (cwd: string) => git.currentBranch(cwd, mockSpawnSync);
const defaultBranch = (cwd: string, remote?: string) => git.defaultBranch(cwd, remote, mockSpawnSync);

describe("gitExec()", () => {
  it("returns trimmed stdout", () => {
    mockSpawnSync.mockReturnValue(answered("  hello world  "));
    expect(gitExec(["status"], "/cwd")).toBe("hello world");
  });

  it("captures stderr rather than letting git print it to the terminal", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    gitExec(["show", "v1.0.0:package.json"], "/cwd");
    expect(mockSpawnSync.mock.calls[0]![2]).toMatchObject({ stdio: ["ignore", "pipe", "pipe"] });
  });

  it("throws ReleaseError when git exits non-zero", () => {
    mockSpawnSync.mockReturnValue(failed(128, ""));
    expect(() => gitExec(["status"], "/cwd")).toThrow("git status failed:");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("uses stderr text when git wrote to stderr", () => {
    mockSpawnSync.mockReturnValue(failed(1, "nothing to commit, working tree clean"));
    expect(() => gitExec(["commit", "-m", "test"], "/cwd")).toThrow("git commit failed: nothing to commit, working tree clean");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("falls back to stdout when stderr is empty", () => {
    mockSpawnSync.mockReturnValue(failed(1, "", "some stdout text"));
    expect(() => gitExec(["commit", "-m", "test"], "/cwd")).toThrow("git commit failed: some stdout text");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("falls back to the exit code when both stderr and stdout are empty", () => {
    mockSpawnSync.mockReturnValue(failed(128, ""));
    expect(() => gitExec(["commit", "-m", "test"], "/cwd")).toThrow("git commit failed: exit 128");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws a ReleaseError carrying the spawn error when git never started", () => {
    mockSpawnSync.mockReturnValue({ status: null, error: new Error("spawnSync git ENOENT") });
    expect(() => gitExec(["status"], "/cwd")).toThrow(new ReleaseError("git-error", "git status failed: spawnSync git ENOENT"));
    expect(() => gitExec(["status"], "/cwd")).toThrow(ReleaseError);
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("isWorkingTreeClean()", () => {
  it("returns true for empty porcelain output", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(isWorkingTreeClean("/cwd")).toBe(true);
  });

  it("returns false when there are uncommitted changes", () => {
    mockSpawnSync.mockReturnValue(answered(" M src/file.ts\n"));
    expect(isWorkingTreeClean("/cwd")).toBe(false);
  });
});

describe("getLatestTag()", () => {
  it("returns null when there are no tags", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(getLatestTag("/cwd", "v")).toBeNull();
  });

  it("returns the first (highest) tag from sorted output", () => {
    mockSpawnSync.mockReturnValue(answered("v0.3.0\nv0.2.0\nv0.1.0"));
    expect(getLatestTag("/cwd", "v")).toBe("v0.3.0");
  });

  it("skips a prerelease git sorted above the release it precedes", () => {
    mockSpawnSync.mockReturnValue(answered("v1.0.0-rc.1\nv1.0.0\nv0.9.0"));
    expect(getLatestTag("/cwd", "v")).toBe("v1.0.0");
  });

  it("returns null when no listed tag is a release version", () => {
    mockSpawnSync.mockReturnValue(answered("v1.0.0-rc.1\nvnightly"));
    expect(getLatestTag("/cwd", "v")).toBeNull();
  });
});

describe("getCommitsSinceTag()", () => {
  it("returns an empty array when there are no commits since the tag", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(getCommitsSinceTag("/cwd", "v0.1.0")).toEqual([]);
  });

  it("splits commit lines into an array", () => {
    mockSpawnSync.mockReturnValue(answered("abc1234 feat: add thing\ndef5678 fix: bug"));
    expect(getCommitsSinceTag("/cwd", "v0.1.0")).toEqual(["abc1234 feat: add thing", "def5678 fix: bug"]);
  });
});

describe("tagIsAncestorOfHead()", () => {
  it("returns true when merge-base exits zero", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(tagIsAncestorOfHead("/cwd", "v1.0.0")).toBe(true);
    expect(mockSpawnSync.mock.calls.at(-1)![1]).toEqual(["merge-base", "--is-ancestor", "v1.0.0", "HEAD"]);
  });

  it("returns false on exit 1, which is merge-base answering 'no'", () => {
    mockSpawnSync.mockReturnValue(failed(1, ""));
    expect(tagIsAncestorOfHead("/cwd", "v1.0.0")).toBe(false);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws on any other exit, so git failing to answer does not read as a rewrite", () => {
    mockSpawnSync.mockReturnValue(failed(128, "not a valid object name"));
    expect(() => tagIsAncestorOfHead("/cwd", "v9.9.9")).toThrow("git merge-base failed: not a valid object name");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  for (const [cause, outcome] of [
    ["a spawn error", { status: null, error: new Error("spawnSync git EAGAIN") }],
    ["a kill by signal", { status: null }],
  ] as const) {
    it(`throws git-error rather than answering false when git never exited, after ${cause}`, () => {
      mockSpawnSync.mockReturnValue(outcome);
      let thrown: unknown;
      try {
        tagIsAncestorOfHead("/cwd", "v1.0.0");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ReleaseError);
      expect((thrown as ReleaseError).kind).toBe("git-error");
      mockSpawnSync.mockReturnValue(answered(""));
    });
  }
});

describe("remoteTags()", () => {
  it("strips the refs/tags prefix from each line", () => {
    mockSpawnSync.mockReturnValue(answered("abc123\trefs/tags/v0.1.0\ndef456\trefs/tags/v0.2.0"));
    expect(remoteTags("/cwd")).toEqual(["v0.1.0", "v0.2.0"]);
  });

  it("collapses the ^{} dereference line an annotated tag adds", () => {
    mockSpawnSync.mockReturnValue(answered("abc123\trefs/tags/v0.1.0\ndef456\trefs/tags/v0.1.0^{}"));
    expect(remoteTags("/cwd")).toEqual(["v0.1.0", "v0.1.0"]);
  });

  it("asks the named remote, defaulting to origin", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    void remoteTags("/cwd");
    expect(mockSpawnSync.mock.calls.at(-1)![1]).toEqual(["ls-remote", "--tags", "origin"]);
    void remoteTags("/cwd", "upstream");
    expect(mockSpawnSync.mock.calls.at(-1)![1]).toEqual(["ls-remote", "--tags", "upstream"]);
  });

  it("returns an empty array for a remote carrying no tags", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(remoteTags("/cwd")).toEqual([]);
  });

  it("returns null when the remote cannot be reached", () => {
    mockSpawnSync.mockReturnValue(failed(128, "Could not resolve host: github.com"));
    expect(remoteTags("/cwd")).toBeNull();
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("getLastCommitMessage()", () => {
  it("returns the trimmed subject of the last commit", () => {
    mockSpawnSync.mockReturnValue(answered("minor: add new feature"));
    expect(getLastCommitMessage("/cwd")).toBe("minor: add new feature");
  });
});

describe("readFileAtRef()", () => {
  it("returns the file contents at the ref", () => {
    mockSpawnSync.mockReturnValue(answered("export { thing } from './thing';"));
    expect(readFileAtRef("/cwd", "v1.0.0", "src/http/mod.ts")).toBe("export { thing } from './thing';");
  });

  it("asks git for `<ref>:<path>`", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    readFileAtRef("/cwd", "v1.0.0", "src/http/mod.ts");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["show", "v1.0.0:src/http/mod.ts"]);
  });

  it("returns null when the path did not exist at a resolvable ref", () => {
    mockSpawnSync.mockImplementation((_cmd, args) => {
      if (args[0] === "show") return failed(128, "fatal: path 'src/new/mod.ts' does not exist in 'v1.0.0'");
      return answered("0f1e2d3");
    });
    expect(readFileAtRef("/cwd", "v1.0.0", "src/new/mod.ts")).toBeNull();
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("verifies the ref itself before reading an absent path as data", () => {
    mockSpawnSync.mockImplementation((_cmd, args) => {
      if (args[0] === "show") return failed(128, "fatal: path does not exist");
      return answered("0f1e2d3");
    });
    mockSpawnSync.mockClear();
    readFileAtRef("/cwd", "v1.0.0", "src/new/mod.ts");
    expect(mockSpawnSync.mock.calls[1]![1]).toEqual(["rev-parse", "--verify", "v1.0.0^{object}"]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws instead of returning null when git cannot resolve the ref", () => {
    mockSpawnSync.mockReturnValue(failed(128, "fatal: invalid object name 'v99.99.99'"));
    expect(() => readFileAtRef("/cwd", "v99.99.99", "package.json")).toThrow(
      "git could not resolve v99.99.99: git show failed: fatal: invalid object name 'v99.99.99'",
    );
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("createTag()", () => {
  it("spawns git with the correct arg array", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    createTag("/cwd", "v1.2.3");
    expect(mockSpawnSync.mock.calls).toHaveLength(1);
    expect(mockSpawnSync.mock.calls[0]![0]).toBe("git");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["tag", "v1.2.3"]);
  });

  it("passes shell metacharacters in tag names as-is without interpretation", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    createTag("/cwd", "v1.0.0; rm -rf /");
    expect(mockSpawnSync.mock.calls[0]![1]).toEqual(["tag", "v1.0.0; rm -rf /"]);
  });

  it("tags the named commit rather than HEAD when one is given", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    git.createTag("/cwd", "v1.2.3", "a".repeat(40), mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["tag", "v1.2.3", "a".repeat(40)]]);
  });
});

describe("moveTag()", () => {
  it("moves refs/tags/<tag> with update-ref against the sha it expects, under a reflog message naming the tag", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    git.moveTag("/cwd", "v1.0.0", B, A, mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["update-ref", "-m", "release: re-point v1.0.0", "refs/tags/v1.0.0", B, A]]);
  });

  it("throws a git-error naming git's complaint when the ref no longer holds the expected sha", () => {
    mockSpawnSync.mockReturnValue(failed(128, "fatal: update_ref failed for ref 'refs/tags/v1.0.0': cannot lock ref"));
    const err = caught(() => git.moveTag("/cwd", "v1.0.0", "b".repeat(40), "a".repeat(40), mockSpawnSync));
    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "git-error",
      message: "git update-ref failed: fatal: update_ref failed for ref 'refs/tags/v1.0.0': cannot lock ref",
    });
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("fetchRemote()", () => {
  it("fetches origin quietly by default", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    git.fetchRemote("/cwd", undefined, mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["fetch", "--quiet", "origin"]]);
  });

  it("throws a git-error naming git's complaint when the fetch fails", () => {
    mockSpawnSync.mockReturnValue(failed(128, "fatal: unable to access 'https://x/repo/': Could not resolve host: x"));
    const err = caught(() => git.fetchRemote("/cwd", "origin", mockSpawnSync));
    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "git-error",
      message: "git fetch failed: fatal: unable to access 'https://x/repo/': Could not resolve host: x",
    });
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("commitSummary()", () => {
  const SHA = "a".repeat(40);
  const TREE = "b".repeat(40);

  it("reads the commit, tree and subject of the commit the ref resolves to", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValueOnce(answered(`${SHA}\n`));
    mockSpawnSync.mockReturnValueOnce(answered(`${SHA}\0${TREE}\0chore: release 1.1.0\n`));

    const summary = git.commitSummary("/cwd", "refs/remotes/origin/main", mockSpawnSync);

    expect({ summary, argv: mockSpawnSync.mock.calls.map((call) => call[1]) }).toEqual({
      summary: { commit: SHA, tree: TREE, subject: "chore: release 1.1.0" },
      argv: [
        ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"],
        ["log", "-1", "--format=%H%x00%T%x00%s", SHA],
      ],
    });
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("answers null on exit 1, which is rev-parse saying the ref does not resolve", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue(failed(1, ""));
    expect({ summary: git.commitSummary("/cwd", "refs/remotes/origin/main", mockSpawnSync), spawns: mockSpawnSync.mock.calls.length }).toEqual({
      summary: null,
      spawns: 1,
    });
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws a git-error on any other exit, so git failing to answer does not read as a missing branch", () => {
    mockSpawnSync.mockReturnValue(failed(128, "fatal: not a git repository"));
    const err = caught(() => git.commitSummary("/cwd", "refs/remotes/origin/main", mockSpawnSync));
    expect({ kind: err.kind, message: err.message }).toEqual({ kind: "git-error", message: "git rev-parse failed: fatal: not a git repository" });
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws a git-error rather than answering null when git was killed before it exited", () => {
    mockSpawnSync.mockReturnValue({ status: null });
    expect(caught(() => git.commitSummary("/cwd", "HEAD", mockSpawnSync)).kind).toBe("git-error");
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("commitWithSubject()", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);

  it("searches since..ref when a since is given", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue(answered(""));
    git.commitWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", "v1.0.0", mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["log", "--format=%H%x00%s", "v1.0.0..refs/remotes/origin/main"]]);
  });

  it("searches all of ref when since is null", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue(answered(""));
    git.commitWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", null, mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["log", "--format=%H%x00%s", "refs/remotes/origin/main"]]);
  });

  const cases: { name: string; log: string; expected: string | null }[] = [
    {
      name: "answers the newest commit whose subject matches when two do",
      log: `${A}\0fix: later\n${B}\0chore: release 1.1.0\n${C}\0chore: release 1.1.0`,
      expected: B,
    },
    {
      name: "does not take a subject that only starts with the one asked for",
      log: `${A}\0chore: release 1.1.0-x\n${B}\0chore: release 1.1.0 again`,
      expected: null,
    },
    { name: "answers null when no commit carries the subject", log: `${A}\0fix: later\n${B}\0feat: a thing`, expected: null },
    { name: "answers null for an empty range", log: "", expected: null },
  ];

  for (const { name, log, expected } of cases) {
    it(name, () => {
      mockSpawnSync.mockReturnValue(answered(log));
      expect(git.commitWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", null, mockSpawnSync)).toBe(expected);
      mockSpawnSync.mockReturnValue(answered(""));
    });
  }
});

describe("commitsWithSubject()", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);

  it("searches since..ref when a since is given", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue(answered(""));
    git.commitsWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", "v1.0.0", mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["log", "--format=%H%x00%s", "v1.0.0..refs/remotes/origin/main"]]);
  });

  it("searches all of ref when since is null", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValue(answered(""));
    git.commitsWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", null, mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["log", "--format=%H%x00%s", "refs/remotes/origin/main"]]);
  });

  const cases: { name: string; log: string; expected: string[] }[] = [
    {
      name: "answers every commit whose subject matches, newest first",
      log: `${A}\0fix: later\n${B}\0chore: release 1.1.0\n${C}\0chore: release 1.1.0`,
      expected: [B, C],
    },
    {
      name: "does not take a subject that only starts with the one asked for",
      log: `${A}\0chore: release 1.1.0-x\n${B}\0chore: release 1.1.0 again`,
      expected: [],
    },
    { name: "answers no commit when none carries the subject", log: `${A}\0fix: later\n${B}\0feat: a thing`, expected: [] },
    { name: "answers no commit for an empty range", log: "", expected: [] },
  ];

  for (const { name, log, expected } of cases) {
    it(name, () => {
      mockSpawnSync.mockReturnValue(answered(log));
      expect(git.commitsWithSubject("/cwd", "refs/remotes/origin/main", "chore: release 1.1.0", null, mockSpawnSync)).toEqual(expected);
      mockSpawnSync.mockReturnValue(answered(""));
    });
  }
});

describe("the commit and tag helpers against a real repository", () => {
  const REAL_GIT_TIMEOUT = 30_000;

  function releasedFixture(): string {
    const root = worktreeFixture({ "package.json": '{ "version": "1.0.0" }\n' });
    const gitConfig = join(root, ".git", "config");
    writeFileSync(
      gitConfig,
      readFileSync(gitConfig, "utf-8") + "[user]\n\tname = gate\n\temail = gate@fixture.invalid\n[commit]\n\tgpgsign = false\n",
    );
    readGit(root, ["tag", "v1.0.0"]);
    writeFileSync(join(root, "package.json"), '{ "version": "1.0.1" }\n');
    git.commit(root, "chore: release 1.0.1", ["package.json"]);
    writeFileSync(join(root, "notes.md"), "later\n");
    readGit(root, ["add", "notes.md"]);
    readGit(root, ["commit", "-q", "-m", "docs: later notes"]);
    return root;
  }

  const readGit = (root: string, args: string[]) => git.gitExec(args, root, undefined, worktreeGitEnv());

  it("answers what `git log -1` prints for the ref's sha, tree and subject", () => {
    const root = releasedFixture();
    try {
      expect(git.commitSummary(root, "HEAD")).toEqual({
        commit: readGit(root, ["rev-parse", "HEAD"]),
        tree: readGit(root, ["log", "-1", "--format=%T", "HEAD"]),
        subject: "docs: later notes",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers null for a ref that names no commit", () => {
    const root = releasedFixture();
    try {
      expect(git.commitSummary(root, "refs/remotes/origin/main")).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds the release commit below the tip, and nothing at or before since", () => {
    const root = releasedFixture();
    try {
      expect({
        found: git.commitWithSubject(root, "HEAD", "chore: release 1.0.1", "v1.0.0"),
        beforeSince: git.commitWithSubject(root, "HEAD", "chore: release 1.0.1", "HEAD^"),
      }).toEqual({ found: readGit(root, ["rev-parse", "HEAD^"]), beforeSince: null });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it(
    "finds every commit carrying the release subject, newest first, and none at or before since",
    () => {
      const root = releasedFixture();
      try {
        readGit(root, ["commit", "-q", "--allow-empty", "-m", "chore: release 1.0.1"]);
        expect({
          all: git.commitsWithSubject(root, "HEAD", "chore: release 1.0.1", null),
          sinceTag: git.commitsWithSubject(root, "HEAD", "chore: release 1.0.1", "v1.0.0"),
          beforeSince: git.commitsWithSubject(root, "HEAD", "chore: release 1.0.1", "HEAD^"),
        }).toEqual({
          all: [readGit(root, ["rev-parse", "HEAD"]), readGit(root, ["rev-parse", "HEAD~2"])],
          sinceTag: [readGit(root, ["rev-parse", "HEAD"]), readGit(root, ["rev-parse", "HEAD~2"])],
          beforeSince: [readGit(root, ["rev-parse", "HEAD"])],
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    REAL_GIT_TIMEOUT,
  );

  it(
    "moves the tag to the target, then refuses a second move whose expected sha the tag no longer names",
    () => {
      const root = releasedFixture();
      try {
        const tagged = readGit(root, ["rev-parse", "v1.0.0^{commit}"]);
        const head = readGit(root, ["rev-parse", "HEAD"]);
        git.moveTag(root, "v1.0.0", head, tagged);
        const moved = readGit(root, ["rev-parse", "v1.0.0^{commit}"]);
        const err = caught(() => git.moveTag(root, "v1.0.0", tagged, tagged));

        expect({
          moved,
          kind: err.kind,
          names: err.message.startsWith("git update-ref failed: "),
          after: readGit(root, ["rev-parse", "v1.0.0^{commit}"]),
        }).toEqual({ moved: head, kind: "git-error", names: true, after: head });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    REAL_GIT_TIMEOUT,
  );
});

describe("pushTag()", () => {
  const origin = realpathSync(tmpdir());
  const READS = [
    ["config", "--get-all", "remote.origin.pushurl"],
    ["config", "--get-all", "remote.origin.url"],
  ];

  /** Answers origin's pushurl and url reads from `urls`, an absent key as git's exit 1, and `push` with `pushed`. */
  function answerOrigin(urls: { pushurl?: string; url?: string }, pushed: SpawnOutcome = answered("")): void {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockImplementation((_command, args) => {
      if (args[0] === "push") return pushed;
      const value = args[2] === "remote.origin.pushurl" ? urls.pushurl : urls.url;
      return value === undefined ? failed(1, "") : answered(`${value}\n`);
    });
  }

  it("pushes exactly refs/tags/<tag> to origin, no branch and no --tags", () => {
    answerOrigin({ url: origin });
    git.pushTag("/cwd", "v1.2.3", undefined, mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([...READS, ["push", "origin", "refs/tags/v1.2.3"]]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws a git-error naming origin's refusal", () => {
    answerOrigin({ url: origin }, failed(1, "! [remote rejected] v1.2.3 -> v1.2.3 (pre-receive hook declined)"));
    const err = caught(() => git.pushTag("/cwd", "v1.2.3", "origin", mockSpawnSync));
    expect({ kind: err.kind, message: err.message }).toEqual({
      kind: "git-error",
      message: "git push failed: ! [remote rejected] v1.2.3 -> v1.2.3 (pre-receive hook declined)",
    });
    mockSpawnSync.mockReturnValue(answered(""));
  });

  const refused: { name: string; urls: { pushurl?: string; url?: string } }[] = [
    { name: "an https origin", urls: { url: "https://example.com/forge.git" } },
    { name: "a local url with an https pushurl", urls: { pushurl: "https://example.com/forge.git", url: origin } },
  ];

  for (const { name, urls } of refused) {
    it(`refuses ${name} with a git-error and pushes nothing`, () => {
      answerOrigin(urls);
      const err = caught(() => git.pushTag("/cwd", "v1.2.3", "origin", mockSpawnSync));
      expect({ kind: err.kind, message: err.message, pushes: mockSpawnSync.mock.calls.filter((call) => call[1][0] === "push") }).toEqual({
        kind: "git-error",
        message:
          "v1.2.3 is not pushed — origin is not a local directory: https://example.com/forge.git names another machine. The release pushes its tag only to a local origin, the host repo; publishing beyond it is the user's step on the host",
        pushes: [],
      });
      mockSpawnSync.mockReturnValue(answered(""));
    });
  }

  it("reads the urls of the remote it pushes to", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockImplementation((_command, args) =>
      args[2] === "remote.upstream.url" ? answered(origin) : args[0] === "push" ? answered("") : failed(1, ""),
    );
    git.pushTag("/cwd", "v1.2.3", "upstream", mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([
      ["config", "--get-all", "remote.upstream.pushurl"],
      ["config", "--get-all", "remote.upstream.url"],
      ["push", "upstream", "refs/tags/v1.2.3"],
    ]);
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("deleteTag()", () => {
  it("deletes the local tag", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    mockSpawnSync.mockClear();
    git.deleteTag("/cwd", "v1.2.3", mockSpawnSync);
    expect(mockSpawnSync.mock.calls.map((call) => call[1])).toEqual([["tag", "-d", "v1.2.3"]]);
  });
});

function caught(run: () => unknown): ReleaseError {
  try {
    run();
  } catch (err) {
    if (err instanceof ReleaseError) return err;
    throw err;
  }
  throw new Error("expected a ReleaseError");
}

describe("commit()", () => {
  const RELEASE = ["package.json", "CHANGELOG.md"];

  function answerPlumbing(diffStatus: number, ...rest: SpawnOutcome[]): void {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValueOnce(answered("head0000\n"));
    mockSpawnSync.mockReturnValueOnce(answered(""));
    mockSpawnSync.mockReturnValueOnce(answered(""));
    mockSpawnSync.mockReturnValueOnce(diffStatus === 0 ? answered("") : failed(diffStatus, ""));
    for (const outcome of rest) mockSpawnSync.mockReturnValueOnce(outcome);
  }

  function answerCommit(signing: SpawnOutcome, ...rest: SpawnOutcome[]): void {
    answerPlumbing(1, answered("tree0000\n"), signing, answered("next00001234\n"), ...rest);
  }

  const UNSET = failed(1, "");

  function callArgs(): string[][] {
    return mockSpawnSync.mock.calls.map((c) => c[1]);
  }

  function indexOf(call: number): string | undefined {
    return mockSpawnSync.mock.calls[call]![2].env?.GIT_INDEX_FILE;
  }

  it("builds the commit with plumbing on HEAD, compare-and-swaps the ref and checks the index it leaves", () => {
    answerCommit(UNSET, answered(""), answered(""), answered(""));

    expect(commit("/cwd", "chore: release 1.0.0", RELEASE)).toBe(true);
    expect(callArgs()).toEqual([
      ["rev-parse", "--verify", "HEAD"],
      ["read-tree", "head0000"],
      ["add", "--", "package.json", "CHANGELOG.md"],
      ["diff", "--cached", "--quiet", "head0000"],
      ["write-tree"],
      ["config", "--bool", "commit.gpgsign"],
      ["commit-tree", "tree0000", "-p", "head0000", "-m", "chore: release 1.0.0"],
      ["update-ref", "-m", "commit: chore: release 1.0.0", "HEAD", "next00001234", "head0000"],
      ["reset", "-q", "--", "package.json", "CHANGELOG.md"],
      ["diff", "--cached", "--name-only", "HEAD"],
    ]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("signs the commit when commit.gpgsign is true, as git commit would", () => {
    answerCommit(answered("true\n"), answered(""), answered(""), answered(""));

    commit("/cwd", "chore: release 1.0.0", RELEASE);
    expect(callArgs()[6]).toEqual(["commit-tree", "tree0000", "-p", "head0000", "-S", "-m", "chore: release 1.0.0"]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("does not sign when commit.gpgsign is false", () => {
    answerCommit(answered("false\n"), answered(""), answered(""), answered(""));

    commit("/cwd", "chore: release 1.0.0", RELEASE);
    expect(callArgs()[6]).not.toContain("-S");
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("touches only a private index under the temp directory, never the repository's or an inherited one", () => {
    const inherited = process.env["GIT_INDEX_FILE"];
    process.env["GIT_INDEX_FILE"] = "/elsewhere/index";
    try {
      answerCommit(UNSET, answered(""), answered(""), answered(""));
      commit("/cwd", "chore: release 1.0.0", RELEASE);
    } finally {
      if (inherited === undefined) delete process.env["GIT_INDEX_FILE"];
      else process.env["GIT_INDEX_FILE"] = inherited;
    }

    const privateIndex = indexOf(1);
    expect(privateIndex?.startsWith(tmpdir())).toBe(true);
    expect([indexOf(2), indexOf(3), indexOf(4)]).toEqual([privateIndex, privateIndex, privateIndex]);
    expect([0, 5, 6, 7, 8, 9].map(indexOf)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(existsSync(dirname(privateIndex!))).toBe(false);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("returns false and writes nothing when none of the files changed", () => {
    answerPlumbing(0);

    expect(commit("/cwd", "chore: release 1.0.0", RELEASE)).toBe(false);
    expect(callArgs().map((args) => args[0])).toEqual(["rev-parse", "read-tree", "add", "diff"]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("throws when git diff fails rather than answering whether anything changed", () => {
    answerPlumbing(128);

    expect(() => commit("/cwd", "chore: release 1.0.0", RELEASE)).toThrow(new ReleaseError("git-error", "git diff failed: exit 128"));
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("surfaces a moved HEAD as a ReleaseError and leaves the index alone", () => {
    answerCommit(UNSET, failed(128, "fatal: cannot lock ref 'HEAD': is at other000 but expected head0000"));

    expect(() => commit("/cwd", "chore: release 1.0.0", RELEASE)).toThrow(
      new ReleaseError("git-error", "git update-ref failed: fatal: cannot lock ref 'HEAD': is at other000 but expected head0000"),
    );
    expect(callArgs().some((args) => args[0] === "reset")).toBe(false);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("reports an index it could not bring in line as index-stale, naming the commit and the fix", () => {
    answerCommit(UNSET, answered(""), failed(128, "fatal: index.lock exists"));

    const err = caught(() => commit("/cwd", "chore: release 1.0.0", RELEASE));
    expect(err.kind).toBe("index-stale");
    expect(err.message).toBe(
      'next0000 "chore: release 1.0.0" landed, but the index still holds the old package.json CHANGELOG.md: git reset failed: fatal: index.lock exists\n' +
        "Bring it in line with:\n  git reset -q -- package.json CHANGELOG.md",
    );
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("reports a reset that succeeded on a truncated index as index-stale rather than success", () => {
    answerCommit(UNSET, answered(""), answered(""), answered("README.md\nsrc/a.ts\nsrc/b.ts\nsrc/c.ts\n"));

    const err = caught(() => commit("/cwd", "chore: release 1.0.0", RELEASE));
    expect(err.kind).toBe("index-stale");
    expect(err.message).toBe(
      'next0000 "chore: release 1.0.0" landed, but the index no longer matches it at 4 path(s), README.md, src/a.ts, src/b.ts among them.\n' +
        "Unless you staged those yourself, restore it from the commit with:\n  git reset -q",
    );
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("commit() against a real repository", () => {
  const FILES = ["package.json", "CHANGELOG.md", "config/changelog-sections.json"];

  function releaseFixture(config: string): string {
    const root = worktreeFixture({
      "package.json": '{ "version": "1.0.0" }\n',
      "CHANGELOG.md": "# Changelog\n",
      "config/changelog-sections.json": "{}\n",
      "src/mod.ts": "export {};\n",
      "README.md": "# fixture\n",
    });
    const gitConfig = join(root, ".git", "config");
    writeFileSync(gitConfig, readFileSync(gitConfig, "utf-8") + `[user]\n\tname = gate\n\temail = gate@fixture.invalid\n${config}`);
    writeFileSync(join(root, "package.json"), '{ "version": "1.0.1" }\n');
    writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## [1.0.1]\n");
    writeFileSync(join(root, "config/changelog-sections.json"), '{ "1.0.1": [] }\n');
    return root;
  }

  const readGit = (root: string, args: string[]) => git.gitExec(args, root, undefined, worktreeGitEnv());

  it("commits HEAD's whole tree plus the release files when the index is gone, and reports the index the reset left", () => {
    const root = releaseFixture("[commit]\n\tgpgsign = false\n");
    try {
      rmSync(join(root, ".git", "index"));

      expect(caught(() => git.commit(root, "chore: release 1.0.1", FILES)).kind).toBe("index-stale");
      const tree = readGit(root, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
      expect(tree.sort()).toEqual(["CHANGELOG.md", "README.md", "config/changelog-sections.json", "package.json", "src/mod.ts"]);
      expect(git.committedPaths(root).sort()).toEqual([...FILES].sort());
      expect(git.readFileAtRef(root, "HEAD", "package.json")).toBe('{ "version": "1.0.1" }\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the index matching the commit when the index is intact", () => {
    const root = releaseFixture("[commit]\n\tgpgsign = false\n");
    try {
      expect(git.commit(root, "chore: release 1.0.1", FILES)).toBe(true);
      expect(readGit(root, ["diff", "--cached", "--name-only", "HEAD"])).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("asks the signing program under commit.gpgsign, and moves no ref when it refuses", () => {
    const root = releaseFixture("[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n");
    try {
      const before = readGit(root, ["rev-parse", "HEAD"]);

      expect(caught(() => git.commit(root, "chore: release 1.0.1", FILES)).message).toStartWith("git commit-tree failed:");
      expect(readGit(root, ["rev-parse", "HEAD"])).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("resolveTree() against a real repository", () => {
  function twoCommitFixture(): string {
    const root = worktreeFixture({ "package.json": '{ "version": "1.0.0" }\n' });
    const gitConfig = join(root, ".git", "config");
    writeFileSync(
      gitConfig,
      readFileSync(gitConfig, "utf-8") + "[user]\n\tname = gate\n\temail = gate@fixture.invalid\n[commit]\n\tgpgsign = false\n",
    );
    writeFileSync(join(root, "package.json"), '{ "version": "1.0.1" }\n');
    git.commit(root, "chore: release 1.0.1", ["package.json"]);
    return root;
  }

  const readGit = (root: string, args: string[]) => git.gitExec(args, root, undefined, worktreeGitEnv());

  it("answers what `git log -1 --format=%T` prints for HEAD", () => {
    const root = twoCommitFixture();
    try {
      expect(git.resolveTree(root, "HEAD")).toBe(readGit(root, ["log", "-1", "--format=%T", "HEAD"]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers the parent's tree for HEAD^", () => {
    const root = twoCommitFixture();
    try {
      expect(git.resolveTree(root, "HEAD^")).toBe(readGit(root, ["log", "-1", "--format=%T", "HEAD^"]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("throws a git-error for a ref git cannot resolve", () => {
    const root = twoCommitFixture();
    try {
      expect(caught(() => git.resolveTree(root, "no-such-ref")).kind).toBe("git-error");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("committedPaths()", () => {
  it("lists what HEAD changed against its parent, relative to the working directory", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValueOnce(answered("pkg/\n"));
    mockSpawnSync.mockReturnValueOnce(answered("pkg/package.json\0pkg/CHANGELOG.md\0src/mod.ts\0"));

    expect(git.committedPaths("/cwd/pkg", mockSpawnSync)).toEqual(["package.json", "CHANGELOG.md", "../src/mod.ts"]);
    expect(mockSpawnSync.mock.calls[1]![1]).toEqual(["diff", "--name-only", "--no-renames", "-z", "HEAD^", "HEAD"]);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("answers no path for a commit whose tree matches its parent's", () => {
    mockSpawnSync.mockClear();
    mockSpawnSync.mockReturnValueOnce(answered("\n"));
    mockSpawnSync.mockReturnValueOnce(answered(""));

    expect(git.committedPaths("/cwd", mockSpawnSync)).toEqual([]);
    mockSpawnSync.mockReturnValue(answered(""));
  });
});

describe("tagExists()", () => {
  it("returns true when git tag --list returns a non-empty string", () => {
    mockSpawnSync.mockReturnValue(answered("v1.2.3"));
    expect(tagExists("/cwd", "v1.2.3")).toBe(true);
    mockSpawnSync.mockReturnValue(answered(""));
  });

  it("returns false when git tag --list returns an empty string", () => {
    mockSpawnSync.mockReturnValue(answered(""));
    expect(tagExists("/cwd", "v1.2.3")).toBe(false);
  });
});

describe("currentBranch()", () => {
  it("names the branch HEAD is on", () => {
    mockSpawnSync.mockReturnValue(answered("main\n"));
    expect(currentBranch("/cwd")).toBe("main");
  });

  it("answers null in a detached HEAD, which git names HEAD", () => {
    mockSpawnSync.mockReturnValue(answered("HEAD\n"));
    expect(currentBranch("/cwd")).toBe(null);
  });
});

describe("defaultBranch()", () => {
  it("strips the remote from the ref the remote publishes from", () => {
    mockSpawnSync.mockReturnValue(answered("origin/trunk\n"));
    expect(defaultBranch("/cwd")).toBe("trunk");
  });

  it("answers null when the remote names no publishing branch", () => {
    mockSpawnSync.mockReturnValue(failed(128, "fatal: ref refs/remotes/origin/HEAD is not a symbolic ref"));
    expect(defaultBranch("/cwd")).toBe(null);

    mockSpawnSync.mockReturnValue(answered(""));
    expect(defaultBranch("/cwd")).toBe(null);
  });
});

/** A repository holding `src/a.txt`, with a linked worktree checked out detached in a sibling directory. */
function linkedFixture(): { root: string; linked: string; scratch: string } {
  const root = worktreeFixture({ "src/a.txt": "a\n" });
  const scratch = mkdtempSync(join(tmpdir(), "forge-linked-"));
  const linked = join(scratch, "linked");
  git.gitExec(["worktree", "add", "-q", "--detach", linked, "HEAD"], root, undefined, worktreeGitEnv());
  return { root, linked, scratch };
}

function removeLinked(fixture: { root: string; scratch: string }): void {
  rmSync(fixture.root, { recursive: true, force: true });
  rmSync(fixture.scratch, { recursive: true, force: true });
}

describe("gitCommonDir()", () => {
  it("answers the main work tree's .git from the work tree and from a subdirectory of it", () => {
    const root = worktreeFixture({ "src/a.txt": "a\n" });
    try {
      const shared = join(realpathSync(root), ".git");

      expect({ top: git.gitCommonDir(root), sub: git.gitCommonDir(join(root, "src")) }).toEqual({ top: shared, sub: shared });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers the main work tree's .git from a linked worktree and a subdirectory of it, not the worktree's own git dir", () => {
    const fixture = linkedFixture();
    try {
      const shared = join(realpathSync(fixture.root), ".git");

      expect({ top: git.gitCommonDir(fixture.linked), sub: git.gitCommonDir(join(fixture.linked, "src")) }).toEqual({ top: shared, sub: shared });
    } finally {
      removeLinked(fixture);
    }
  });

  it("refuses as a git error outside a work tree", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-not-a-repo-"));
    try {
      const err = caught(() => git.gitCommonDir(dir));

      expect({ kind: err.kind, prefix: err.message.startsWith("git rev-parse failed: ") }).toEqual({ kind: "git-error", prefix: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks git for the common dir as an absolute path, returning what it prints", () => {
    const spawn = mock<SpawnSync>(() => answered("/repo/.git\n"));

    expect({ dir: git.gitCommonDir("/cwd", spawn), args: spawn.mock.calls[0]?.[1] }).toEqual({
      dir: "/repo/.git",
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    });
  });
});

describe("gitWritable()", () => {
  /** Whether a write into `dir` is refused, asked of the filesystem itself — chmod denies nothing to root. */
  function writeRefused(dir: string): boolean {
    const probe = join(dir, "forge-probe");
    try {
      writeFileSync(probe, "");
    } catch {
      return true;
    }
    rmSync(probe, { force: true });
    return false;
  }

  it("answers true for a work tree whose git dir it can write to", () => {
    const root = worktreeFixture({ "a.txt": "a\n" });
    try {
      expect(git.gitWritable(root)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers false for a git dir chmod made read-only, wherever a write into it is refused", () => {
    const root = worktreeFixture({ "a.txt": "a\n" });
    const gitDir = join(root, ".git");
    try {
      chmodSync(gitDir, 0o555);

      expect(git.gitWritable(root)).toBe(!writeRefused(gitDir));
    } finally {
      chmodSync(gitDir, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers true for a linked worktree whose git dirs it can write to", () => {
    const fixture = linkedFixture();
    try {
      expect(git.gitWritable(fixture.linked)).toBe(true);
    } finally {
      removeLinked(fixture);
    }
  });

  it("answers false for a linked worktree when only the shared git dir is read-only, wherever a write into it is refused", () => {
    const fixture = linkedFixture();
    const shared = join(fixture.root, ".git");
    try {
      chmodSync(shared, 0o555);

      expect(git.gitWritable(fixture.linked)).toBe(!writeRefused(shared));
    } finally {
      chmodSync(shared, 0o755);
      removeLinked(fixture);
    }
  });

  it("finds the git dir from a subdirectory of the work tree, rather than looking for .git beside it", () => {
    const root = worktreeFixture({ "src/a.txt": "a\n" });
    const gitDir = join(root, ".git");
    try {
      const writable = git.gitWritable(join(root, "src"));
      chmodSync(gitDir, 0o555);

      expect({ writable, locked: git.gitWritable(join(root, "src")) }).toEqual({ writable: true, locked: !writeRefused(gitDir) });
    } finally {
      chmodSync(gitDir, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses as a git error outside a work tree, rather than answering either way", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-not-a-repo-"));
    try {
      const err = caught(() => git.gitWritable(dir));

      expect({ kind: err.kind, prefix: err.message.startsWith("git rev-parse failed: ") }).toEqual({ kind: "git-error", prefix: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses as a git error when the git dir cannot be checked at all, naming it", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-git-dir-"));
    try {
      const missing = join(dir, "gone");
      const err = caught(() => git.gitWritable("/cwd", () => answered(`${missing}\n`)));

      expect({ kind: err.kind, prefix: err.message.startsWith(`Cannot tell whether ${missing} is writable: `) }).toEqual({
        kind: "git-error",
        prefix: true,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the absolute git dir git names, not a path it builds from cwd", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-git-dir-"));
    try {
      const gitDir = join(dir, "elsewhere.git");
      mkdirSync(gitDir);
      const spawn = mock<SpawnSync>(() => answered(`${gitDir}\n`));

      expect({ writable: git.gitWritable("/cwd", spawn), args: spawn.mock.calls[0]?.[1], shared: spawn.mock.calls[1]?.[1] }).toEqual({
        writable: true,
        args: ["rev-parse", "--absolute-git-dir"],
        shared: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
