import { afterAll, describe, expect, it } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

import { err } from "../../../src/result/result";
import type { WorkflowEnv } from "./git";
import { handoff } from "./handoff";
import { integrate } from "./integrate";
import { clean, PUSH_ARGV, push, type PushOptions, pushStatus, realign, realignDev } from "./push";
import { type FixtureOptions, type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { parseScope, recordScope } from "./scope";
import { handoffScript, pushScript } from "./script";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(options?: FixtureOptions): FixtureRepo {
  const made = fixtureRepo(options);
  repos.push(made);
  return made;
}

type Task = { id: string; tip: string };

function reviewed(fixture: FixtureRepo, id: string, text: string): Task {
  const scope = parseScope(fixture.cwd, text);
  if (!scope.ok) throw new Error(scope.error);
  const recorded = recordScope(fixture.cwd, id, scope.data);
  if (!recorded.ok) throw new Error(recorded.error);
  return { id, tip: recorded.data.tip };
}

const envOf = (fixture: FixtureRepo, cwd = fixture.cwd): WorkflowEnv => ({
  cwd,
  check: ["true"],
  log: () => {},
  logDir: fixture.logDir,
  checkTmp: fixture.top,
});

/** The sha `name` resolves to, or "" when it names nothing. */
const ref = (fixture: FixtureRepo, name: string): string => {
  const read = spawnSync("git", ["rev-parse", "--verify", "--quiet", name], { cwd: fixture.cwd, encoding: "utf-8" });
  return read.status === 0 ? read.stdout.trim() : "";
};

const show = (fixture: FixtureRepo, rev: string, path: string): string => fixture.git("show", `${rev}:${path}`);

/** Cuts `task/<id>` from dev in its own worktree and commits each file on it. */
function cut(fixture: FixtureRepo, id: string, files: Readonly<Record<string, string>>): void {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "dev");
  const t = fixture.worktree(wt);
  for (const [file, body] of Object.entries(files)) t.commit(file, body, `Change ${file}`);
}

/** Records `task/<id>`'s scope from `base` and lands it on dev with the subject `Add <id>`. */
function land(fixture: FixtureRepo, id: string, base = "dev"): Task {
  const task = reviewed(fixture, id, `${base}..task/${id}`);
  const done = integrate(envOf(fixture), { task, subject: `Add ${id}` });
  if (!done.ok) throw new Error(done.error);
  return task;
}

/** Commits `file` straight onto dev, as no integration would. */
function onDev(fixture: FixtureRepo, file: string, body: string): string {
  const wt = join(fixture.top, "work.dev-edit");
  fixture.git("worktree", "add", "--quiet", "--detach", wt, "dev");
  const sha = fixture.worktree(wt).commit(file, body, `Edit ${file}`);
  fixture.git("update-ref", "refs/heads/dev", sha);
  fixture.git("worktree", "remove", "--force", wt);
  return sha;
}

/** Pushes a commit of `file` onto origin/main from a throwaway worktree, as another session's hotfix or the user would. */
function onUpstream(fixture: FixtureRepo, file: string, body: string): string {
  const wt = join(fixture.top, "work.upstream-edit");
  fixture.git("worktree", "add", "--quiet", "--detach", wt, "origin/main");
  const sha = fixture.worktree(wt).commit(file, body, `Upstream ${file}`);
  fixture.git("push", "--quiet", "origin", `${sha}:refs/heads/main`);
  fixture.git("worktree", "remove", "--force", wt);
  return sha;
}

/** Detaches the clone's main worktree, as the workspace leaves it, lands task a on dev, and records the integrated review p over it. */
function promotion(fixture: FixtureRepo): { x: string; a: Task; p: Task } {
  fixture.git("switch", "--quiet", "--detach");
  cut(fixture, "a", { "lib/a.txt": "a\n" });
  const a = land(fixture, "a");
  const x = ref(fixture, "dev");
  return { x, a, p: reviewed(fixture, "p", "origin/main..dev") };
}

const promote = (fixture: FixtureRepo, x: string, p: Task): PushOptions => ({
  x,
  subject: "Promote a",
  checked: x,
  integrated: p,
  tmp: fixture.top,
});

/** Cuts `task/<id>` from origin/main in its own worktree with one commit, and records its scope. */
function hotfix(fixture: FixtureRepo, id: string, file: string, body: string): { wt: string; t: ReturnType<FixtureRepo["worktree"]>; task: Task } {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "origin/main");
  const t = fixture.worktree(wt);
  t.commit(file, body, `Fix ${id}`);
  return { wt, t, task: reviewed(fixture, id, `origin/main..task/${id}`) };
}

const hotfixOf = (fixture: FixtureRepo, task: Task): PushOptions => ({
  x: task.tip,
  subject: `Fix ${task.id}`,
  checked: task.tip,
  reviewed: [task],
  hotfix: true,
  tmp: fixture.top,
});

const remoteMain = (fixture: FixtureRepo): string => fixture.git("ls-remote", "origin", "refs/heads/main").split("\t")[0] ?? "";

/** Origin's main, local main and dev, which a refused push leaves as they were. */
const refsNow = (fixture: FixtureRepo): string[] => [remoteMain(fixture), ref(fixture, "main"), ref(fixture, "dev")];

const refused = (result: { ok: true } | { ok: false; error: string }): string => (result.ok ? "pushed" : result.error);

const hostGit = (host: string, ...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: host, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.replace(/\n$/, "");
};

/** Settles once the child has exited and been reaped, so its pid reads as gone. */
const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.on("close", () => resolve());
  });

const lockFile = (fixture: FixtureRepo): string => join(fixture.cwd, ".git", "forge-main.lock");

const stashCount = (fixture: FixtureRepo): number =>
  fixture
    .git("stash", "list")
    .split("\n")
    .filter((line) => line !== "").length;

const worktreeList = (fixture: FixtureRepo): string[] =>
  fixture
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));

const stashItemOf = (report: { items: readonly { item: string }[] }): unknown => report.items.find((entry) => entry.item === "stash");

/** The fixture's own directory as the temp root, so a clean never sweeps the system temp. */
const ownTmp = (fixture: FixtureRepo): { tmp: string } => ({ tmp: dirname(fixture.cwd) });

/** Commits task a on its own branch from main and fast-forwards main to it, recording its scope. */
function oneTask(fixture: FixtureRepo): { x: string; task: Task } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/a.txt", "a\n", "Start a");
  const x = fixture.commit("lib/a.txt", "a done\n", "Finish a");
  fixture.git("switch", "--quiet", "main");
  fixture.git("merge", "--quiet", "--ff-only", "task/a");
  return { x, task: reviewed(fixture, "a", "origin/main..task/a") };
}

/** Stacks `task/a` then `task/b` on main, both editing one file, and fast-forwards main to `task/b`. */
function stackedTasks(fixture: FixtureRepo): { x: string; tasks: Task[] } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/shared.txt", "a\n", "Add a");
  const a = reviewed(fixture, "a", "origin/main..task/a");
  fixture.git("switch", "--quiet", "-c", "task/b");
  const x = fixture.commit("lib/shared.txt", "a and b\n", "Add b");
  const b = reviewed(fixture, "b", "task/a..task/b");
  fixture.git("switch", "--quiet", "main");
  fixture.git("merge", "--quiet", "--ff-only", "task/b");
  return { x, tasks: [a, b] };
}

