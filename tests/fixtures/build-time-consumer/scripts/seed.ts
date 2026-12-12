/* dead-code-allow: unreachable-file — `typecheck:build-time-consumer` compiles it, as an application's package script runs it */
import { CliError, createCommand, execute } from "@y-core/forge/tooling/cli";

const seed = createCommand({
  name: "seed",
  description: "Seeds the local database.",
  run: () => {
    if (process.env["CI"] === "true") throw new CliError("invalid-args", `refusing to seed ${import.meta.dir} under CI`);
  },
});

if (import.meta.main) await execute(seed, process.argv);
