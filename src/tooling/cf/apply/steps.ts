import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process, { exit } from "node:process";

import { CliError } from "../../cli/errors";
import type { CliContext, SpawnSync } from "../../cli/types";
import { PLAIN } from "../../term/color";
import { buildSyncSections, commitSyncConfig, isRunFailing, reconcileSyncAccount } from "../account/commands";
import type { SyncReport } from "../account/types";
import { inWorkersBuilds, runDeployVerb } from "../dev/deploy";
import type { JudgedRun } from "../dev/types";
import { readDeployedSecretStatus } from "../secrets/commands";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { BUILD_DEPLOY_STEP, describeSecretStatus } from "../secrets/status";
import type { TableSection } from "../types";
import { buildZoneSections, describeZoneReport, loadSiteConfigModule, reconcileZone, zoneRunFailed } from "../zone/commands";
import type { ApplyCommandDeps, ApplyInput, ApplyMigrate, ApplyStep, ApplyStepOutcome } from "./types";

function secretsStep(deps: ApplyCommandDeps): ApplyStep {
  const remote = {
    ...(deps.remote?.fetch === undefined ? {} : { fetch: deps.remote.fetch }),
    ...(deps.remote?.env === undefined ? {} : { env: deps.remote.env }),
  };
  return {
    name: "secrets",
    command: "forge cf secret status --remote --check",
    run: async (input) => {
      const report = await readDeployedSecretStatus(input.root, { config: input.config, secrets: input.secrets, env: undefined }, remote);
      if (report === undefined) {
        return { kind: "skipped", reason: `no secrets declaration at ${input.secrets ?? SECRETS_MODULE_DEFAULT} beside the config` };
      }
      const sections = [describeSecretStatus(report)];
      const n = report.blocking;
      if (n === 0) return { kind: "done", sections, report };
      const reason = `${n} provided secret${n === 1 ? " is" : "s are"} missing or invalid on the deployed Worker, which only a person sets`;
      return { kind: "failing", reason, sections, report };
    },
  };
}

function writtenSection(path: string, edits: number): TableSection {
  return { title: `Updated ${path}`, rows: [], footers: [`${edits} value${edits === 1 ? "" : "s"} spliced in; every other byte is unchanged`] };
}

function syncStep(): ApplyStep {
  return {
    name: "sync",
    command: "forge cf sync --commit",
    run: async (input) => {
      const pass = await reconcileSyncAccount({
        config: input.config,
        commit: input.commit,
        ...(input.secrets === undefined ? {} : { secrets: input.secrets }),
      });
      const sections = buildSyncSections(pass.report.results, pass.report.prefix, pass.report.notes, input.style);
      let write: ReturnType<typeof commitSyncConfig>;
      try {
        write = commitSyncConfig(pass, false);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        return { kind: "failing", reason: error.message, sections, report: pass.report };
      }
      if (write?.written) sections.push(writtenSection(write.path, write.edits));
      const report: SyncReport =
        write === undefined
          ? pass.report
          : { ...pass.report, configWrite: { path: write.path, edits: write.edits, rewritten: Boolean(write.lost) } };
      if (!isRunFailing(pass.report.results, true)) return { kind: "done", sections, report };
      const reason = "a row above reads error, refused, or adopt on --commit --adopt, and apply never passes --adopt";
      return { kind: "failing", reason, sections, report };
    },
  };
}

/** The site config the zone step reads when `--site` is not given. */
const SITE_CONFIG_DEFAULT = "config/site.config.ts";

function zoneStep(): ApplyStep {
  return {
    name: "zone",
    command: "forge cf sync zone --commit",
    run: async (input) => {
      const site = input.site ?? SITE_CONFIG_DEFAULT;
      if (!existsSync(resolve(input.root, site))) {
        if (input.site === undefined) return { kind: "skipped", reason: `no site config at ${site}` };
        return { kind: "failing", reason: `No site config at ${site}, the path --site names`, sections: [], report: undefined };
      }
      if ((await loadSiteConfigModule(input.root, site)).zone === null) return { kind: "skipped", reason: `${site} declares no \`zone\`` };
      const run = await reconcileZone({ config: site, wrangler: input.config, commit: input.commit }, input.root);
      const sections = buildZoneSections(run, input.style);
      const report = describeZoneReport(run);
      if (!zoneRunFailed(run)) return { kind: "done", sections, report };
      return { kind: "failing", reason: "a phase above could not be read or written", sections, report };
    },
  };
}

