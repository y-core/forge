// `bun .claude/skills/push/scripts/push.ts status <X> --reviewed <id>=<tip> …`, `… push <X> --subject <s> --reviewed <id>=<tip> … [--full --checked <sha>] [--structure-approved]` or `… clean [--ids a,b]` — see the skill.
import process, { argv, exit } from "node:process";

import { pushScript } from "@y-core/forge/warden";

exit(pushScript(argv.slice(2), { cwd: process.cwd() }));