describe("push(): a promotion of dev", () => {
  it("pushes X's tree as one commit on origin/main with exactly `git push origin main`, leaves dev at it, and cleans the promoted ids and the review", () => {
    expect(PUSH_ARGV).toEqual(["push", "origin", "main"]);
    const fixture = repo();
    const upstream = ref(fixture, "origin/main");
    const { x, p } = promotion(fixture);
    const result = push(envOf(fixture), promote(fixture, x, p));
    if (!result.ok) throw new Error(result.error);

    const { s } = result.data;
    expect([result.data.mode, remoteMain(fixture), ref(fixture, "main"), ref(fixture, `${s}^`)]).toEqual(["promotion", s, s, upstream]);
    expect(ref(fixture, `${s}^{tree}`)).toBe(ref(fixture, `${x}^{tree}`));
    expect(fixture.git("log", "-1", "--format=%B", s)).toBe("Promote a");
    expect([result.data.dev, ref(fixture, "dev")]).toEqual([s, s]);
    expect(fixture.git("for-each-ref", "refs/review", "refs/integrated", "refs/heads/task")).toBe("");
    expect(result.data.clean.items.find((entry) => entry.item === "dev")).toEqual({
      item: "dev",
      state: "ok",
      detail: "descends from origin/main",
    });
    expect(result.data.clean.green).toBe(true);
  });

  it("replays dev's commits above X onto the pushed commit with dev's tree unchanged, remaps their integrated refs, and keeps their review refs", () => {
    const fixture = repo();
    const { x, p } = promotion(fixture);
    cut(fixture, "b", { "lib/b.txt": "b\n" });
    const b = land(fixture, "b");
    const before = ref(fixture, "dev");
    const result = push(envOf(fixture), promote(fixture, x, p));
    if (!result.ok) throw new Error(result.error);

    const { s } = result.data;
    expect([ref(fixture, "dev"), ref(fixture, "dev~1")]).toEqual([result.data.dev, s]);
    expect(ref(fixture, "dev^{tree}")).toBe(ref(fixture, `${before}^{tree}`));
    expect(fixture.git("log", "--format=%s", "origin/main..dev")).toBe("Add b");
    expect(ref(fixture, "refs/integrated/b")).toBe(result.data.dev);
    expect([ref(fixture, "refs/integrated/a"), ref(fixture, "refs/review/a"), ref(fixture, "refs/review/p")]).toEqual(["", "", ""]);
    expect(ref(fixture, "refs/review/b")).toBe(b.tip);
    expect(existsSync(join(fixture.cwd, ".git", "forge-review", "b.scope"))).toBe(true);
  });

  it("refuses without an integrated review, with one that does not cover X, with --checked missing or not X, with --reviewed, and off dev", () => {
    const fixture = repo();
    const { x, a, p } = promotion(fixture);
    const env = envOf(fixture);
    const x8 = x.slice(0, 8);
    const upstream = ref(fixture, "origin/main");
    const before = refsNow(fixture);

    expect(refused(push(env, { x, subject: "Promote a", checked: x, tmp: fixture.top }))).toBe(
      `not pushed — a promotion needs its integrated review — hand off a "Promote dev to main" task with scope origin/main..${x} and --integrated, then rerun with --integrated <id>=${x}`,
    );
    expect(refused(push(env, { ...promote(fixture, x, p), checked: "" }))).toBe(
      `not pushed — send \`bun run verify\` on ${x} to cc-tester, then rerun with --checked ${x}`,
    );
    expect(refused(push(env, { ...promote(fixture, x, p), checked: upstream }))).toBe(
      `not pushed — --checked names ${upstream}, but the candidate is ${x} — the full gate must run on it`,
    );
    expect(refused(push(env, { ...promote(fixture, x, p), reviewed: [a] }))).toBe(
      "not pushed — a promotion reads its tasks from refs/integrated, so --reviewed belongs to a hotfix",
    );
    const withPaths = reviewed(fixture, "q", "origin/main..dev -- lib");
    expect(refused(push(env, promote(fixture, x, withPaths)))).toBe(
      `not pushed — the integrated review does not cover this promotion — q's scope names paths, but an integrated review covers origin/main..${x8} whole`,
    );
    const lone = fixture.git("commit-tree", `${x}^{tree}`, "-p", "origin/main", "-m", "Lone");
    expect(refused(push(env, promote(fixture, lone, p)))).toBe(
      `not pushed — ${lone.slice(0, 8)} is not dev or an ancestor of it — a promotion carries what dev holds`,
    );

    cut(fixture, "b", { "lib/b.txt": "b\n" });
    land(fixture, "b");
    const y = ref(fixture, "dev");
    const y8 = y.slice(0, 8);
    expect(refused(push(env, promote(fixture, y, { id: "p", tip: y })))).toStartWith(
      `not pushed — the integrated review does not cover this promotion — p: the reviewed tip ${y} is not the recorded tip ${x8}`,
    );
    expect(refused(push(env, promote(fixture, y, p)))).toBe(
      `not pushed — the integrated review does not cover this promotion — p reviewed ${upstream.slice(0, 8)}..${x8}, not origin/main..${y8} (${upstream.slice(0, 8)}..${y8}) — hand it off again with that scope`,
    );
    fixture.git("update-ref", "refs/review/p", y);
    expect(refused(push(env, promote(fixture, x, p)))).toBe(
      `not pushed — the integrated review does not cover this promotion — p: refs/review/p does not point at the reviewed tip ${x8} — hand it off again`,
    );
    expect(refsNow(fixture)).toEqual([before[0], before[1], y]);
  });

  it("refuses an uncovered file on dev, and allows a file two tasks combined only with a valid integrated review", () => {
    const fixture = repo();
    fixture.commit("lib/shared.txt", "1\n2\n3\n4\n5\n", "Shared");
    fixture.git("push", "--quiet", "origin", "main");
    fixture.git("update-ref", "refs/heads/dev", "main");
    fixture.git("switch", "--quiet", "--detach");
    const base = ref(fixture, "dev");
    cut(fixture, "a", { "lib/shared.txt": "1a\n2\n3\n4\n5\n" });
    cut(fixture, "b", { "lib/shared.txt": "1\n2\n3\n4\n5b\n" });
    land(fixture, "a");
    land(fixture, "b", base);
    const x = ref(fixture, "dev");
    expect(show(fixture, x, "lib/shared.txt")).toBe("1a\n2\n3\n4\n5b");

    const status = pushStatus(envOf(fixture), {});
    if (!status.ok) throw new Error(status.error);
    expect(status.data).toMatchObject({ mode: "promotion", x, overlap: ["lib/shared.txt"], waiting: [] });
    expect(status.data.tasks.map((task) => `${task.id} ${task.subject}`)).toEqual(["a Add a", "b Add b"]);
    expect(status.data.coverage.files).toEqual([{ path: "lib/shared.txt", state: "stale", tasks: ["a", "b"] }]);
    expect(refused(push(envOf(fixture), { x, subject: "Promote a", checked: x, tmp: fixture.top }))).toStartWith(
      "not pushed — a promotion needs its integrated review",
    );
    const p = reviewed(fixture, "p", "origin/main..dev");
    const pushed = push(envOf(fixture), promote(fixture, x, p));
    if (!pushed.ok) throw new Error(pushed.error);
    expect(show(fixture, "origin/main", "lib/shared.txt")).toBe("1a\n2\n3\n4\n5b");

    onDev(fixture, "lib/stray.txt", "nobody reviewed this\n");
    const stray = ref(fixture, "dev");
    const q = reviewed(fixture, "q", "origin/main..dev");
    const before = refsNow(fixture);
    expect(refused(push(envOf(fixture), promote(fixture, stray, q)))).toBe("not pushed — no reviewed scope covers lib/stray.txt");
    expect(refsNow(fixture)).toEqual(before);
  });

  it("refuses while main or dev is checked out in a worktree, and while local main holds commits X lacks", () => {
    const fixture = repo();
    cut(fixture, "a", { "lib/a.txt": "a\n" });
    land(fixture, "a");
    const x = ref(fixture, "dev");
    const p = reviewed(fixture, "p", "origin/main..dev");
    const env = envOf(fixture);
    expect(push(env, promote(fixture, x, p))).toEqual(
      err(
        `main is checked out at ${fixture.cwd}, so moving it would change that worktree's files — run \`git -C ${fixture.cwd} switch --detach\` there first`,
      ),
    );
    fixture.git("switch", "--quiet", "dev");
    expect(push(env, promote(fixture, x, p))).toEqual(
      err(
        `dev is checked out at ${fixture.cwd}, so moving it would change that worktree's files — run \`git -C ${fixture.cwd} switch --detach\` there first`,
      ),
    );
    fixture.git("switch", "--quiet", "--detach");
    const extra = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Only on main");
    fixture.git("update-ref", "refs/heads/main", extra);
    expect(push(env, promote(fixture, x, p))).toEqual(
      err(`local main ${extra.slice(0, 8)} holds commits ${x.slice(0, 8)} does not, and pushing ${x.slice(0, 8)} would drop them`),
    );
    expect([remoteMain(fixture), ref(fixture, "dev")]).toEqual([ref(fixture, "origin/main"), x]);
  });

  it("stops cleanly when origin/main moved past what the fetch saw, putting main back and leaving dev unchanged", () => {
    const fixture = repo();
    const { x, p } = promotion(fixture);
    cut(fixture, "b", { "lib/b.txt": "b\n" });
    land(fixture, "b");
    const dev = ref(fixture, "dev");
    const upstream = ref(fixture, "origin/main");
    fixture.git("push", "--quiet", "origin", "origin/main:refs/heads/keep");
    fixture.git("config", "remote.origin.fetch", "+refs/heads/keep:refs/remotes/origin/keep");
    const raced = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Raced");
    fixture.git("push", "--quiet", "origin", `${raced}:refs/heads/main`);

    expect(push(envOf(fixture), promote(fixture, x, p))).toEqual(
      err(
        `origin/main moved while the push ran, so nothing is pushed, main is back at ${upstream.slice(0, 8)} and dev is unchanged — run status again`,
      ),
    );
    expect([ref(fixture, "main"), ref(fixture, "dev"), remoteMain(fixture), ref(fixture, "refs/integrated/b")]).toEqual([
      upstream,
      dev,
      raced,
      dev,
    ]);
  });

  it("refuses readably once the wait on a live holder's lock is over, moving nothing, and lands once the holder is gone", async () => {
    const fixture = repo();
    const { x, p } = promotion(fixture);
    const path = lockFile(fixture);
    const holder = spawn("sleep", ["30"]);
    const pid = holder.pid ?? 0;
    const startedAt = Date.now();
    writeFileSync(path, `${JSON.stringify({ pid, host: hostname(), worktree: "elsewhere", startedAt })}\n`);
    const before = refsNow(fixture);
    try {
      expect(push(envOf(fixture), { ...promote(fixture, x, p), lockWaitMs: 300 })).toEqual(
        err(
          `not pushed — another push or integration holds ${path} (pid ${pid} in elsewhere since ${new Date(startedAt).toISOString()}) — main, dev and origin/main are unchanged; run it again once it finishes`,
        ),
      );
      expect(refsNow(fixture)).toEqual(before);
      expect(ref(fixture, "refs/review/p")).toBe(x);
    } finally {
      holder.kill();
      await exited(holder);
    }
    const lines: string[] = [];
    const landed = push({ ...envOf(fixture), log: (line) => lines.push(line) }, { ...promote(fixture, x, p), lockWaitMs: 0 });
    if (!landed.ok) throw new Error(landed.error);
    expect(remoteMain(fixture)).toBe(landed.data.s);
    expect(lines).toContain(`broke the stale lock ${path} (pid ${pid}, gone)`);
    expect(existsSync(path)).toBe(false);
  });

  it("waits on the lock while its holder finishes, then lands", async () => {
    const fixture = repo();
    const { x, p } = promotion(fixture);
    const path = lockFile(fixture);
    const holder = spawn("sh", ["-c", `sleep 0.4; rm -f '${path}'`]);
    writeFileSync(path, `${JSON.stringify({ pid: holder.pid, host: hostname(), worktree: "elsewhere", startedAt: Date.now() })}\n`);
    const landed = push(envOf(fixture), { ...promote(fixture, x, p), lockWaitMs: 5000 });
    await exited(holder);
    if (!landed.ok) throw new Error(landed.error);
    expect(remoteMain(fixture)).toBe(landed.data.s);
    expect(existsSync(path)).toBe(false);
  });

  const NOT_LOCAL =
    "not pushed — origin is not a local directory: https://example.com/forge.git names another machine. The push script pushes only to a local origin, the host repo; publishing beyond it is the user's step on the host";

  const remotes: { name: string; configure: (fixture: FixtureRepo) => void }[] = [
    { name: "an https origin", configure: (fixture) => fixture.git("remote", "set-url", "origin", "https://example.com/forge.git") },
    {
      name: "a local url with an https pushurl",
      configure: (fixture) => fixture.git("config", "remote.origin.pushurl", "https://example.com/forge.git"),
    },
  ];

  for (const { name, configure } of remotes) {
    it(`refuses ${name} before fetching or checking, and moves nothing`, () => {
      const fixture = repo();
      const { x, p } = promotion(fixture);
      const bare = fixture.origin;
      const published = fixture.git("ls-remote", bare, "refs/heads/main");
      configure(fixture);
      expect(push({ ...envOf(fixture), check: ["false"] }, promote(fixture, x, p))).toEqual(err(NOT_LOCAL));
      expect([ref(fixture, "main"), ref(fixture, "dev"), ref(fixture, "refs/review/p"), fixture.git("ls-remote", bare, "refs/heads/main")]).toEqual(
        [ref(fixture, "origin/main"), x, x, published],
      );
    });
  }
});

