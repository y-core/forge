import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { gitIn, worktreeFixture } from "../cli/worktree.fixture";

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  needs?: string;
  environment?: string;
  permissions?: Record<string, string>;
  steps: WorkflowStep[];
}

interface Workflow {
  permissions: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
}

const { Bun } = globalThis as unknown as { Bun: { YAML: { parse(text: string): unknown } } };
const workflow = Bun.YAML.parse(readFileSync(resolve(import.meta.dir, "../../../.github/workflows/release.yml"), "utf-8")) as Workflow;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function stepsOf(job: string): WorkflowStep[] {
  const found = workflow.jobs[job];
  if (found === undefined) throw new Error(`no ${job} job`);
  return found.steps;
}

function indexOfRun(job: string, text: string): number {
  return stepsOf(job).findIndex(({ run }) => run?.includes(text));
}

describe("release.yml", () => {
  it("gives a write or id-token permission to `publish` alone, behind the release environment", () => {
    expect(workflow.permissions).toEqual({});
    expect(Object.entries(workflow.jobs).map(([name, { permissions, environment, needs }]) => [name, permissions, environment, needs])).toEqual([
      ["verify", { contents: "read" }, undefined, undefined],
      ["pack", { contents: "read" }, undefined, "verify"],
      ["publish", { contents: "write", "id-token": "write", attestations: "write" }, "release", "pack"],
    ]);
  });

  it("runs no repository or dependency code in `publish`, and installs nothing in `pack`", () => {
    expect(stepsOf("publish").map(({ uses, run }) => uses?.split("@")[0] ?? run?.trim().split(" ").slice(0, 3).join(" "))).toEqual([
      "actions/download-artifact",
      "actions/attest-build-provenance",
      "gh release create",
    ]);
    expect(stepsOf("pack").flatMap(({ run }) => run ?? [])).toEqual(['bun pm pack --filename "y-core-forge-${GITHUB_REF_NAME#v}.tgz"']);
  });

  it("packs with a Bun `verify` cannot have cached, and releases only a tag that exists", () => {
    const setup = stepsOf("pack").find(({ uses }) => uses?.startsWith("oven-sh/setup-bun@"));
    expect(setup?.with).toEqual({ "bun-version-file": "package.json", "no-cache": true });
    expect(stepsOf("publish")[indexOfRun("publish", "gh release create")]?.run).toContain("--verify-tag");
  });

  it("pins every action to a commit and leaves no checkout token behind", () => {
    const used = Object.keys(workflow.jobs).flatMap((job) => stepsOf(job).filter(({ uses }) => uses !== undefined));
    expect(used.filter(({ uses }) => !/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/.test(uses ?? ""))).toEqual([]);
    const checkouts = used.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
    expect(checkouts.map((step) => step.with?.["persist-credentials"])).toEqual([false, false]);
  });

  it("refuses the tag before it installs a dependency, and leaves the expensive suites to the push", () => {
    const [check, ...rest] = stepsOf("verify").flatMap(({ run }) => run?.trim() ?? []);
    expect(check).toContain("merge-base --is-ancestor");
    expect(rest).toEqual(["bun install --frozen-lockfile", "sudo apt-get update && sudo apt-get install -y ripgrep", "bun run verify:review"]);
    expect(stepsOf("verify").find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"]).toBe(0);
  });

  function judgeTag(tag: string, onMain: boolean): [number | null, string] {
    const root = worktreeFixture({ "package.json": '{ "version": "1.2.0" }' });
    roots.push(root);
    gitIn(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    if (!onMain) gitIn(root, ["commit", "-q", "--allow-empty", "-m", "off main"]);
    const script = stepsOf("verify")[indexOfRun("verify", "merge-base --is-ancestor")]?.run ?? "exit 99";
    const result = spawnSync("bash", ["-e", "-c", script], {
      cwd: root,
      encoding: "utf-8",
      env: { PATH: process.env.PATH, GITHUB_SHA: "HEAD", GITHUB_REF_NAME: tag },
    });
    return [result.status, result.stderr.trim()];
  }

  it("refuses a tag whose commit is not on `main` or whose name is not the version", () => {
    expect([judgeTag("v1.2.0", true), judgeTag("v1.2.0", false), judgeTag("v1.3.0", true)]).toEqual([
      [0, ""],
      [1, "tag v1.2.0 is on a commit that main does not hold"],
      [1, "tag v1.3.0 does not match package.json version 1.2.0"],
    ]);
  });
});
