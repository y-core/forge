import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";

import { gateFixtureRoot } from "../gate/checks/gate.fixture";
import {
  worktreeChangedBlocks,
  worktreeChanges,
  worktreeCommit,
  worktreeHistory,
  worktreePushedBase,
  worktreeCopyFiles,
  isWorktreeRoot,
  worktreeCommonGitPath,
  worktreeFiles,
  worktreeGitEnv,
  worktreeGitPath,
  worktreeChangeTimes,
  worktreeHash,
  worktreeHead,
  worktreeSourceAt,
  worktreeSourcesAt,
  worktreeLatestTag,
  worktreeTracked,
  worktreeTree,
  worktreeUnignored,
} from "./worktree";
import { cloneWorktree, failingGit, gitIn, gitWorkTree, worktreeFixture } from "./worktree.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

function worktreeRoot(...args: Parameters<typeof worktreeFixture>): string {
  const root = worktreeFixture(...args);
  roots.push(root);
  return root;
}

const FILES = { ".gitignore": "ignored.log\n", "a.txt": "alpha\n", "src/b.txt": "beta\n" };
const template = worktreeRoot(FILES);

function worktreeClone(): string {
  const root = cloneWorktree(template);
  roots.push(root);
  return root;
}

function headTree(root: string): string {
  return spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf-8" }).stdout?.trim() ?? "";
}

function porcelainStatus(root: string): string {
  return spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf-8" }).stdout ?? "";
}