describe("push(): a promotion to the host's checkout", () => {
  const dirt: { name: string; dirty: (host: string) => void; status: string }[] = [
    { name: "an unstaged change", dirty: () => {}, status: " M base.txt" },
    { name: "a staged change", dirty: (host) => hostGit(host, "add", "base.txt"), status: "M  base.txt" },
  ];

  for (const { name, dirty, status } of dirt) {
    it(`refuses a host with ${name} on main by naming it, restoring local main, leaving dev unchanged and the host's edit alone`, () => {
      const fixture = repo({ origin: "host" });
      const host = fixture.origin;
      const hostMain = hostGit(host, "rev-parse", "main");
      const { x, p } = promotion(fixture);
      cut(fixture, "b", { "lib/b.txt": "b\n" });
      land(fixture, "b");
      const before = refsNow(fixture);
      writeFileSync(join(host, "base.txt"), "host edit\n");
      dirty(host);
      expect(push(envOf(fixture), promote(fixture, x, p))).toEqual(
        err(
          `not pushed — the host has uncommitted changes on main; the user commits or stashes them on the host, and main is back at ${hostMain.slice(0, 8)} and dev is unchanged`,
        ),
      );
      expect({
        refs: refsNow(fixture),
        integrated: [ref(fixture, "refs/integrated/a"), ref(fixture, "refs/integrated/b")],
        hostMain: hostGit(host, "rev-parse", "main"),
        hostFile: readFileSync(join(host, "base.txt"), "utf-8"),
        hostStatus: hostGit(host, "status", "--porcelain"),
      }).toEqual({ refs: before, integrated: [x, before[2]], hostMain, hostFile: "host edit\n", hostStatus: status });
    });
  }

  it("lands on a clean host and updates its checked-out files", () => {
    const fixture = repo({ origin: "host" });
    const host = fixture.origin;
    const { x, p } = promotion(fixture);
    const result = push(envOf(fixture), promote(fixture, x, p));
    if (!result.ok) throw new Error(result.error);
    expect({
      hostMain: hostGit(host, "rev-parse", "main"),
      file: readFileSync(join(host, "lib/a.txt"), "utf-8"),
      status: hostGit(host, "status", "--porcelain"),
    }).toEqual({ hostMain: result.data.s, file: "a\n", status: "" });
  });
});

