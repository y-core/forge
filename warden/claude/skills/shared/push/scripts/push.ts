// `bun .claude/skills/push/scripts/push.ts status [<X>] [--integrated <id>=<X>]`, `… push <X> --subject <s> --checked <X> --integrated <id>=<X> [--structure-approved]`, the same with `--hotfix --reviewed <id>=<tip> …` in place of `--integrated`, `… realign` or `… clean [--ids a,b]` — see the skill.
import process, { argv, exit } from "node:process";

import { pushScript } from "@y-core/forge/warden";

exit(pushScript(argv.slice(2), { cwd: process.cwd() }));
