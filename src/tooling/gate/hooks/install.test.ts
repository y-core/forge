import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { worktreeGitEnv } from "../../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../../cli/worktree.fixture";

const script = join(import.meta.dir, "install.sh");
const shipped = readFileSync(join(import.meta.dir, "pre-push.sh"), "utf-8");
const template = worktreeFixture({ "package.json": `${JSON.stringify({ name: "app", scripts: { "verify:push": "forge verify" } })}\n` });
const roots = [template];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-hook-install-"));
  roots.push(root);
  return root;
}

function repo(): string {
  const root = cloneWorktree(template);
  roots.push(root);
  return root;
}

function host(path = process.env.PATH) {
  // A home of its own, so no run reads or writes the real git config.
  const home = scratch();
  const env = { ...worktreeGitEnv(), HOME: home, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: undefined, PATH: path };
  const run = (cwd: string, command: string, args: string[]) => {
    const ran = spawnSync(command, args, { cwd, encoding: "utf-8", env });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  return {
    home,
    git: (cwd: string, ...args: string[]) => run(cwd, "git", args),
    install: (cwd: string, ...args: string[]) => run(cwd, "sh", [script, ...args]),
  };
}

const copyIn = (root: string): string => join(root, ".git", "forge-pre-push.sh");
const configOf = (root: string): string => readFileSync(join(root, ".git", "config"), "utf-8");

describe("install.sh", () => {
  it("installs the hook in the current repository, which then refuses an unproven push to main and leaves another branch alone", () => {
    const { git, install } = host();
    const root = repo();
    const remote = scratch();
    git(remote, "init", "-q", "--bare");

    const installed = install(root);
    expect(installed.code).toBe(0);
    expect(installed.stdout).toContain("refuses an unproven push to main, to production or of a version tag");
    expect(readFileSync(copyIn(root), "utf-8")).toBe(shipped);

    const refused = git(root, "push", remote, "HEAD:refs/heads/main");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("push of main refused");
    expect(git(root, "push", remote, "HEAD:refs/heads/topic").code).toBe(0);
  });

  it("changes no file on a second run", () => {
    const { install } = host();
    const root = repo();
    install(root);
    const files = [copyIn(root), join(root, ".git", "config")];
    const before = files.map((file) => [statSync(file).mtimeMs, readFileSync(file, "utf-8")]);

    const again = install(root);

    expect(again.code).toBe(0);
    expect(files.map((file) => [statSync(file).mtimeMs, readFileSync(file, "utf-8")])).toEqual(before);
  });

  it("replaces an outdated copy and an outdated setting", () => {
    const { git, install } = host();
    const root = repo();
    install(root);
    writeFileSync(copyIn(root), "exit 0\n");
    git(root, "config", "hook.forge-production.command", "true");

    expect(install(root).code).toBe(0);
    expect(readFileSync(copyIn(root), "utf-8")).toBe(shipped);
    expect(git(root, "config", "--get-all", "hook.forge-production.command").stdout).toBe(
      'sh "$(git rev-parse --git-common-dir)/forge-pre-push.sh"\n',
    );
  });

  it("writes nothing outside the repository", () => {
    const { home, install } = host();
    const [root, other] = [repo(), repo()];
    const before = readdirSync(other, { recursive: true });

    expect(install(root).code).toBe(0);
    expect([readdirSync(home), existsSync(copyIn(other)), readdirSync(other, { recursive: true })]).toEqual([[], false, before]);
    expect(configOf(other)).not.toContain("forge-production");
  });

  it("guards a push from a linked work tree of the repository", () => {
    const { git, install } = host();
    const root = repo();
    const linked = join(scratch(), "linked");
    const remote = scratch();
    git(remote, "init", "-q", "--bare");
    expect(git(root, "worktree", "add", "-q", "--detach", linked).code).toBe(0);

    expect(install(linked).code).toBe(0);
    expect(readFileSync(copyIn(root), "utf-8")).toBe(shipped);
    expect(git(linked, "push", remote, "HEAD:refs/heads/production").stderr).toContain("push of production refused");
  });

  it("installs in each repository named, one with a space in its path", () => {
    const { git, install } = host();
    const spaced = join(scratch(), "an app");
    mkdirSync(spaced);
    git(spaced, "init", "-q");
    const named = [repo(), spaced];

    expect(install(scratch(), ...named).code).toBe(0);
    for (const root of named) expect(git(root, "hook", "list", "pre-push").stdout).toContain("forge-production");
  });

  it("installs nothing when one of the directories named is not a git checkout, and passes on git's own reason", () => {
    const { install } = host();
    const root = repo();
    const before = configOf(root);

    const refused = install(root, root, scratch());

    expect([refused.code, existsSync(copyIn(root)), configOf(root)]).toEqual([1, false, before]);
    expect(refused.stderr).toContain("so nothing was installed.");
    expect(refused.stderr).toContain("not a git repository");
  });

  it("installs nothing where git cannot list hooks", () => {
    const bin = scratch();
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = hook ] && exit 129; done\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const { install } = host(`${bin}:${process.env.PATH}`);
    const root = repo();
    const before = configOf(root);

    const refused = install(root);

    expect([refused.code, existsSync(copyIn(root)), configOf(root)]).toEqual([1, false, before]);
    expect(refused.stderr).toContain("Upgrade git.");
  });

  it("installs nothing when the config of one repository named turns the hook off", () => {
    const { git, install } = host();
    const [first, off] = [repo(), repo()];
    git(off, "config", "hook.forge-production.enabled", "false");
    const before = [configOf(first), configOf(off)];

    const refused = install(first, first, off);

    expect([refused.code, existsSync(copyIn(first))]).toEqual([1, false]);
    expect([configOf(first), configOf(off)]).toEqual(before);
    expect(refused.stderr).toContain("Remove hook.forge-production.enabled.");
  });
});