describe("push(): a hotfix", () => {
  it("pushes the hotfix's tree on origin/main, then replays dev onto it and remaps dev's integrated refs", () => {
    const fixture = repo();
    const upstream = ref(fixture, "origin/main");
    fixture.git("switch", "--quiet", "--detach");
    cut(fixture, "a", { "lib/a.txt": "a\n" });
    const a = land(fixture, "a");
    const { wt, task } = hotfix(fixture, "h", "base.txt", "fixed\n");
    const result = push(envOf(fixture), hotfixOf(fixture, task));
    if (!result.ok) throw new Error(result.error);

    const { s } = result.data;
    expect([result.data.mode, remoteMain(fixture), ref(fixture, `${s}^`), result.data.line]).toEqual(["hotfix", s, upstream, undefined]);
    expect(ref(fixture, `${s}^{tree}`)).toBe(ref(fixture, `${task.tip}^{tree}`));
    expect([ref(fixture, "dev"), ref(fixture, "dev~1")]).toEqual([result.data.dev, s]);
    expect(fixture.git("log", "--format=%s", "origin/main..dev")).toBe("Add a");
    expect([show(fixture, "dev", "base.txt"), show(fixture, "dev", "lib/a.txt")]).toEqual(["fixed", "a"]);
    expect([ref(fixture, "refs/integrated/a"), ref(fixture, "refs/review/a")]).toEqual([result.data.dev, a.tip]);
    expect([ref(fixture, "refs/review/h"), ref(fixture, "task/h"), String(existsSync(wt))]).toEqual(["", "", "false"]);
  });

  it("refuses a hotfix dev cannot be replayed onto before main moves, naming dev's commit and file", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    cut(fixture, "a", { "base.txt": "a\n" });
    land(fixture, "a");
    const landed = ref(fixture, "refs/integrated/a");
    const { task } = hotfix(fixture, "h", "base.txt", "fixed\n");
    const before = refsNow(fixture);
    const fault = `${landed.slice(0, 8)} "Add a" conflicts on base.txt`;

    const status = pushStatus(envOf(fixture), { x: task.tip, hotfix: true, reviewed: [task] });
    expect(status.ok && status.data.realign).toBe(fault);
    expect(push(envOf(fixture), hotfixOf(fixture, task))).toEqual(err(`not pushed — dev cannot be replayed onto the pushed commit — ${fault}`));
    expect(refsNow(fixture)).toEqual(before);
  });

  it("refuses a hotfix that drifted from its review, a file no review covers, and an integrated review", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    const { t, task } = hotfix(fixture, "h", "base.txt", "fixed\n");
    const env = envOf(fixture);
    const before = refsNow(fixture);
    const drifted = t.commit("base.txt", "fixed again\n", "Drift h");
    expect(refused(push(env, { ...hotfixOf(fixture, task), x: drifted, checked: drifted }))).toBe(
      "not pushed — the candidate drifted from what was reviewed on base.txt, so 1 task(s) reopen — run push status for the handoff command",
    );
    t.git("reset", "--quiet", "--hard", task.tip);
    const stray = t.commit("lib/stray.txt", "s\n", "Stray");
    expect(refused(push(env, { ...hotfixOf(fixture, task), x: stray, checked: stray }))).toBe(
      "not pushed — no reviewed scope covers lib/stray.txt",
    );
    expect(refused(push(env, { ...hotfixOf(fixture, task), integrated: task }))).toBe(
      "not pushed — a hotfix's coverage is strict, so it takes no integrated review",
    );
    expect(refsNow(fixture)).toEqual(before);
  });

  it("hands off and pushes a hotfix from its own worktree, keeping its refs and check log in the common dir, and the clean removes the worktree", () => {
    const fixture = repo();
    const common = join(fixture.cwd, ".git");
    fixture.git("switch", "--quiet", "--detach");
    const wt = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", wt, "origin/main");
    const tip = fixture.worktree(wt).commit("lib/a.txt", "a\n", "Add a");
    const env = envOf(fixture, wt);
    const handed = handoff({ ...env, logDir: join(common, "forge-checks") }, [{ id: "a", scope: "origin/main..task/a" }]);
    if (!handed.ok) throw new Error(handed.error);
    expect(handed.data.tasks[0]?.log).toStartWith(join(common, "forge-checks", ref(fixture, `${tip}^{tree}`)));
    expect(readdirSync(join(common, "worktrees", "work.task-a")).filter((name) => name.startsWith("forge-"))).toEqual([]);

    const pushed = push(env, hotfixOf(fixture, { id: "a", tip }));
    if (!pushed.ok) throw new Error(pushed.error);
    expect([remoteMain(fixture), ref(fixture, "main"), ref(fixture, "dev"), pushed.data.line]).toEqual([
      pushed.data.s,
      pushed.data.s,
      pushed.data.s,
      undefined,
    ]);
    expect(existsSync(wt)).toBe(false);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(existsSync(join(common, "forge-review", "a.scope"))).toBe(false);
    expect(pushed.data.clean.items.slice(0, 4)).toEqual([
      { item: "review a", state: "repaired", detail: "review ref and scope deleted" },
      { item: `review worktree ${join(fixture.top, "work-review-a")}`, state: "ok", detail: "absent" },
      { item: `task worktree ${wt}`, state: "repaired", detail: `removed; work continues in ${fixture.cwd}` },
      { item: "task/a", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
    expect(pushed.data.clean.green).toBe(true);
  });

  it("replays the hotfix branch's commits above X onto the pushed commit, and refuses while that worktree has changes", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    const { wt, t, task } = hotfix(fixture, "h", "lib/h.txt", "h\n");
    const wip = t.commit("lib/wip.txt", "w\n", "Work in progress");
    writeFileSync(join(wt, "lib/wip.txt"), "dirty\n");
    const before = refsNow(fixture);
    expect(push(envOf(fixture, wt), hotfixOf(fixture, task))).toEqual(
      err("task/h holds commits above the candidate and its worktree has uncommitted changes — somebody is working there, so nothing is pushed"),
    );
    expect(refsNow(fixture)).toEqual(before);
    t.git("checkout", "--quiet", "--", "lib/wip.txt");

    const pushed = push(envOf(fixture, wt), hotfixOf(fixture, task));
    if (!pushed.ok) throw new Error(pushed.error);
    const { s } = pushed.data;
    expect([pushed.data.line, ref(fixture, "task/h~1"), ref(fixture, "main")]).toEqual(["task/h", s, s]);
    expect(ref(fixture, "task/h^{tree}")).toBe(ref(fixture, `${wip}^{tree}`));
    expect([existsSync(wt), t.git("status", "--porcelain")]).toEqual([true, ""]);
    expect(pushed.data.clean.items.filter((entry) => entry.item.includes("task"))).toEqual([
      { item: `task worktree ${wt}`, state: "attention", detail: "its branch holds work origin/main does not, so it is kept" },
      { item: "task/h", state: "attention", detail: "holds work origin/main does not, so it is kept" },
    ]);
  });

  it("pushing one session's ids leaves another session's review ref, scope file, review worktree and branch intact", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "-c", "task/b", "origin/main");
    fixture.commit("lib/b.txt", "b\n", "Add b");
    fixture.git("switch", "--quiet", "--detach");
    const bTask = reviewed(fixture, "b", "origin/main..task/b");
    const b = fixture.worktree(join(fixture.top, "work-review-b"));
    fixture.git("worktree", "add", "--quiet", "--detach", b.cwd, "task/b");
    const { task } = hotfix(fixture, "a", "lib/a.txt", "a\n");

    const result = push(envOf(fixture), hotfixOf(fixture, task));
    if (!result.ok) throw new Error(result.error);
    expect(fixture.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/review", "refs/heads/task").split("\n")).toEqual([
      `refs/heads/task/b ${bTask.tip}`,
      `refs/review/b ${bTask.tip}`,
    ]);
    expect([
      existsSync(join(fixture.cwd, ".git", "forge-review", "a.scope")),
      existsSync(join(fixture.cwd, ".git", "forge-review", "b.scope")),
    ]).toEqual([false, true]);
    expect(b.git("rev-parse", "HEAD")).toBe(bTask.tip);
    expect(result.data.clean.items.filter((entry) => /\bb\b|task\/b|review-b/.test(entry.item))).toEqual([]);
  });

  it("the clean leaves another session's task, review and check worktrees alone and unreported, and still reports a changed agent worktree", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    const { task } = hotfix(fixture, "a", "lib/a.txt", "a\n");
    const other = join(fixture.top, "work.task-b");
    const review = join(fixture.top, "work-review-b");
    const check = join(fixture.top, "forge-check-b");
    const agent = join(fixture.top, "agents", "agent-1");
    fixture.git("worktree", "add", "--quiet", "-b", "task/b", other, "origin/main");
    writeFileSync(join(other, "base.txt"), "b at work\n");
    fixture.git("worktree", "add", "--quiet", "--detach", review, "origin/main");
    writeFileSync(join(review, "notes.txt"), "review notes\n");
    fixture.git("worktree", "add", "--quiet", "--detach", check, "origin/main");
    writeFileSync(join(check, "base.txt"), "mid-check\n");
    fixture.git("worktree", "add", "--quiet", "-b", "worktree-agent-1", agent, "origin/main");
    writeFileSync(join(agent, "base.txt"), "agent edit\n");

    const pushed = push(envOf(fixture), hotfixOf(fixture, task));
    if (!pushed.ok) throw new Error(pushed.error);
    expect([
      readFileSync(join(other, "base.txt"), "utf-8"),
      readFileSync(join(review, "notes.txt"), "utf-8"),
      readFileSync(join(check, "base.txt"), "utf-8"),
    ]).toEqual(["b at work\n", "review notes\n", "mid-check\n"]);
    expect(worktreeList(fixture).sort()).toEqual([fixture.cwd, other, review, check, agent].map((path) => `worktree ${path}`).sort());
    expect(
      pushed.data.clean.items.filter((entry) => /work\.task-b|work-review-b|forge-check-b|task\/b/.test(`${entry.item} ${entry.detail}`)),
    ).toEqual([]);
    expect(pushed.data.clean.items.find((entry) => entry.item === "worktree agent-1")).toEqual({
      item: "worktree agent-1",
      state: "attention",
      detail: `${agent} has changes`,
    });
  });
});

