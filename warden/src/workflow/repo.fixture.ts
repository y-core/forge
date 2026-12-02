import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A work tree with a local origin, bare unless asked for the host's checkout, main pushed to it, and `dev` at `origin/main`, for the workflow specs. */
export interface FixtureRepo {
  readonly cwd: string;
  readonly origin: string;
  /** The fixture's temp directory, holding `work`, `origin/work` and anything a spec adds beside them. */
  readonly top: string;
  /** `top`: with the default bare origin named `work`, the work tree is that origin's clone under this work root, as the workspace makes it. */
  readonly workRoot: string;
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
  /** `bare` (the default) is `origin/work`; `host` is a non-bare checkout of main under `receive.denyCurrentBranch updateInstead`. */
  readonly origin?: "bare" | "host";
}

function run(dir: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function committerAt(dir: string): (file: string, body: string, message?: string) => string {
  return (file, body, message = `edit ${file}`) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
    run(dir, "add", file);
    run(dir, "commit", "--quiet", "-m", message);
    return run(dir, "rev-parse", "HEAD");
  };
}

function withIdentity(dir: string): Pick<FixtureRepo, "git" | "commit"> & { readonly cwd: string } {
  for (const [key, value] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
  ])
    run(dir, "config", key ?? "", value ?? "");
  return { cwd: dir, git: (...args) => run(dir, ...args), commit: committerAt(dir) };
}

/** Creates a repository whose main holds base.txt and lib/base.txt and is pushed to a local origin. */
export function fixtureRepo(options: FixtureOptions = {}): FixtureRepo {
  const top = mkdtempSync(join(tmpdir(), "forge-workflow-repo-"));
  const origin = join(top, "origin", "work");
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
  const repo: FixtureRepo = {
    cwd,
    origin: options.origin === "host" ? host : origin,
    top,
    workRoot: top,
    logDir: join(top, "logs"),
    git: (...args) => run(cwd, ...args),
    commit: committerAt(cwd),
    worktree: (dir) => ({ cwd: dir, git: (...args) => run(dir, ...args), commit: committerAt(dir) }),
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
  run(cwd, "update-ref", "refs/heads/dev", "refs/remotes/origin/main");
  return repo;
}

/** A host checkout at `<top>/src/<name>` whose origin is another machine, and the work root a workspace spec clones it under; the clone gets `dev` when the workspace makes it. */
export interface HostFixture {
  /** The fixture's temp directory, holding only `src` and, once a clone is made, `home`. */
  readonly top: string;
  readonly host: string;
  /** `<top>/home/work`, which the fixture does not create. */
  readonly workRoot: string;
  /** Where the workspace command puts the clone: `<workRoot>/<name>`. */
  readonly clone: string;
  /** `git` in the host checkout. */
  git(...args: string[]): string;
  /** Commits `file` on the host's main. */
  commit(file: string, body: string, message?: string): string;
  /** Gives the repository at `dir` the test identity, and binds `git` and `commit` to it. */
  bind(dir: string): Pick<FixtureRepo, "git" | "commit"> & { readonly cwd: string };
  remove(): void;
}

/** How the host checkout is made. */
export interface HostFixtureOptions {
  /** The host's directory name; defaults to `forge`. */
  readonly name?: string;
  /** The host's `receive.denyCurrentBranch`; unset by default. */
  readonly updateInstead?: "updateInstead" | "refuse";
}

/** Creates a host checkout of main holding base.txt and lib/base.txt, with an origin on another machine and no clone yet. */
export function hostFixture(options: HostFixtureOptions = {}): HostFixture {
  const name = options.name ?? "forge";
  const top = mkdtempSync(join(tmpdir(), "forge-workflow-repo-host-"));
  const host = join(top, "src", name);
  const workRoot = join(top, "home", "work");
  mkdirSync(join(top, "src"));
  run(top, "init", "--quiet", "--initial-branch=main", host);
  const bound = withIdentity(host);
  run(host, "remote", "add", "origin", `https://example.invalid/${name}.git`);
  bound.commit("base.txt", "base\n", "base");
  bound.commit("lib/base.txt", "base\n", "lib");
  if (options.updateInstead !== undefined) run(host, "config", "receive.denyCurrentBranch", options.updateInstead);
  return {
    top,
    host,
    workRoot,
    clone: join(workRoot, name),
    git: bound.git,
    commit: bound.commit,
    bind: withIdentity,
    remove: () => rmSync(top, { recursive: true, force: true }),
  };
}
