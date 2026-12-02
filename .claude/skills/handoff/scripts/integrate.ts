// `bun .claude/skills/handoff/scripts/integrate.ts <task-id>=<reviewed tip> --subject "<task summary>"` — lands one reviewed task on dev.
import process, { argv, exit } from "node:process";

import { integrateScript } from "@y-core/forge/warden";

exit(integrateScript(argv.slice(2), { cwd: process.cwd() }));