describe("realignDev() and realign()", () => {
  it("rebases dev onto a commit the host gained, keeping each subject and remapping the integrated refs, and is a no-op once dev descends", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    cut(fixture, "a", { "lib/a.txt": "a\n" });
    land(fixture, "a");
    const previous = ref(fixture, "dev");
    const up = onUpstream(fixture, "lib/up.txt", "up\n");
    const main = ref(fixture, "main");

    const done = realignDev(envOf(fixture));
    expect(done).toEqual({ ok: true, data: { previous, dev: ref(fixture, "dev") } });
    expect([ref(fixture, "dev~1"), ref(fixture, "refs/integrated/a"), ref(fixture, "main")]).toEqual([up, ref(fixture, "dev"), main]);
    expect(fixture.git("log", "--format=%s", "origin/main..dev")).toBe("Add a");
    expect([show(fixture, "dev", "lib/up.txt"), show(fixture, "dev", "lib/a.txt")]).toEqual(["up", "a"]);
    const dev = ref(fixture, "dev");
    expect(realignDev(envOf(fixture))).toEqual({ ok: true, data: { previous: dev, dev } });
  });

  it("leaves dev unchanged on a conflict, naming the commit and file, and refuses while dev is checked out", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    cut(fixture, "a", { "base.txt": "a\n" });
    land(fixture, "a");
    const dev = ref(fixture, "dev");
    onUpstream(fixture, "base.txt", "host\n");
    expect(realignDev(envOf(fixture))).toEqual(err(`not realigned, dev is unchanged — ${dev.slice(0, 8)} "Add a" conflicts on base.txt`));
    expect([ref(fixture, "dev"), ref(fixture, "refs/integrated/a")]).toEqual([dev, dev]);
    fixture.git("switch", "--quiet", "dev");
    expect(realignDev(envOf(fixture))).toEqual(
      err(`not realigned — dev is checked out at ${fixture.cwd}, so moving it would change that worktree's files`),
    );
  });

  it("drops a commit whose change the new line already holds, mapping it to the commit that carries it", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "--detach");
    cut(fixture, "a", { "lib/a.txt": "a\n" });
    land(fixture, "a");
    const dev = ref(fixture, "dev");
    const s = fixture.git("commit-tree", "dev^{tree}", "-p", "origin/main", "-m", "Promote a");
    const replayed = realign(fixture.cwd, "origin/main", s, dev);
    if (!replayed.ok) throw new Error(replayed.error);
    expect([replayed.data.tip, replayed.data.moved.get(dev)]).toEqual([s, s]);
  });
});

describe("pushStatus()", () => {
  it("reads a promotion's tasks, the integrated review, the waiting tasks and dev's realign, moving no ref", () => {
    const fixture = repo();
    const { x, p } = promotion(fixture);
    fixture.git("branch", "task/c", "dev");
    reviewed(fixture, "c", "origin/main..dev");
    const before = refsNow(fixture);
    const status = pushStatus(envOf(fixture), { integrated: p });
    if (!status.ok) throw new Error(status.error);
    expect(status.data).toMatchObject({ mode: "promotion", x, dev: x, contained: true, overlap: [], waiting: ["c"], structure: [], checked: true });
    expect(status.data.integrated).toEqual({ id: "p", tip: x });
    expect(status.data.realign).toBeUndefined();
    expect(status.data.coverage.files).toEqual([{ path: "lib/a.txt", state: "covered", tasks: ["a"] }]);
    expect(refsNow(fixture)).toEqual(before);
  });

  it("reads a hotfix's coverage against its reviewed tips", () => {
    const fixture = repo();
    fixture.commit("lib/mod.ts", 'export { a, b, c } from "./a";\n');
    fixture.git("push", "--quiet", "origin", "main");
    const x = fixture.commit("lib/mod.ts", 'export { a } from "./a";\n', "Drop b and c");
    const task = reviewed(fixture, "a", "origin/main..main");
    fixture.commit("lib/extra.txt", "e\n");

    const status = pushStatus({ cwd: fixture.cwd, check: ["true"] }, { x, reviewed: [task], hotfix: true });
    if (!status.ok) throw new Error(status.error);
    expect(status.data).toMatchObject({ mode: "hotfix", x, contained: true, tasks: [], structure: [], checked: false });
    expect(status.data.coverage.files).toEqual([{ path: "lib/mod.ts", state: "covered", tasks: ["a"] }]);
  });
});

