import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { DEPLOY_VERB_FLAGS } from "../dev/deploy";
import type { CfCredentialEnv } from "../types";
import { createApplyCommand } from "./command";
import type { ApplyStep, ApplyStepName, ApplyStepOutcome } from "./types";

class ExitSignal extends Error {}

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function appRoot(config = true): string {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-apply-"));
  roots.push(root);
  if (config) writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify({ name: "app", compatibility_date: "2026-01-01" }));
  return root;
}

const NAMES: ApplyStepName[] = ["secrets", "sync", "zone", "migrate", "deploy"];

function fakes(script: Partial<Record<ApplyStepName, ApplyStepOutcome>> = {}): { steps: ApplyStep[]; calls: string[] } {
  const calls: string[] = [];
  const steps = NAMES.map((name): ApplyStep => ({
    name,
    command: `forge ${name}`,
    run: async () => {
      calls.push(name);
      return script[name] ?? { kind: "done", sections: [{ title: `${name} section`, rows: [], footers: [`${name} footer`] }], report: { name } };
    },
  }));
  return { steps, calls };
}

async function run(
  argv: string[],
  options: { steps: ApplyStep[]; env?: CfCredentialEnv; root?: string },
): Promise<{ exits: number[]; out: string[]; err: string[] }> {
  const exits: number[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: (msg) => {
      if (!exited) out.push(msg);
    },
    stderr: (msg) => {
      if (!exited) err.push(msg);
    },
    exit: (code) => {
      if (!exited) exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  const command = createApplyCommand({ steps: options.steps, cwd: options.root ?? appRoot(), remote: { env: options.env ?? {} } });
  try {
    await execute(command, argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, out, err };
}

const failing = (reason: string): ApplyStepOutcome => ({ kind: "failing", reason, sections: [], report: undefined });

describe("forge cf apply — refused before any step", () => {
  it("refuses --json with --commit", async () => {
    const { steps, calls } = fakes();
    const result = await run(["--json", "--commit"], { steps, env: { WORKERS_CI: "1" } });
    expect([result.exits, result.err.join("\n").includes("--json prints the plan"), calls]).toEqual([[1], true, []]);
  });

  it("refuses a directory with no wrangler config, naming the files it looked for", async () => {
    const { steps, calls } = fakes();
    const result = await run([], { steps, root: appRoot(false) });
    expect([result.exits, result.err.join("\n").includes("wrangler.json"), calls]).toEqual([[1], true, []]);
  });

  it("refuses a set CLOUDFLARE_ENV, which would deploy another environment than every other step reads", async () => {
    const { steps, calls } = fakes();
    const result = await run([], { steps, env: { CLOUDFLARE_ENV: "staging" } });
    expect([result.exits, result.err.join("\n").includes("env.staging"), calls]).toEqual([[1], true, []]);
  });
});

describe("forge cf apply — the dry run", () => {
  it("prints the whole plan, then exits 1 when --commit would stop", async () => {
    const { steps, calls } = fakes({ sync: failing("no token") });
    const result = await run([], { steps });
    const text = result.out.join("\n");
    expect([calls, result.exits]).toEqual([NAMES, [1]]);
    expect(NAMES.every((name, index) => text.includes(`${index + 1}. forge ${name}`))).toBe(true);
    expect(text).toContain("--commit would stop at step 2, `forge sync`");
  });

  it("exits 0 on a plan with nothing blocked", async () => {
    const { steps } = fakes();
    const result = await run([], { steps });
    expect([result.exits, result.out.join("\n").includes("Re-run with --commit to apply")]).toEqual([[], true]);
  });

  it("prints one JSON document under --json, its steps in order", async () => {
    const { steps } = fakes();
    const result = await run(["--json"], { steps });
    const parsed = JSON.parse(result.out.join("\n")) as { committed: boolean; steps: { step: string }[] };
    expect([parsed.committed, parsed.steps.map((step) => step.step)]).toEqual([false, NAMES]);
  });
});

describe("forge cf apply --commit", () => {
  it("fails naming the step it stopped at and the steps not run, after printing the steps before it", async () => {
    const { steps, calls } = fakes({ sync: failing("a row reads would-adopt") });
    const result = await run(["--commit"], { steps, env: { WORKERS_CI: "1" } });
    expect([calls, result.exits]).toEqual([["secrets", "sync"], [1]]);
    expect(result.out[0]).toContain("secrets section");
    expect(result.err.join("\n")).toContain(
      "forge cf apply stopped at step 2, `forge sync`: a row reads would-adopt; not run: 3. forge zone, 4. forge migrate, 5. forge deploy",
    );
  });

  it("closes a passing run with how many steps passed", async () => {
    const { steps } = fakes();
    const result = await run(["--commit"], { steps, env: { WORKERS_CI: "1" } });
    expect([result.exits, result.out.at(-1)]).toEqual([[], "applied: 5 steps passed"]);
  });
});

describe("forge cf apply — its flags", () => {
  it("takes only its own flags, none of sync's write switches and no --env", () => {
    const command = createApplyCommand();
    expect([command.flags === DEPLOY_VERB_FLAGS.apply, Object.keys(command.flags)]).toEqual([
      true,
      ["config", "secrets", "site", "commit", "json"],
    ]);
  });
});
