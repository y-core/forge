import process from "node:process";

import { createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import type { WorkflowEnv } from "../workflow/git";
import { workspaceScript } from "../workflow/script";

/** Builds `warden workspace [task <id> [--from main] | review <id> <tip>]`: prints the clone under the work root, making or fetching it, or a task or review worktree of it. @internal */
export function createWorkspaceCommand(base: Partial<Pick<WorkflowEnv, "cwd" | "workRoot">> = {}): CommandBase {
  return createCommand({
    name: "workspace",
    description:
      "Print the clone under ~/work that agents work in, cloning the host checkout there or fetching it, or a task or review worktree of it",
    flags: { from: { type: "string", description: "With task: cut task/<id> from main (origin/main) instead of dev" } },
    args: { kind: "range", min: 0, max: 3 },
    run: (args, flags) => {
      const from = flags.from === undefined ? [] : ["--from", flags.from];
      const code = workspaceScript([...args, ...from], { cwd: process.cwd(), ...base });
      if (code !== 0) throw new CliError(code === 2 ? "invalid-args" : "external", "workspace stopped");
    },
  });
}