/** Pushes hotfix a from its own worktree, after `arrange` has shaped the primary clone. */
function pushFromTask(
  fixture: FixtureRepo,
  arrange: () => void = () => {},
): { b: string; s: string; report: { items: readonly { item: string }[] } } {
  const b = ref(fixture, "origin/main");
  fixture.git("switch", "--quiet", "--detach");
  const { wt, task } = hotfix(fixture, "a", "lib/a.txt", "a\n");
  arrange();
  const pushed = push(envOf(fixture, wt), hotfixOf(fixture, task));
  if (!pushed.ok) throw new Error(pushed.error);
  return { b, s: pushed.data.s, report: pushed.data.clean };
}

describe("clean() after a push: the primary clone", () => {
  const primaryItem = (fixture: FixtureRepo, report: { items: readonly { item: string }[] }): unknown =>
    report.items.find((entry) => entry.item === `primary clone ${fixture.cwd}`);

  it("moves a clean detached primary to the pushed commit, and a second clean finds it there", () => {
    const fixture = repo();
    const { b, s, report } = pushFromTask(fixture);
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "repaired",
      detail: `detached HEAD moved from ${b.slice(0, 8)} to the pushed ${s.slice(0, 8)}`,
    });
    expect([ref(fixture, "HEAD"), fixture.git("rev-parse", "--abbrev-ref", "HEAD")]).toEqual([s, "HEAD"]);
    const again = clean({ cwd: fixture.cwd }, { pushed: { candidate: s, commit: s }, ...ownTmp(fixture) });
    expect(primaryItem(fixture, again)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "ok",
      detail: `detached at the pushed ${s.slice(0, 8)}`,
    });
  });

  it("reports a dirty detached primary and leaves its HEAD and its edit alone", () => {
    const fixture = repo();
    const { b, report } = pushFromTask(fixture, () => writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n"));
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: `has changes, so its detached HEAD stays at ${b.slice(0, 8)}`,
    });
    expect([ref(fixture, "HEAD"), readFileSync(join(fixture.cwd, "base.txt"), "utf-8")]).toEqual([b, "dirty\n"]);
  });

  it("reports a primary on another branch and leaves it there", () => {
    const fixture = repo();
    const { b, report } = pushFromTask(fixture, () => fixture.git("switch", "--quiet", "-c", "side", "origin/main"));
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: "on side, so it is left there",
    });
    expect([fixture.git("symbolic-ref", "--short", "HEAD"), ref(fixture, "side")]).toEqual(["side", b]);
  });

  it("reads a primary on main as ok", () => {
    const fixture = repo();
    const s = ref(fixture, "main");
    expect(primaryItem(fixture, clean({ cwd: fixture.cwd }, { pushed: { candidate: s, commit: s }, ...ownTmp(fixture) }))).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "ok",
      detail: "on main",
    });
  });

  it("reports a primary detached at a commit the pushed one does not contain, and leaves it there", () => {
    const fixture = repo();
    let h = "";
    const { s, report } = pushFromTask(fixture, () => {
      h = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Elsewhere");
      fixture.git("switch", "--quiet", "--detach", h);
    });
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: `detached at ${h.slice(0, 8)}, which the pushed ${s.slice(0, 8)} does not contain, so it is left there`,
    });
    expect(ref(fixture, "HEAD")).toBe(h);
  });

  it("leaves the primary out of a clean that names no pushed commit, and reports a dev that does not descend from origin/main", () => {
    const fixture = repo();
    const dev = fixture.git("commit-tree", "origin/main^{tree}", "-m", "Elsewhere");
    fixture.git("update-ref", "refs/heads/dev", dev);
    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("primary clone"))).toEqual([]);
    expect(report.items.find((entry) => entry.item === "dev")).toEqual({
      item: "dev",
      state: "attention",
      detail: `${dev.slice(0, 8)} does not descend from origin/main — run push.ts realign`,
    });
  });
});

/** Stacks `task/b` on `task/a`, records both scopes, moves origin/main, and rebases `task/b` onto it, checked out. */
function rebasedStack(fixture: FixtureRepo): { a: { id: string; tip: string }; b: { id: string; tip: string }; recordedBase: string } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/a.txt", "a\n", "Add a");
  const a = reviewed(fixture, "a", "origin/main..task/a");
  fixture.git("switch", "--quiet", "-c", "task/b");
  fixture.commit("lib/b.txt", "b\n", "Add b");
  const b = reviewed(fixture, "b", "task/a..task/b");
  fixture.git("switch", "--quiet", "-c", "other", "origin/main");
  fixture.commit("lib/up.txt", "up\n", "Move upstream");
  fixture.git("push", "--quiet", "origin", "other:main");
  fixture.git("switch", "--quiet", "task/b");
  fixture.git("rebase", "--quiet", "origin/main");
  return { a, b, recordedBase: a.tip };
}

/** What `push.ts status` prints for `x`, read with console.log captured. */
function statusPrinted(fixture: FixtureRepo, x: string, tasks: readonly { id: string; tip: string }[]): string[] {
  const printed: string[] = [];
  const { log, error } = console;
  console.log = (line: string) => printed.push(line);
  console.error = (line: string) => printed.push(line);
  try {
    const code = pushScript(["status", x, "--hotfix", "--reviewed", tasks.map((task) => `${task.id}=${task.tip}`).join(",")], {
      cwd: fixture.cwd,
      workRoot: fixture.workRoot,
      check: ["true"],
    });
    if (code !== 0) throw new Error(printed.join("\n"));
  } finally {
    console.log = log;
    console.error = error;
  }
  return printed;
}

/** The handoff.ts argv a printed stale line names, with its shell quotes taken off. */
const handoffArgv = (line: string): string[] =>
  [...(line.split("handoff.ts ")[1] ?? "").matchAll(/'([^']*)'|(\S+)/g)].map((word) => word[1] ?? word[2] ?? "");

