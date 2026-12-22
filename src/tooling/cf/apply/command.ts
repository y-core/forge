import { resolve } from "node:path";
import process, { exit } from "node:process";

import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { CommandBase } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { DEPLOY_VERB_FLAGS } from "../dev/deploy";
import { locateWorkerConfig } from "../dev/unarmed";
import { renderApplyReport, renderApplyStep, summarizeApply, toApplyJson } from "./plan";
import { runApply } from "./runner";
import { createApplySteps } from "./steps";
import type { ApplyCommandDeps, ApplyInput, ApplyReport } from "./types";

function describeStop(report: ApplyReport): string {
  const position = report.steps.findIndex((step) => step.step === report.stoppedAt);
  const stopped = report.steps[position];
  const notRun = report.steps.flatMap((step, index) => (step.status === "not-run" ? [`${index + 1}. ${step.command}`] : []));
  const rest = notRun.length === 0 ? "" : `; not run: ${notRun.join(", ")}`;
  return `forge cf apply stopped at step ${position + 1}, \`${stopped?.command ?? ""}\`: ${stopped?.detail ?? ""}${rest}`;
}

/** The `forge cf apply` command: plans every reconcile-and-deploy step, or with `--commit` runs them in order. @internal */
export function createApplyCommand(deps: ApplyCommandDeps = {}): CommandBase {
  return createCommand({
    name: "apply",
    description:
      "Reconcile and deploy production in one ordered run: secret status --remote --check, sync --commit, sync zone --commit (when the site config declares a zone), db migrate --target remote --yes (when wired and the config declares D1), then deploy, with the bundle judged before the migrate step. Without --commit, print one combined plan anywhere and change nothing; exits 1 when --commit would stop. With --commit, only as a Workers Builds command (WORKERS_CI=1), stopping at the first step that fails. It never passes --adopt, --force or --prune",
    flags: DEPLOY_VERB_FLAGS.apply,
    args: { kind: "none" },
    run: async (_args, flags, ctx) => {
      if (flags.json && flags.commit) {
        throw new CliError(
          "invalid-args",
          "--json prints the plan; --commit streams each step's output and wrangler's, which no one document can hold",
        );
      }
      const processEnv = deps.remote?.env ?? process.env;
      if ((processEnv.CLOUDFLARE_ENV ?? "") !== "") {
        throw new CliError(
          "invalid-args",
          `CLOUDFLARE_ENV selects env.${processEnv.CLOUDFLARE_ENV}, and forge cf apply reconciles and deploys production, the top-level Worker; unset it`,
        );
      }
      const root = deps.cwd ?? process.cwd();
      const located = locateWorkerConfig(root, flags.config || undefined);
      if ("message" in located) throw new CliError("invalid-args", [located.message, ...located.detail].join("\n"));

      const input: ApplyInput = {
        commit: Boolean(flags.commit),
        root,
        config: resolve(root, located.file),
        secrets: flags.secrets || undefined,
        site: flags.site || undefined,
        processEnv,
        style: flags.json ? stylePlain : (ctx?.out ?? stylePlain),
        ctx,
      };
      const steps = deps.steps ?? createApplySteps(deps);
      const stdout = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));
      const options = { style: input.style, ...(ctx === undefined ? {} : { width: ctx.width }) };

      if (input.commit) {
        const report = await runApply(input, steps, (step, position) => stdout(`${renderApplyStep(step, position, options)}\n`));
        if (report.stoppedAt !== undefined) throw new CliError("external", describeStop(report));
        stdout(summarizeApply(report));
        return;
      }
      const report = await runApply(input, steps);
      stdout(flags.json ? JSON.stringify(toApplyJson(report), null, 2) : renderApplyReport(report, options));
      if (report.steps.some((step) => step.status === "blocked")) (ctx?.io.exit ?? exit)(1);
    },
  });
}