function withGitEnv<T>(vars: Record<string, string>, run: () => T): T {
  const saved = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, vars);
  try {
    return run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function whereGitFails<T>(command: string, read: () => T): T {
  const bin = failingGit(command);
  roots.push(bin);
  return withGitEnv({ PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` }, read);
}

describe("a git command that fails", () => {
  const readers = {
    worktreeHash,
    worktreeChangeTimes,
    worktreeFiles,
    worktreeChanges,
    worktreeSourcesAt: (root: string) => worktreeSourcesAt(root, ["a.txt"]),
  };

  it.each<[keyof typeof readers, string]>([
    ["worktreeHash", "ls-files -s"],
    ["worktreeHash", "update-index"],
    ["worktreeHash", "hash-object"],
    ["worktreeHash", "add"],
    ["worktreeHash", "write-tree"],
    ["worktreeChangeTimes", "--show-toplevel"],
    ["worktreeChangeTimes", "--others"],
    ["worktreeFiles", "--cached"],
    ["worktreeFiles", "--deleted"],
    ["worktreeChanges", "--show-prefix"],
    ["worktreeChanges", "--show-toplevel"],
    ["worktreeChanges", "ls-files -v"],
    ["worktreeChanges", "ls-files -z --others"],
    ["worktreeChanges", "diff --name-only"],
    ["worktreeSourcesAt", "cat-file"],
  ])("leaves %s undefined, never a partial answer, when `git %s` is the one that fails", (reader, command) => {
    const root = worktreeClone();

    expect(readers[reader](root)).toBeDefined();
    expect(whereGitFails(command, () => readers[reader](root))).toBeUndefined();
  });
});

describe("a failed diff over the files git marks", () => {
  it("leaves worktreeChanges undefined rather than drop the marked file's edit", () => {
    const root = worktreeClone();
    gitIn(root, ["update-index", "--assume-unchanged", "a.txt"]);
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeChanges(root)).toEqual(["a.txt"]);
    expect(whereGitFails("diff.autoRefreshIndex=true diff", () => worktreeChanges(root))).toBeUndefined();
  });
});

describe("worktreeHash()", () => {
  it("equals the tree of HEAD on a clean checkout", () => {
    const root = worktreeClone();

    expect(worktreeHash(root)).toBe(headTree(root));
  });

  it("ignores a file the repository ignores", () => {
    const root = worktreeClone();
    const clean = worktreeHash(root);
    writeFileSync(join(root, "ignored.log"), "noise\n");

    expect(worktreeHash(root)).toBe(clean);
  });

  it("changes when an ignored file is force-added, and again when it is edited", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "ignored.log"), "first\n");
    const ignored = worktreeHash(root);
    gitIn(root, ["add", "-f", "ignored.log"]);
    const added = worktreeHash(root);
    writeFileSync(join(root, "ignored.log"), "second\n");

    expect(new Set([ignored, added, worktreeHash(root)]).size).toBe(3);
  });

  it("changes on an edit, an untracked file and a deletion, and returns once each is reverted", () => {
    const root = worktreeClone();
    const clean = worktreeHash(root);

    writeFileSync(join(root, "a.txt"), "edited\n");
    expect(worktreeHash(root)).not.toBe(clean);
    writeFileSync(join(root, "a.txt"), "alpha\n");
    expect(worktreeHash(root)).toBe(clean);

    writeFileSync(join(root, "new.txt"), "new\n");
    expect(worktreeHash(root)).not.toBe(clean);
    rmSync(join(root, "new.txt"));
    expect(worktreeHash(root)).toBe(clean);

    rmSync(join(root, "src/b.txt"));
    expect(worktreeHash(root)).not.toBe(clean);
    writeFileSync(join(root, "src/b.txt"), "beta\n");
    expect(worktreeHash(root)).toBe(clean);
  });

  it("changes on an edit to a file the index marks assume-unchanged or skip-worktree", () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const root = worktreeClone();
      const clean = worktreeHash(root);
      gitIn(root, ["update-index", flag, "a.txt"]);
      writeFileSync(join(root, "a.txt"), "edited\n");

      expect(worktreeHash(root)).not.toBe(clean);
    }
  });

  it("changes on a line-ending edit that the repository's attributes would normalize away", () => {
    const root = worktreeRoot({ ".gitattributes": "* text=auto\n", "a.txt": "alpha\nbeta\n" });
    const clean = worktreeHash(root);
    writeFileSync(join(root, "a.txt"), "alpha\r\nbeta\r\n");

    expect(worktreeHash(root)).not.toBe(clean);
  });

  it("changes on a same-length edit made in the second the index was written", () => {
    const root = worktreeClone();
    const clean = worktreeHash(root);
    const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000);
    utimesSync(join(root, "a.txt"), second, second);
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["update-index", "--refresh"]);
    writeFileSync(join(root, "a.txt"), "ALPHA\n");
    utimesSync(join(root, "a.txt"), second, second);

    expect(worktreeHash(root)).not.toBe(clean);
  });

  it("changes on an edit where core.ignoreStat marks each entry assume-unchanged", () => {
    const root = worktreeClone();
    gitIn(root, ["config", "core.ignoreStat", "true"]);
    const clean = worktreeHash(root);
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeHash(root)).not.toBe(clean);
  });

  it("tells a CRLF file committed under a text attribute from its LF form", () => {
    const root = worktreeRoot({ ".gitattributes": "*.txt text\n", "a.txt": "alpha\r\nbeta\r\n" });
    const settled = new Date(Date.now() - 10_000);
    utimesSync(join(root, "a.txt"), settled, settled);
    gitIn(root, ["add", "-A"]);
    const crlf = worktreeHash(root);
    writeFileSync(join(root, "a.txt"), "alpha\nbeta\n");

    expect(worktreeHash(root)).not.toBe(crlf);
  });

  it("hashes the whole work tree from a subdirectory", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeHash(join(root, "src"))).toBe(worktreeHash(root));
  });

  it("leaves the real index byte-identical on a dirty tree", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "a.txt"), "edited\n");
    writeFileSync(join(root, "new.txt"), "new\n");
    const before = readFileSync(join(root, ".git/index"));
    worktreeHash(root);

    expect(readFileSync(join(root, ".git/index")).equals(before)).toBe(true);
  });

  it("hashes a nested repository as its HEAD commit, so an uncommitted edit inside it leaves the hash unchanged", () => {
    const root = worktreeClone();
    const outer = worktreeHash(root);
    const nested = join(root, "vendor/inner");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "n.txt"), "nested\n");
    gitWorkTree(nested, { track: ["n.txt"] });
    gitIn(nested, ["-c", "user.name=gate", "-c", "user.email=gate@fixture.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "nested"]);
    const committed = worktreeHash(root);
    writeFileSync(join(nested, "n.txt"), "edited\n");

    expect(committed).not.toBe(outer);
    expect(worktreeHash(root)).toBe(committed);
  });

  it("is undefined outside a git work tree", () => {
    expect(worktreeHash(fixtureRoot())).toBeUndefined();
  });
});

describe("worktreeGitPath()", () => {
  it("resolves a name under .git from the root and from a subdirectory", () => {
    const root = worktreeClone();
    mkdirSync(join(root, "src/deep"), { recursive: true });
    const gitDir = realpathSync(join(root, ".git"));
    const fromRoot = worktreeGitPath(root, "forge-verify-receipt.json") ?? "";
    const fromDeep = worktreeGitPath(join(root, "src/deep"), "forge-verify-receipt.json") ?? "";

    expect(basename(fromRoot)).toBe("forge-verify-receipt.json");
    expect(realpathSync(dirname(fromRoot))).toBe(gitDir);
    expect(basename(fromDeep)).toBe("forge-verify-receipt.json");
    expect(realpathSync(dirname(fromDeep))).toBe(gitDir);
  });

  it("is undefined outside a git work tree", () => {
    expect(worktreeGitPath(fixtureRoot(), "index")).toBeUndefined();
  });
});

describe("worktreeCommonGitPath()", () => {
  it("resolves one path from the main work tree, a subdirectory and a linked work tree", () => {
    const root = worktreeClone();
    mkdirSync(join(root, "src/deep"), { recursive: true });
    const linked = join(fixtureRoot(), "linked");
    gitIn(root, ["worktree", "add", "-q", "--detach", linked, "HEAD"]);
    const shared = join(realpathSync(root), ".git", "forge-verified");

    expect([root, join(root, "src/deep"), linked].map((cwd) => worktreeCommonGitPath(cwd, "forge-verified"))).toEqual([shared, shared, shared]);
  });

  it("is undefined outside a git work tree", () => {
    expect(worktreeCommonGitPath(fixtureRoot(), "forge-verified")).toBeUndefined();
  });
});

describe("isWorktreeRoot()", () => {
  it("holds at the top directory alone", () => {
    const root = worktreeClone();
    mkdirSync(join(root, "src/deep"), { recursive: true });

    expect([isWorktreeRoot(root), isWorktreeRoot(join(root, "src/deep")), isWorktreeRoot(fixtureRoot())]).toEqual([true, false, false]);
  });
});

describe("worktreeChangedBlocks()", () => {
  const LINES = "one\ntwo\nthree\nfour\nfive\n";
  const blocks = (root: string, files: readonly string[], ref?: string): unknown => {
    const found = worktreeChangedBlocks(root, files, ref);
    return found && Object.fromEntries(found);
  };

  it("gives each run of changed lines with its old text, an added run with none, and a removed run with no lines", () => {
    const root = worktreeRoot({ "a.txt": LINES, "b [x].txt": LINES });
    writeFileSync(join(root, "a.txt"), "one\n2\n2b\nthree\nadded\nfour\n");
    writeFileSync(join(root, "b [x].txt"), "ONE\ntwo\nthree\nfour\nfive");
    writeFileSync(join(root, "new.txt"), "new\n");

    expect(blocks(root, ["a.txt", "b [x].txt", "new.txt"])).toEqual({
      "a.txt": [
        { line: 2, count: 2, old: "two\n" },
        { line: 5, count: 1, old: "" },
        { line: 6, count: 0, old: "five\n" },
      ],
      "b [x].txt": [
        { line: 1, count: 1, old: "one\n" },
        { line: 5, count: 1, old: "five\n" },
      ],
      "new.txt": null,
    });
  });

  it("reads a file git is told to treat as binary", () => {
    const root = worktreeRoot({ ".gitattributes": "a.txt -diff\n", "a.txt": LINES });
    writeFileSync(join(root, "a.txt"), LINES.replace("one", "1"));

    expect(blocks(root, ["a.txt"])).toEqual({ "a.txt": [{ line: 1, count: 1, old: "one\n" }] });
  });

  it("sees a change to a file marked assume-unchanged, and reads against the commit it is given", () => {
    const root = worktreeRoot({ "a.txt": LINES });
    gitIn(root, ["update-index", "--assume-unchanged", "a.txt"]);
    writeFileSync(join(root, "a.txt"), LINES.replace("one", "1"));

    expect(blocks(root, ["a.txt"])).toEqual({ "a.txt": [{ line: 1, count: 1, old: "one\n" }] });
    expect([blocks(root, []), blocks(root, ["a.txt"], "gone"), worktreeChangedBlocks(fixtureRoot({}), [])]).toEqual([{}, undefined, undefined]);
  });
});

describe("worktreeCopyFiles()", () => {
  it("lists what a copy needs, never a file under a node_modules or one a sparse checkout leaves out, and is undefined outside a work tree", () => {
    const root = worktreeRoot({ ...FILES, "pkg/node_modules/x.js": "" });
    gitIn(root, ["update-index", "--skip-worktree", "src/b.txt"]);
    rmSync(join(root, "src/b.txt"));
    expect([worktreeCopyFiles(root), worktreeCopyFiles(fixtureRoot({}))]).toEqual([[".gitignore", "a.txt"], undefined]);
  });
});

describe("worktreeChanges()", () => {
  it("is empty on a clean tree", () => {
    expect(worktreeChanges(worktreeClone())).toEqual([]);
  });

  it("lists an edited, a staged, an untracked and a deleted file, and omits an ignored one", () => {
    const root = worktreeRoot({ ...FILES, "c.txt": "gamma\n", "d.txt": "delta\n" });
    writeFileSync(join(root, "a.txt"), "edited\n");
    writeFileSync(join(root, "c.txt"), "staged\n");
    gitIn(root, ["add", "c.txt"]);
    writeFileSync(join(root, "new.txt"), "new\n");
    rmSync(join(root, "d.txt"));
    writeFileSync(join(root, "ignored.log"), "noise\n");

    expect(worktreeChanges(root)).toEqual(["a.txt", "c.txt", "d.txt", "new.txt"]);
  });

  it.each(["--skip-worktree", "--assume-unchanged"])("lists an edited file marked %s, and never an unedited one", (flag) => {
    const root = worktreeClone();
    gitIn(root, ["update-index", flag, "a.txt", "src/b.txt"]);
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect([porcelainStatus(root), worktreeChanges(root), worktreeChanges(join(root, "src"))]).toEqual(["", ["a.txt"], ["../a.txt"]]);
  });

  it("lists a deleted file marked assume-unchanged, and not one a sparse checkout leaves out", () => {
    const root = worktreeClone();
    gitIn(root, ["update-index", "--assume-unchanged", "a.txt"]);
    gitIn(root, ["update-index", "--skip-worktree", "src/b.txt"]);
    rmSync(join(root, "a.txt"));
    rmSync(join(root, "src/b.txt"));

    expect(worktreeChanges(root)).toEqual(["a.txt"]);
  });

  it("leaves the marks in the real index as they were", () => {
    const root = worktreeClone();
    gitIn(root, ["update-index", "--skip-worktree", "a.txt"]);
    writeFileSync(join(root, "a.txt"), "edited\n");
    worktreeChanges(root);

    expect(porcelainStatus(root)).toBe("");
  });

  it("lists both halves of a rename", () => {
    const root = worktreeClone();
    gitIn(root, ["mv", "a.txt", "moved.txt"]);

    expect(worktreeChanges(root)).toEqual(["a.txt", "moved.txt"]);
  });

  it("reports paths relative to a subdirectory cwd, an outside change as ../", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/b.txt"), "edited\n");
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeChanges(join(root, "src"))).toEqual(["../a.txt", "b.txt"]);
  });

  it("lists every file in a repository with no commit yet", () => {
    const root = fixtureRoot(FILES, "forge-worktree-");
    gitIn(root, ["init", "-q"]);

    expect(worktreeChanges(root)).toEqual([".gitignore", "a.txt", "src/b.txt"]);
  });

  it("is undefined outside a git work tree", () => {
    expect(worktreeChanges(fixtureRoot())).toBeUndefined();
  });

  it("reads against the commit it is given, a committed change and a hidden edit included, and is undefined where that names no commit", () => {
    const root = worktreeClone();
    const base = headOf(root);
    writeFileSync(join(root, "a.txt"), "committed\n");
    gitIn(root, ["commit", "-qam", "change"]);
    gitIn(root, ["update-index", "--assume-unchanged", "src/b.txt"]);
    writeFileSync(join(root, "src/b.txt"), "hidden\n");

    expect([worktreeChanges(root), worktreeChanges(root, base), worktreeChanges(root, "gone"), worktreeChanges(root, "src")]).toEqual([
      ["src/b.txt"],
      ["a.txt", "src/b.txt"],
      undefined,
      undefined,
    ]);
  });
});

const headOf = (root: string): string | undefined => worktreeCommit(root, "HEAD");

function commitIn(root: string, text: string): string | undefined {
  writeFileSync(join(root, "a.txt"), `${text}\n`);
  gitIn(root, ["commit", "-qam", text]);
  return headOf(root);
}

const pushedTo = (root: string, commit: string | undefined): void => gitIn(root, ["update-ref", "refs/remotes/origin/main", commit ?? ""]);

describe("worktreeHistory()", () => {
  function datedCommit(root: string, year: number, parents: readonly string[] = []): string {
    const identity = ["-c", "user.name=gate", "-c", "user.email=gate@fixture.invalid", "-c", "commit.gpgsign=false"];
    const args = [...identity, "commit-tree", "HEAD^{tree}", "-m", String(year), ...parents.flatMap((parent) => ["-p", parent])];
    const env = { ...worktreeGitEnv(), GIT_COMMITTER_DATE: `${year}-01-01T00:00:00Z` };
    return spawnSync("git", args, { cwd: root, encoding: "utf-8", env }).stdout.trim();
  }

  it("lists every commit before its parents, with the tree each holds, though a clock ran backwards", () => {
    const root = worktreeClone();
    const oldest = datedCommit(root, 2030);
    const [early, late] = [datedCommit(root, 2020, [oldest]), datedCommit(root, 2025, [oldest])];
    const merge = datedCommit(root, 2031, [early, late]);
    gitIn(root, ["reset", "-q", "--hard", merge]);

    const history = worktreeHistory(root);
    const commits = history.map(({ commit }) => commit);
    expect([commits[0], commits.slice(1, 3).sort(), commits.slice(3)]).toEqual([merge, [early, late].sort(), [oldest]]);
    expect(new Set(history.map(({ tree }) => tree))).toEqual(new Set([headTree(root)]));
  });

  it("is empty outside a work tree and before the first commit", () => {
    const unborn = fixtureRoot();
    gitWorkTree(unborn);
    expect([worktreeHistory(fixtureRoot()), worktreeHistory(unborn)]).toEqual([[], []]);
  });
});

describe("worktreePushedBase()", () => {
  it("is where HEAD left origin/main, also once origin/main moved on elsewhere", () => {
    const root = worktreeClone();
    const fork = headOf(root);
    pushedTo(root, commitIn(root, "theirs"));
    gitIn(root, ["reset", "-q", "--hard", fork ?? ""]);
    commitIn(root, "ours");

    expect(worktreePushedBase(root)).toBe(fork);
  });

  it("is undefined where origin/main holds HEAD, at it or past it, though a release tag comes before", () => {
    const root = worktreeClone();
    gitIn(root, ["tag", "v1.0.0"]);
    const head = commitIn(root, "head");
    pushedTo(root, head);
    const at = worktreePushedBase(root);
    pushedTo(root, commitIn(root, "later"));
    gitIn(root, ["reset", "-q", "--hard", head ?? ""]);

    expect([at, worktreePushedBase(root)]).toEqual([undefined, undefined]);
  });

  it("is undefined with no origin/main, though a release tag comes before HEAD, and outside a work tree", () => {
    const root = worktreeClone();
    gitIn(root, ["tag", "v1.0.0"]);
    commitIn(root, "second");

    expect([worktreePushedBase(root), worktreePushedBase(fixtureRoot())]).toEqual([undefined, undefined]);
  });
});

describe("worktreeFiles()", () => {
  it("lists tracked and untracked files, never an ignored one, relative to the work tree root", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "new.txt"), "new\n");
    writeFileSync(join(root, "ignored.log"), "noise\n");

    expect(worktreeFiles(root)).toEqual([".gitignore", "a.txt", "new.txt", "src/b.txt"]);
  });

  it("omits a tracked file deleted from the working tree but not staged", () => {
    const root = worktreeClone();
    rmSync(join(root, "a.txt"));

    expect(worktreeFiles(root)).toEqual([".gitignore", "src/b.txt"]);
  });

  it("lists only what lies under a subdirectory, relative to it", () => {
    expect(worktreeFiles(join(worktreeClone(), "src"))).toEqual(["b.txt"]);
  });

  it("lists a work tree whose path listing runs past a mebibyte", () => {
    const root = worktreeClone();
    const names = Array.from({ length: 6000 }, (_, i) => `${String(i).padStart(4, "0")}${"x".repeat(196)}.txt`);
    for (const name of names) writeFileSync(join(root, name), "");

    expect(worktreeFiles(root)?.length).toBe(names.length + 3);
  });

  it("answers undefined outside a work tree", () => {
    expect(worktreeFiles(fixtureRoot())).toBeUndefined();
  });
});

describe("worktreeHead()", () => {
  it("names the commit HEAD points at, whatever the working tree holds", () => {
    const root = worktreeClone();
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf-8" }).stdout?.trim();
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeHead(root)).toBe(head);
  });

  it("is undefined in a repository with no commit yet, and outside a work tree", () => {
    const root = fixtureRoot(FILES, "forge-worktree-");
    gitIn(root, ["init", "-q"]);

    expect(worktreeHead(root)).toBeUndefined();
    expect(worktreeHead(fixtureRoot())).toBeUndefined();
  });
});

describe("worktreeTree()", () => {
  it("names the tree HEAD's commit holds, whatever the working tree holds", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "a.txt"), "edited\n");

    expect(worktreeTree(root)).toBe(headTree(root));
  });

  it("reads at another ref, and is undefined for a ref that names no commit", () => {
    const root = worktreeClone();
    const first = headTree(root);
    gitIn(root, ["tag", "v1"]);
    writeFileSync(join(root, "a.txt"), "second\n");
    gitIn(root, ["commit", "-qam", "second"]);

    expect([worktreeTree(root, "v1"), worktreeTree(root), worktreeTree(root, "v9")]).toEqual([first, headTree(root), undefined]);
    expect(headTree(root)).not.toBe(first);
  });

  it("is undefined in a repository with no commit yet, and outside a work tree", () => {
    const root = fixtureRoot(FILES, "forge-worktree-");
    gitIn(root, ["init", "-q"]);

    expect([worktreeTree(root), worktreeTree(fixtureRoot())]).toEqual([undefined, undefined]);
  });
});

describe("worktreeSourceAt()", () => {
  it("answers a file's committed bytes, whatever the working tree holds, and null for a path HEAD does not hold", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "src/b.txt"), "edited\n");
    writeFileSync(join(root, "new.txt"), "fresh\n");

    expect(worktreeSourceAt(root, "src/b.txt")).toBe("beta\n");
    expect(worktreeSourceAt(root, "new.txt")).toBeNull();
  });

  it("reads the path relative to cwd, not to the repository root", () => {
    const root = worktreeClone();

    expect(worktreeSourceAt(join(root, "src"), "b.txt")).toBe("beta\n");
  });

  it("reads at another ref, and is undefined for a ref that names no commit", () => {
    const root = worktreeClone();
    gitIn(root, ["tag", "v1"]);
    writeFileSync(join(root, "a.txt"), "second\n");
    gitIn(root, ["-c", "user.name=t", "-c", "user.email=t@fixture.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "second"]);

    expect(worktreeSourceAt(root, "a.txt")).toBe("second\n");
    expect(worktreeSourceAt(root, "a.txt", "v1")).toBe("alpha\n");
    expect(worktreeSourceAt(root, "a.txt", "v9")).toBeUndefined();
  });

  it("is undefined in a repository with no commit yet, and outside a work tree", () => {
    const root = fixtureRoot(FILES, "forge-worktree-");
    gitIn(root, ["init", "-q"]);

    expect(worktreeSourceAt(root, "a.txt")).toBeUndefined();
    expect(worktreeSourceAt(fixtureRoot(FILES), "a.txt")).toBeUndefined();
  });
});

describe("the work tree fixtures", () => {
  const commit = (root: string): void =>
    gitIn(root, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@fixture.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    ]);

  // Runs `act` with git's own trace on, and answers what the trace recorded.
  function traced(act: () => void): string {
    const log = join(fixtureRoot(), "trace");
    const was = process.env.GIT_TRACE;
    process.env.GIT_TRACE = log;
    try {
      act();
    } finally {
      if (was === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = was;
    }
    return readFileSync(log, "utf-8");
  }

  it("start no background maintenance, in the fixture's own commit or in a later one in its clone", () => {
    let root = "";
    const made = traced(() => {
      root = worktreeRoot(FILES);
    });
    const clone = cloneWorktree(root);
    roots.push(clone);
    const later = traced(() => commit(clone));

    expect(made).toContain("commit");
    expect(later).toContain("commit");
    expect(`${made}${later}`).not.toContain("maintenance run");
  });

  it("would show maintenance in the trace of a repository that leaves it on", () => {
    const root = fixtureRoot();
    gitIn(root, ["init", "-q"]);
    gitIn(root, ["config", "maintenance.auto", "true"]);

    expect(traced(() => commit(root))).toContain("maintenance run");
  });
});

describe("worktreeLatestTag()", () => {
  it("names the newest matching tag reachable from HEAD, ignoring tags of another prefix", () => {
    const root = worktreeClone();
    gitIn(root, ["tag", "v1.0.0"]);
    writeFileSync(join(root, "a.txt"), "second\n");
    gitIn(root, ["-c", "user.name=t", "-c", "user.email=t@fixture.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "second"]);
    gitIn(root, ["tag", "v1.1.0"]);
    gitIn(root, ["tag", "other-9"]);

    expect(worktreeLatestTag(root, "v")).toBe("v1.1.0");
  });

  it("is undefined where no tag matches, and outside a work tree", () => {
    expect(worktreeLatestTag(worktreeClone(), "v")).toBeUndefined();
    expect(worktreeLatestTag(fixtureRoot(FILES), "v")).toBeUndefined();
  });
});

describe("worktreeSourcesAt()", () => {
  it("answers every path in one call, multi-byte content intact, null for a path absent or a directory", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "wide.txt"), "é — ✓\nsecond line\n");
    gitIn(root, ["add", "wide.txt"]);
    gitIn(root, ["-c", "user.name=t", "-c", "user.email=t@fixture.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "wide"]);
    const sources = worktreeSourcesAt(root, ["wide.txt", "a.txt", "absent.txt", "src"]);

    expect(sources && Object.fromEntries(sources)).toEqual({
      "wide.txt": "é — ✓\nsecond line\n",
      "a.txt": "alpha\n",
      "absent.txt": null,
      src: null,
    });
  });

  it("reads every path after a directory or a binary blob exactly, counting git's sizes as bytes", () => {
    const root = worktreeClone();
    writeFileSync(join(root, "wide.txt"), "é — ✓\n");
    writeFileSync(join(root, "binary.bin"), new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x0a]));
    gitIn(root, ["add", "wide.txt", "binary.bin"]);
    gitIn(root, ["-c", "user.name=t", "-c", "user.email=t@fixture.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "bytes"]);

    const afterDirectory = worktreeSourcesAt(root, ["a.txt", "src", "wide.txt"]);
    expect(afterDirectory && Object.fromEntries(afterDirectory)).toEqual({ "a.txt": "alpha\n", src: null, "wide.txt": "é — ✓\n" });
    expect(worktreeSourcesAt(root, ["binary.bin", "a.txt"])?.get("a.txt")).toBe("alpha\n");
  });

  it("answers an empty map for no paths, and undefined for a ref that names no commit", () => {
    const root = worktreeClone();

    expect(worktreeSourcesAt(root, [])?.size).toBe(0);
    expect(worktreeSourcesAt(root, ["a.txt"], "v9")).toBeUndefined();
  });

  it("answers undefined for a path holding a newline, rather than read the paths after it as another's", () => {
    const root = worktreeClone();

    expect(worktreeSourcesAt(root, ["x\na.txt", "a.txt"])).toBeUndefined();
    expect(worktreeSourcesAt(root, ["a.txt"])?.get("a.txt")).toBe("alpha\n");
  });
});

const SECRETS = [".forge/secrets/generated.json", ".forge/secrets/provided.json"];

function secretsRepo(options: { ignore?: string; track?: readonly string[] } = {}): string {
  const root = fixtureRoot({ ".forge/secrets/provided.json": "{}\n" });
  gitWorkTree(root, options);
  return root;
}

describe("worktreeTracked()", () => {
  it("lists a tracked file under the pathspec, relative to cwd", () => {
    expect(worktreeTracked(secretsRepo({ track: [".forge/secrets/provided.json"] }), ".forge/secrets")).toEqual({
      kind: "listed",
      paths: [".forge/secrets/provided.json"],
    });
  });

  it("lists nothing when the file under the pathspec is untracked", () => {
    expect(worktreeTracked(secretsRepo(), ".forge/secrets")).toEqual({ kind: "listed", paths: [] });
  });

  it("answers outside where no `.git` sits at or above cwd", () => {
    expect(worktreeTracked(fixtureRoot({ ".forge/secrets/provided.json": "{}\n" }), ".forge/secrets")).toEqual({ kind: "outside" });
  });

  it("answers failed, never outside, where git cannot run inside a work tree", () => {
    const root = secretsRepo({ track: [".forge/secrets/provided.json"] });
    expect(withGitEnv({ PATH: fixtureRoot() }, () => worktreeTracked(root, ".forge/secrets")).kind).toBe("failed");
  });

  it("answers failed, naming git's reason, when the index is corrupt", () => {
    const root = secretsRepo({ track: [".forge/secrets/provided.json"] });
    writeFileSync(join(root, ".git", "index"), "garbage");
    const listing = worktreeTracked(root, ".forge/secrets");

    expect(listing).toEqual({ kind: "failed", reason: "fatal: .git/index: index file smaller than expected" });
  });
});

describe("worktreeUnignored()", () => {
  it("answers no candidate when `.forge/` is ignored", () => {
    expect(worktreeUnignored(secretsRepo({ ignore: ".forge/\n" }), SECRETS)).toEqual([]);
  });

  it("answers every candidate, in input order, existing or not, when no rule matches", () => {
    expect(worktreeUnignored(secretsRepo({ ignore: "node_modules/\n" }), SECRETS)).toEqual(SECRETS);
  });

  it("answers only the candidate no rule matches", () => {
    expect(worktreeUnignored(secretsRepo({ ignore: ".forge/secrets/generated.json\n" }), SECRETS)).toEqual([".forge/secrets/provided.json"]);
  });

  it("judges a tracked file by its ignore rule alone, so a tracked file under `.forge/` is not reported", () => {
    expect(worktreeUnignored(secretsRepo({ ignore: ".forge/\n", track: [".forge/secrets/provided.json"] }), SECRETS)).toEqual([]);
  });

  it("matches an app in a subdirectory against a `.forge/` rule at the repository root", () => {
    const root = fixtureRoot({ "apps/web/.forge/secrets/provided.json": "{}\n" });
    gitWorkTree(root, { ignore: ".forge/\n" });
    expect(worktreeUnignored(join(root, "apps/web"), SECRETS)).toEqual([]);
  });

  it("answers undefined outside a work tree", () => {
    expect(worktreeUnignored(fixtureRoot(), SECRETS)).toBeUndefined();
  });

  it("answers undefined where git cannot run", () => {
    const root = secretsRepo({ ignore: ".forge/\n" });
    expect(withGitEnv({ PATH: fixtureRoot() }, () => worktreeUnignored(root, SECRETS))).toBeUndefined();
  });
});

describe("worktreeGitEnv()", () => {
  it("drops git's repository-location variables and keeps the rest of the environment", () => {
    const location = [
      "GIT_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_PREFIX",
      "GIT_OBJECT_DIRECTORY",
      "GIT_ALTERNATE_OBJECT_DIRECTORIES",
      "GIT_COMMON_DIR",
    ];
    const env = withGitEnv(Object.fromEntries(location.map((name) => [name, "/elsewhere"])), worktreeGitEnv);

    expect(location.filter((name) => env[name] !== undefined)).toEqual([]);
    expect(env.PATH).toBe(process.env.PATH);
  });
});

describe("under a hook's GIT_DIR and GIT_INDEX_FILE", () => {
  it("answers for the cwd's repository and leaves the named one untouched", () => {
    const root = worktreeClone();
    const other = worktreeRoot({ "z.txt": "zeta\n" });
    writeFileSync(join(root, "new.txt"), "new\n");
    const otherIndex = readFileSync(join(other, ".git/index"));
    const otherTree = headTree(other);
    const hooked = { GIT_DIR: join(other, ".git"), GIT_INDEX_FILE: join(other, ".git/index") };

    const [hash, changes] = withGitEnv(hooked, () => [worktreeHash(root), worktreeChanges(root)] as const);

    expect(changes).toEqual(["new.txt"]);
    expect(hash).toBe(worktreeHash(root));
    expect(hash).not.toBe(otherTree);
    expect(readFileSync(join(other, ".git/index")).equals(otherIndex)).toBe(true);
    expect(headTree(other)).toBe(otherTree);
    expect(porcelainStatus(other)).toBe("");
  });

  it("lists the cwd's files rather than the named repository's", () => {
    const root = worktreeClone();
    const other = worktreeRoot({ "z.txt": "zeta\n" });
    const hooked = { GIT_DIR: join(other, ".git"), GIT_INDEX_FILE: join(other, ".git/index") };

    expect(withGitEnv(hooked, () => worktreeFiles(root))).toEqual([".gitignore", "a.txt", "src/b.txt"]);
  });
  it("judges tracked and ignored files by the cwd's repository rather than the named one", () => {
    const root = secretsRepo({ ignore: "node_modules/\n", track: [".forge/secrets/provided.json"] });
    const other = worktreeRoot({ ".gitignore": ".forge/\n", "z.txt": "zeta\n" });
    const hooked = { GIT_DIR: join(other, ".git"), GIT_INDEX_FILE: join(other, ".git/index") };

    expect(withGitEnv(hooked, () => [worktreeTracked(root, ".forge/secrets"), worktreeUnignored(root, SECRETS)])).toEqual([
      { kind: "listed", paths: [".forge/secrets/provided.json"] },
      SECRETS,
    ]);
  });
});

describe("worktreeChangeTimes()", () => {
  it.each<[string, boolean, (root: string) => void]>([
    ["nothing", false, () => {}],
    ["an ignored file rewritten in place", false, (root) => writeFileSync(join(root, "ignored.log"), "new")],
    ["a nested file rewritten with its own text", true, (root) => writeFileSync(join(root, "src/b.txt"), "beta\n")],
    ["a file above the folder it is asked from", true, (root) => writeFileSync(join(root, "a.txt"), "alpha\n")],
    ["a file added to a nested folder and removed", true, (root) => [writeFileSync(join(root, "src/c"), ""), rmSync(join(root, "src/c"))]],
    ["a file added at the top and removed", true, (root) => [writeFileSync(join(root, "c"), ""), rmSync(join(root, "c"))]],
  ])("after %s, differs: %p", async (_name, differs, change) => {
    const root = worktreeClone();
    writeFileSync(join(root, "ignored.log"), "old");
    const before = worktreeChangeTimes(join(root, "src"));
    // A change time moves only as often as the kernel's clock ticks.
    await new Promise((settle) => setTimeout(settle, 20));
    change(root);
    expect(worktreeChangeTimes(join(root, "src")) !== before).toBe(differs);
  });
});