describe("push status after a rebased stack", () => {
  it("prints a reopen scope whose base is the rebased equivalent of the recorded one, and handoff takes the printed line as is", () => {
    const fixture = repo();
    const { a, b, recordedBase } = rebasedStack(fixture);
    const x = fixture.commit("lib/b.txt", "b, drifted\n", "Drift b");
    const rebasedA = fixture.git("rev-parse", `${x}~2`);
    expect(fixture.git("log", "-1", "--format=%s", rebasedA)).toBe("Add a");
    expect(rebasedA).not.toBe(recordedBase);

    const stale = statusPrinted(fixture, x, [a, b]).filter((line) => line.startsWith("stale:"));
    expect(stale).toEqual([`stale: b on lib/b.txt — reopen with handoff.ts 'b=${rebasedA}..${x}' --since b=${b.tip}`]);
    expect(fixture.git("merge-base", "--is-ancestor", rebasedA, x)).toBe("");

    const { log } = console;
    console.log = () => {};
    try {
      expect(handoffScript(handoffArgv(stale[0] ?? ""), { cwd: fixture.cwd, workRoot: fixture.workRoot, check: ["true"], log: () => {} })).toBe(0);
    } finally {
      console.log = log;
    }
    expect(fixture.git("rev-parse", "refs/review/b")).toBe(x);
  });

  it("names the base unresolved, with why, when no commit over upstream carries the reviewed scope's first change", () => {
    const fixture = repo();
    const { a, b, recordedBase } = rebasedStack(fixture);
    fixture.git("reset", "--quiet", "--hard", "HEAD~1");
    const x = fixture.commit("lib/b.txt", "b, reworked\n", "Add b");

    const stale = statusPrinted(fixture, x, [a, b]).filter((line) => line.startsWith("stale:"));
    expect(stale).toEqual([
      `stale: b on lib/b.txt — base unresolved: the recorded base ${recordedBase.slice(0, 8)} is not an ancestor of the candidate ${x.slice(0, 8)}, and no commit over upstream carries the change of its first commit ${b.tip.slice(0, 8)} "Add b"; choose the commit its review starts from, then reopen with handoff.ts 'b=<base>..${x}' --since b=${b.tip}`,
    ]);
  });
});