function migrateStep(migrate: ApplyMigrate): ApplyStep {
  return {
    name: "migrate",
    command: "forge db migrate --target remote --yes",
    run: async (input) => {
      const outcome = await migrate({ commit: input.commit, root: input.root, config: input.config, ctx: input.ctx });
      if (outcome.kind === "skipped") return { kind: "skipped", reason: outcome.reason };
      const names = outcome.kind === "planned" ? outcome.pending : outcome.applied;
      const section: TableSection = {
        title: `Migrations — ${outcome.database} (${outcome.target})`,
        note: input.commit ? "applied by this run" : "applied in order by --commit, forward-only, under a Time Travel bookmark",
        rows: names.map((name) => ({ Migration: name })),
        footers: names.length === 0 ? [`${outcome.database} is up to date`] : [],
      };
      return { kind: "done", sections: [section], report: outcome };
    },
  };
}

const spawnWithNode: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

function spawnToStderr(spawn: SpawnSync | undefined): SpawnSync {
  return (command, args, options) => (spawn ?? spawnWithNode)(command, args, { ...options, stdio: ["ignore", 2, 2] });
}

function contextToStderr(ctx: CliContext | undefined): CliContext {
  const stderr = ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`));
  return { io: { stdout: stderr, stderr, exit: ctx?.io.exit ?? exit }, out: ctx?.err ?? PLAIN, err: ctx?.err ?? PLAIN, width: ctx?.width ?? 80 };
}

function judgedRun(input: ApplyInput, deps: ApplyCommandDeps, check: boolean): JudgedRun {
  return { env: undefined, config: input.config, check, secrets: input.secrets, verbOnly: [], root: input.root, remote: deps.remote ?? {} };
}

async function judgeBundle(input: ApplyInput, deps: ApplyCommandDeps): Promise<ApplyStepOutcome> {
  let code: number;
  try {
    code = await runDeployVerb(judgedRun(input, deps, true), contextToStderr(input.ctx), spawnToStderr(deps.spawn));
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { kind: "failing", reason: error.message, sections: [], report: undefined };
  }
  if (code === 0) return { kind: "done", sections: [], report: { code } };
  return { kind: "failing", reason: `wrangler exited ${code} building the bundle to judge`, sections: [], report: { code } };
}

function deployStep(deps: ApplyCommandDeps): ApplyStep {
  return {
    name: "deploy",
    command: "forge cf deploy",
    preflight: (input) =>
      inWorkersBuilds(input.processEnv)
        ? null
        : `\`forge cf apply --commit\` deploys only as a Workers Builds command (WORKERS_CI=1), and this process is not one; an app is deployed only by Workers Builds: ${BUILD_DEPLOY_STEP}. \`forge cf apply\` without --commit prints the plan here and changes nothing`,
    judge: (input) => judgeBundle(input, deps),
    run: async (input) => {
      if (input.commit) {
        const code = await runDeployVerb(judgedRun(input, deps, false), input.ctx, deps.spawn);
        if (code === 0) return { kind: "done", sections: [], report: { code } };
        return { kind: "failing", reason: `wrangler exited ${code}`, sections: [], report: { code } };
      }
      const workersBuilds = inWorkersBuilds(input.processEnv);
      const line = workersBuilds
        ? "--commit judges the bundle before the migrate step, then runs `wrangler deploy`"
        : `--commit is refused here: only Workers Builds (WORKERS_CI=1) deploys — ${BUILD_DEPLOY_STEP}`;
      const sections: TableSection[] = [{ title: "Deploy", rows: [], footers: [line] }];
      const judged = await judgeBundle(input, deps);
      if (judged.kind === "failing") return { kind: "failing", reason: judged.reason, sections, report: { workersBuilds } };
      return { kind: "done", sections, report: { workersBuilds } };
    },
  };
}

export function createApplySteps(deps: ApplyCommandDeps): ApplyStep[] {
  return [secretsStep(deps), syncStep(), zoneStep(), ...(deps.migrate === undefined ? [] : [migrateStep(deps.migrate)]), deployStep(deps)];
}
