import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A work tree with a local origin, bare unless asked for the host's checkout, and main pushed to it, for the workflow specs. */
export interface FixtureRepo {
  readonly cwd: string;
  readonly origin: string;
  /** The fixture's temp directory, holding `work`, `origin.git` and anything a spec adds beside them. */
  readonly top: string;
  /** Inside the fixture, so a check log goes when the fixture does. */
  readonly logDir: string;
  git(...args: string[]): string;
  commit(file: string, body: string, message?: string): string;
  /** `git` and `commit` bound to the worktree at `dir`. */
  worktree(dir: string): Pick<FixtureRepo, "git" | "commit"> & { readonly cwd: string };
  remove(): void;
}

/** Which local origin the fixture pushes to. */
export interface FixtureOptions {
  /** `bare` (the default) is `origin.git`; `host` is a non-bare checkout of main under `receive.denyCurrentBranch updateInstead`. */
  readonly origin?: "bare" | "host";
}

function run(dir: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Creates a repository whose main holds base.txt and lib/base.txt and is pushed to a local origin. */
export function fixtureRepo(options: FixtureOptions = {}): FixtureRepo {
  const top = mkdtempSync(join(tmpdir(), "forge-workflow-repo-"));
  const origin = join(top, "origin.git");
  const host = join(top, "host");
  const cwd = join(top, "work");
  run(top, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  run(top, "init", "--quiet", "--initial-branch=main", cwd);
  for (const [key, value] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
  ])
    run(cwd, "config", key ?? "", value ?? "");
  run(cwd, "remote", "add", "origin", origin);
  const committer =
    (dir: string) =>
    (file: string, body: string, message = `edit ${file}`): string => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
      run(dir, "add", file);
      run(dir, "commit", "--quiet", "-m", message);
      return run(dir, "rev-parse", "HEAD");
    };
  const repo: FixtureRepo = {
    cwd,
    origin: options.origin === "host" ? host : origin,
    top,
    logDir: join(top, "logs"),
    git: (...args) => run(cwd, ...args),
    commit: committer(cwd),
    worktree: (dir) => ({ cwd: dir, git: (...args) => run(dir, ...args), commit: committer(dir) }),
    remove: () => rmSync(top, { recursive: true, force: true }),
  };
  repo.commit("base.txt", "base\n", "base");
  repo.commit("lib/base.txt", "base\n", "lib");
  run(cwd, "push", "--quiet", "origin", "main");
  if (options.origin === "host") {
    run(top, "clone", "--quiet", origin, host);
    run(host, "config", "receive.denyCurrentBranch", "updateInstead");
    run(cwd, "remote", "set-url", "origin", host);
    run(cwd, "fetch", "--quiet", "origin");
  }
  return repo;
}
