import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { err, ok } from "../../result/result";
import { localPushTargets, localRemoteDir } from "./remote";
import type { SpawnOutcome, SpawnSync } from "./types";
import { worktreeGitEnv } from "./worktree";
import { worktreeFixture } from "./worktree.fixture";

const d = realpathSync(mkdtempSync(join(tmpdir(), "forge-remote-")));
writeFileSync(join(d, "f"), "a file\n");
mkdirSync(join(d, "a:b"));
const roots: string[] = [d];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("localRemoteDir()", () => {
  const cases: { url: string; expected: ReturnType<typeof localRemoteDir> }[] = [
    { url: d, expected: ok(d) },
    { url: `file://${d}`, expected: ok(d) },
    { url: `${d}/a:b`, expected: ok(`${d}/a:b`) },
    { url: "https://example.com/forge.git", expected: err("https://example.com/forge.git names another machine") },
    { url: "http://127.0.0.1:7417/forge.git", expected: err("http://127.0.0.1:7417/forge.git names another machine") },
    { url: "ssh://git@example.com/forge.git", expected: err("ssh://git@example.com/forge.git names another machine") },
    { url: "git@example.com:forge.git", expected: err("git@example.com:forge.git names another machine") },
    { url: "example.com:/srv/forge.git", expected: err("example.com:/srv/forge.git names another machine") },
    { url: "../origin", expected: err("../origin is relative, so it names a different directory from each worktree") },
    { url: "origin.git", expected: err("origin.git is relative, so it names a different directory from each worktree") },
    { url: "file://host/x", expected: err("file://host/x is not a file:/// URL naming an absolute path without escapes") },
    { url: `file://${d}/a%20b`, expected: err(`file://${d}/a%20b is not a file:/// URL naming an absolute path without escapes`) },
    { url: `file://${d}/missing`, expected: err(`${d}/missing is not a directory here`) },
    { url: `${d}/missing`, expected: err(`${d}/missing is not a directory here`) },
    { url: `${d}/f`, expected: err(`${d}/f is not a directory here`) },
    { url: `${d}/f/x`, expected: err(`${d}/f/x is not a directory here`) },
    { url: "", expected: err("the URL is empty") },
  ];

  for (const { url, expected } of cases) {
    it(`answers ${JSON.stringify(url)} with ${expected.ok ? "its directory" : "why it is not local"}`, () => {
      expect(localRemoteDir(url)).toEqual(expected);
    });
  }
});

/** A `git config --get-all` that answers each key from `answers`, recording every argv it was asked. */
function fakeGitConfig(answers: Record<string, SpawnOutcome>): { spawn: SpawnSync; calls: string[][] } {
  const calls: string[][] = [];
  const spawn: SpawnSync = (_command, args) => {
    calls.push(args);
    return answers[args[2] ?? ""] ?? { status: 99, stdout: "", stderr: `unexpected git ${args.join(" ")}` };
  };
  return { spawn, calls };
}

const absent: SpawnOutcome = { status: 1, stdout: "", stderr: "" };
const listed = (stdout: string): SpawnOutcome => ({ status: 0, stdout, stderr: "" });
const PUSHURL = ["config", "--get-all", "remote.origin.pushurl"];
const URL_KEY = ["config", "--get-all", "remote.origin.url"];

describe("localPushTargets()", () => {
  it("falls back to every url when no pushurl is set, dropping blank lines", () => {
    const git = fakeGitConfig({ "remote.origin.pushurl": absent, "remote.origin.url": listed(`${d}\n\n  ${d}  \n`) });
    expect({ result: localPushTargets("/cwd", "origin", git.spawn), calls: git.calls }).toEqual({ result: ok([d, d]), calls: [PUSHURL, URL_KEY] });
  });

  it("reads the remote it is given, from the directory it is given", () => {
    const seen: { args: string[]; cwd: string | undefined }[] = [];
    const spawn: SpawnSync = (_command, args, options) => {
      seen.push({ args, cwd: options.cwd });
      return listed(d);
    };
    expect(localPushTargets("/elsewhere", "upstream", spawn)).toEqual(ok([d]));
    expect(seen).toEqual([{ args: ["config", "--get-all", "remote.upstream.pushurl"], cwd: "/elsewhere" }]);
  });

  it("refuses an https pushurl even when the url is local, without reading the url", () => {
    const git = fakeGitConfig({ "remote.origin.pushurl": listed("https://example.com/forge.git\n"), "remote.origin.url": listed(d) });
    expect({ result: localPushTargets("/cwd", "origin", git.spawn), calls: git.calls }).toEqual({
      result: err("origin is not a local directory: https://example.com/forge.git names another machine"),
      calls: [PUSHURL],
    });
  });

  it("refuses when any one of several urls is not local", () => {
    const git = fakeGitConfig({ "remote.origin.pushurl": absent, "remote.origin.url": listed(`${d}\ngit@example.com:forge.git\n`) });
    expect(localPushTargets("/cwd", "origin", git.spawn)).toEqual(
      err("origin is not a local directory: git@example.com:forge.git names another machine"),
    );
  });

  it("refuses a remote with neither a pushurl nor a url", () => {
    const git = fakeGitConfig({ "remote.origin.pushurl": absent, "remote.origin.url": absent });
    expect(localPushTargets("/cwd", "origin", git.spawn)).toEqual(err("origin has no URL"));
  });

  const failures: { name: string; answers: Record<string, SpawnOutcome>; expected: string }[] = [
    {
      name: "the pushurl read fails",
      answers: { "remote.origin.pushurl": { status: 128, stdout: "", stderr: "fatal: not a git repository\n" } },
      expected: "git config could not read origin's URL: fatal: not a git repository",
    },
    {
      name: "the url read fails after an absent pushurl",
      answers: { "remote.origin.pushurl": absent, "remote.origin.url": { status: 128, stdout: "", stderr: "fatal: bad config line 3\n" } },
      expected: "git config could not read origin's URL: fatal: bad config line 3",
    },
    {
      name: "git fails with nothing on stderr",
      answers: { "remote.origin.pushurl": { status: 3, stdout: "", stderr: "" } },
      expected: "git config could not read origin's URL: exit 3",
    },
    {
      name: "git never starts, so its exit 1 stand-in is not read as an absent key",
      answers: { "remote.origin.pushurl": { status: null, error: new Error("spawnSync git ENOENT") } },
      expected: "git config could not read origin's URL: spawnSync git ENOENT",
    },
  ];

  for (const { name, answers, expected } of failures) {
    it(`reports a failed read when ${name}`, () => {
      expect(localPushTargets("/cwd", "origin", fakeGitConfig(answers).spawn)).toEqual(err(expected));
    });
  }

  it("reads a real repository's config: an absent pushurl falls back to url, and a set pushurl wins", () => {
    const repo = worktreeFixture();
    roots.push(repo);
    const config = (...args: string[]) => spawnSync("git", ["config", ...args], { cwd: repo, env: worktreeGitEnv() });
    expect(localPushTargets(repo, "origin")).toEqual(err("origin has no URL"));
    config("remote.origin.url", d);
    expect(localPushTargets(repo, "origin")).toEqual(ok([d]));
    config("--add", "remote.origin.pushurl", "https://example.com/forge.git");
    expect(localPushTargets(repo, "origin")).toEqual(err("origin is not a local directory: https://example.com/forge.git names another machine"));
  });
});