describe("clean()", () => {
  it("deletes stacked task branches the pushed candidate contains, though the later one changed a file the earlier one did", () => {
    const fixture = repo();
    const { x, tasks } = stackedTasks(fixture);

    const s = fixture.git("commit-tree", `${x}^{tree}`, "-p", "origin/main", "-m", "Add a and b");
    fixture.git("push", "--quiet", "origin", `${s}:refs/heads/main`);
    fixture.git("fetch", "--quiet", "origin");
    const report = clean({ cwd: fixture.cwd }, { ids: tasks.map((task) => task.id), pushed: { candidate: x, commit: s }, ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("task/"))).toEqual([
      { item: "task/a", state: "repaired", detail: "deleted, its work is on origin/main" },
      { item: "task/b", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
    expect(fixture.git("for-each-ref", "refs/heads/task")).toBe("");
  });

  it("keeps the earlier of two stacked task branches when no push names the candidate, since its file differs from origin/main's", () => {
    const fixture = repo();
    const { x } = stackedTasks(fixture);
    const s = fixture.git("commit-tree", `${x}^{tree}`, "-p", "origin/main", "-m", "Add a and b");
    fixture.git("push", "--quiet", "origin", `${s}:refs/heads/main`);
    fixture.git("fetch", "--quiet", "origin");
    fixture.git("reset", "--quiet", "--hard", s);

    const report = clean({ cwd: fixture.cwd }, { ids: ["a", "b"], ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("task/"))).toEqual([
      { item: "task/a", state: "attention", detail: "holds work origin/main does not, so it is kept" },
      { item: "task/b", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
  });

  it("keeps a pushed id's task branch that holds work origin/main lacks, and names it", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    fixture.git("switch", "--quiet", "-c", "task/c");
    const ahead = fixture.commit("lib/c.txt", "c\n");
    fixture.git("switch", "--quiet", "main");
    mkdirSync(join(top, "tmp"));

    const report = clean({ cwd: fixture.cwd }, { ids: ["c"], tmp: join(top, "tmp") });
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/task/c")).toBe(ahead);
    expect(report.items.find((entry) => entry.item === "task/c")).toEqual({
      item: "task/c",
      state: "attention",
      detail: "holds work origin/main does not, so it is kept",
    });
    expect(report.green).toBe(false);
  });

  it("removes a pushed id's clean task worktree, keeps a dirty one and its branch, and never removes the main worktree", () => {
    const fixture = repo();
    const c = join(fixture.top, "work.task-c");
    const d = join(fixture.top, "elsewhere", "d");
    fixture.git("worktree", "add", "--quiet", "-b", "task/c", c, "origin/main");
    fixture.git("worktree", "add", "--quiet", "-b", "task/d", d, "origin/main");
    writeFileSync(join(d, "base.txt"), "d at work\n");
    fixture.git("switch", "--quiet", "-c", "task/e");

    const report = clean({ cwd: fixture.cwd }, { ids: ["c", "d", "e"], tmp: fixture.top });
    expect(report.items.filter((entry) => /task/.test(entry.item))).toEqual([
      { item: `task worktree ${c}`, state: "repaired", detail: "removed" },
      { item: "task/c", state: "repaired", detail: "deleted, its work is on origin/main" },
      { item: `task worktree ${d}`, state: "attention", detail: "has changes, so it is kept" },
      { item: "task/d", state: "attention", detail: "checked out in a worktree, so it is kept" },
      { item: "task/e", state: "attention", detail: "checked out in a worktree, so it is kept" },
    ]);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`, `worktree ${d}`]);
    expect(readFileSync(join(d, "base.txt"), "utf-8")).toBe("d at work\n");
    expect([existsSync(c), fixture.git("symbolic-ref", "--short", "HEAD")]).toEqual([false, "task/e"]);
    expect(fixture.git("for-each-ref", "--format=%(refname)", "refs/heads/task").split("\n")).toEqual(["refs/heads/task/d", "refs/heads/task/e"]);
    expect(report.green).toBe(false);
  });

  it("refuses an id that is no task id before looking for its task worktree, so a `..` id never removes another branch's worktree", () => {
    const fixture = repo();
    const sibling = join(fixture.top, "work.other");
    fixture.git("worktree", "add", "--quiet", "-b", "other", sibling, "origin/main");

    const report = clean({ cwd: fixture.cwd }, { ids: ["../other"], tmp: fixture.top });
    expect(report.items.slice(0, 3)).toEqual([
      { item: "review ../other", state: "attention", detail: "`../other` is not a task id" },
      { item: "review worktree ../other", state: "attention", detail: "`../other` is not a task id" },
      { item: "task/../other", state: "attention", detail: "`../other` is not a task id" },
    ]);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`, `worktree ${sibling}`]);
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/other")).toBe(fixture.git("rev-parse", "origin/main"));
  });

  it("refuses an id that is no task id before building a path from it, so a `..` id never removes a sibling worktree", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    const sibling = join(top, "work.task-other");
    fixture.git("worktree", "add", "--quiet", "-b", "task/other", sibling);
    mkdirSync(join(top, "tmp"));

    const report = clean({ cwd: fixture.cwd }, { ids: ["x/../work.task-other"], tmp: join(top, "tmp") });
    expect(fixture.git("worktree", "list").includes(sibling)).toBe(true);
    expect(existsSync(join(sibling, "base.txt"))).toBe(true);
    expect(report.items.find((entry) => entry.item === "review worktree x/../work.task-other")).toEqual({
      item: "review worktree x/../work.task-other",
      state: "attention",
      detail: "`x/../work.task-other` is not a task id",
    });
    expect(report.items.some((entry) => entry.state === "repaired" && entry.detail === "removed")).toBe(false);
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/task/other")).not.toBe("");
  });

  it("deletes only the named review refs, review worktrees and contained branches, sweeps old check dirs, and reports a dirty agent worktree", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    fixture.git("switch", "--quiet", "-c", "task/a");
    fixture.commit("lib/a.txt", "a\n");
    fixture.git("switch", "--quiet", "main");
    fixture.git("merge", "--quiet", "--ff-only", "task/a");
    fixture.git("push", "--quiet", "origin", "main");
    fixture.git("switch", "--quiet", "-c", "task/b");
    fixture.commit("lib/b.txt", "b\n");
    fixture.git("switch", "--quiet", "main");
    reviewed(fixture, "a", "origin/main~1..task/a");
    reviewed(fixture, "b", "main..task/b");
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review-a"), "task/a");
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review-b"), "task/b");
    fixture.git("worktree", "add", "--quiet", "-b", "worktree-agent-1", join(top, "agents", "agent-1"));
    writeFileSync(join(top, "agents", "agent-1", "base.txt"), "agent edit\n");
    const tmp = join(top, "tmp");
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old", "forge-workflow-new", "forge-check-old", "forge-check-new"])
      mkdirSync(join(tmp, name), { recursive: true });
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old", "forge-check-old"]) utimesSync(join(tmp, name), new Date(0), new Date(0));

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], tmp });
    expect(readFileSync(join(top, "agents", "agent-1", "base.txt"), "utf-8")).toBe("agent edit\n");
    expect(fixture.git("for-each-ref", "--format=%(refname)", "refs/review", "refs/heads/task").split("\n")).toEqual([
      "refs/heads/task/b",
      "refs/review/b",
    ]);
    expect([existsSync(join(top, "work-review-a")), fixture.git("worktree", "list").includes(join(top, "work-review-a"))]).toEqual([false, false]);
    expect(fixture.git("-C", join(top, "work-review-b"), "rev-parse", "HEAD")).toBe(fixture.git("rev-parse", "task/b"));
    expect(fixture.git("worktree", "list").includes(join(top, "work-review-b"))).toBe(true);
    expect(report.items.map((entry) => `${entry.state} ${entry.item}`)).toEqual([
      "repaired review a",
      `repaired review worktree ${join(top, "work-review-a")}`,
      "repaired task/a",
      "ok worktree prune",
      `repaired temp ${tmp}`,
      "attention worktree agent-1",
      "ok main",
      "attention dev",
      "ok work tree",
      "ok stash",
      "ok remote agent branches",
    ]);
    const swept = report.items.find((entry) => entry.item.startsWith("temp"))?.detail ?? "";
    expect(swept).toStartWith("removed ");
    expect(swept.slice("removed ".length).split(", ").sort()).toEqual(["forge-check-old", "forge-workflow-old"]);
    expect(readdirSync(tmp).sort()).toEqual(["forge-check-new", "forge-workflow-new", "forge-workflow-repo-old"]);
    expect(report.green).toBe(false);
  });

  it("leaves a dirty review worktree of a pushed id, and names it", () => {
    const fixture = repo();
    const review = join(dirname(fixture.cwd), "work-review-a");
    oneTask(fixture);
    fixture.git("worktree", "add", "--quiet", "--detach", review, "task/a");
    writeFileSync(join(review, "notes.txt"), "review notes\n");

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) });
    expect(report.items.find((entry) => entry.item.startsWith("review worktree"))).toEqual({
      item: `review worktree ${review}`,
      state: "attention",
      detail: "has changes, so it is left as it is",
    });
    expect(readFileSync(join(review, "notes.txt"), "utf-8")).toBe("review notes\n");
    expect(fixture.git("worktree", "list").includes(review)).toBe(true);
    expect(report.green).toBe(false);
  });

  it("leaves a directory at a review path that is no worktree", () => {
    const fixture = repo();
    const review = join(dirname(fixture.cwd), "work-review-a");
    oneTask(fixture);
    mkdirSync(review);
    writeFileSync(join(review, "kept.txt"), "kept\n");

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) });
    expect(report.items.find((entry) => entry.item.startsWith("review worktree"))).toEqual({
      item: `review worktree ${review}`,
      state: "attention",
      detail: "not a worktree of this clone, left as it is",
    });
    expect(readFileSync(join(review, "kept.txt"), "utf-8")).toBe("kept\n");
    expect(report.green).toBe(false);
  });

  it("reports main off origin/main, a dirty tree, a stash entry, a remote agent branch and a listed temp path, and changes none of them", () => {
    const fixture = repo();
    fixture.git("push", "--quiet", "origin", "HEAD:refs/heads/worktree-agent-9");
    fixture.git("fetch", "--quiet", "origin");
    writeFileSync(join(fixture.cwd, "base.txt"), "stashed\n");
    fixture.git("stash", "--quiet");
    const ahead = fixture.commit("lib/ahead.txt", "ahead\n");
    writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n");
    mkdirSync(join(fixture.cwd, "tmp/doc-standard/claims"), { recursive: true });

    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    const attention = report.items.filter((entry) => entry.state === "attention").map((entry) => entry.item);
    expect(attention).toEqual(["main", "work tree", "stash", "remote agent branches", "tmp/doc-standard/claims"]);
    expect(stashItemOf(report)).toEqual({ item: "stash", state: "attention", detail: "holds 1 entr(ies) from this worktree" });
    expect(report.green).toBe(false);
    expect([
      fixture.git("rev-parse", "main"),
      readFileSync(join(fixture.cwd, "base.txt"), "utf-8"),
      fixture
        .git("stash", "list")
        .split("\n")
        .filter((line) => line !== "").length,
      fixture.git("branch", "--remotes", "--list", "origin/worktree-agent-9"),
      existsSync(join(fixture.cwd, "tmp/doc-standard/claims")),
    ]).toEqual([ahead, "dirty\n", 1, "origin/worktree-agent-9", true]);
  });

  it("reports a stash entry made on another worktree's branch as none from this worktree, and leaves it", () => {
    const fixture = repo();
    const sibling = join(dirname(fixture.cwd), "work.task-z");
    fixture.git("worktree", "add", "--quiet", "-b", "other", sibling, "origin/main");
    writeFileSync(join(sibling, "base.txt"), "theirs\n");
    fixture.git("-C", sibling, "stash", "--quiet");
    writeFileSync(join(sibling, "base.txt"), "theirs again\n");
    fixture.git("-C", sibling, "stash", "push", "--quiet", "-m", "named");

    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    expect(stashItemOf(report)).toEqual({ item: "stash", state: "ok", detail: "none from this worktree" });
    expect(stashCount(fixture)).toBe(2);
    expect(stashItemOf(clean({ cwd: sibling }, { ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "attention",
      detail: "holds 2 entr(ies) from this worktree",
    });
  });

  it("reports a stash entry made on a pushed task's branch only when that task is among the ids", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "-c", "task/a");
    writeFileSync(join(fixture.cwd, "base.txt"), "on a\n");
    fixture.git("stash", "--quiet");
    fixture.git("switch", "--quiet", "main");

    expect(stashItemOf(clean({ cwd: fixture.cwd }, { ids: [], ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "ok",
      detail: "none from this worktree",
    });
    expect(stashItemOf(clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "attention",
      detail: "holds 1 entr(ies) from this worktree",
    });
    expect(stashCount(fixture)).toBe(1);
  });

  it("reads the listed temp paths under the pushing worktree's top level, never a sibling worktree's", () => {
    const fixture = repo();
    const sibling = join(dirname(fixture.cwd), "work.task-z");
    fixture.git("worktree", "add", "--quiet", "-b", "task/z", sibling, "origin/main");
    mkdirSync(join(sibling, "tmp/doc-standard/locks"), { recursive: true });
    mkdirSync(join(fixture.cwd, "tmp/doc-standard/claims"), { recursive: true });

    const report = clean({ cwd: join(fixture.cwd, "lib") }, { ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("tmp/"))).toEqual([
      { item: "tmp/doc-standard/claims", state: "attention", detail: "present" },
    ]);
  });
});
