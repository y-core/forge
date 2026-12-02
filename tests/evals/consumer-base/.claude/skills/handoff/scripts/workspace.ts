// `bun .claude/skills/handoff/scripts/workspace.ts [task <id> [--from main] | review <id> <tip>]` — prints the clone under ~/work, or a task or review worktree of it.
import process, { argv, exit } from "node:process";

import { workspaceScript } from "@y-core/forge/warden";

exit(workspaceScript(argv.slice(2), { cwd: process.cwd() }));
