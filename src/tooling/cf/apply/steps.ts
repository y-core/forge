import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process, { exit } from "node:process";

import { CliError } from "../../cli/errors";
import type { CliContext, SpawnSync } from "../../cli/types";
import { stylePlain } from "../../term/color";
import type { TableSection } from "../../term/types";
import { buildSyncSections, commitSyncConfig, isRunFailing, reconcileSyncAccount } from "../account/commands";
import type { SyncReport } from "../account/types";
import { loadWranglerConfig } from "../config/parse";
import { inWorkersBuilds, judgeDeployVerb, releaseJudgedBuild, uploadJudgedBuild } from "../dev/deploy";
import type { JudgedBuild, JudgedOutcome, JudgedRun } from "../dev/types";
import { readDeployedSecretStatus } from "../secrets/commands";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { BUILD_DEPLOY_STEP, describeSecretStatus } from "../secrets/status";
import { buildZoneSections, describeZoneReport, loadSiteConfigModule, reconcileZone, SITE_CONFIG_DEFAULT, zoneRunFailed } from "../zone/commands";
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
      const reason = `${n} row${n === 1 ? "" : "s"} above need${n === 1 ? "s" : ""} a person before sync can run: a provided value missing on the deployed Worker, or a config edit \`forge cf sync\` cannot make`;
      return { kind: "failing", reason, sections, report };
    },
  };
}

function writtenSection(path: string, edits: number): TableSection {
  return { title: `Updated ${path}`, rows: [], footers: [`${edits} value${edits === 1 ? "" : "s"} spliced in; every other byte is unchanged`] };
}

function syncStep(deps: ApplyCommandDeps): ApplyStep {
  return {
    name: "sync",
    command: "forge cf sync --commit",
    run: async (input) => {
      const pass = await reconcileSyncAccount(
        { config: input.config, env: null, commit: input.commit, ...(input.secrets === undefined ? {} : { secrets: input.secrets }) },
        deps.remote,
      );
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

function zoneStep(deps: ApplyCommandDeps): ApplyStep {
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
      const run = await reconcileZone({ config: site, wrangler: input.config, commit: input.commit }, input.root, deps.remote);
      const sections = buildZoneSections(run, input.style);
      const report = describeZoneReport(run);
      if (!zoneRunFailed(run)) return { kind: "done", sections, report };
      return { kind: "failing", reason: "a phase above could not be read or written", sections, report };
    },
  };
}

const MIGRATE_COMMAND = "forge db migrate --target remote --yes";

function migrateStep(migrate: ApplyMigrate): ApplyStep {
  return {
    name: "migrate",
    command: MIGRATE_COMMAND,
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

function unwiredMigrateStep(): ApplyStep {
  return {
    name: "migrate",
    command: MIGRATE_COMMAND,
    run: async (input) => {
      if ((loadWranglerConfig(resolve(input.root, input.config)).config.d1_databases ?? []).length === 0) {
        return { kind: "skipped", reason: `${input.config} declares no d1_databases` };
      }
      const reason = `${input.config} declares d1_databases, and this \`forge cf\` has no migration runner to apply them before the deploy — build it with \`createCfCommands({ migrate })\`, as the \`forge\` bin does with \`createDeployedMigrate()\``;
      return { kind: "failing", reason, sections: [], report: undefined };
    },
  };
}

const spawnWithNode: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

function spawnToStderr(spawn: SpawnSync | undefined): SpawnSync {
  return (command, args, options) => (spawn ?? spawnWithNode)(command, args, { ...options, stdio: ["ignore", 2, 2] });
}

function contextToStderr(ctx: CliContext | undefined): CliContext {
  const stderr = ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`));
  return {
    io: { stdout: stderr, stderr, exit: ctx?.io.exit ?? exit },
    out: ctx?.err ?? stylePlain,
    err: ctx?.err ?? stylePlain,
    width: ctx?.width ?? 80,
  };
}

function judgedRun(input: ApplyInput, deps: ApplyCommandDeps): JudgedRun {
  // A plan has not run the sync step that generates missing slots, so its deploy step judges the bundle alone; the secrets step reports the rest.
  const judgesSecrets = input.commit;
  return {
    env: undefined,
    config: input.config,
    check: !input.commit,
    secrets: input.secrets,
    judgesSecrets,
    verbOnly: [],
    root: input.root,
    remote: deps.remote ?? {},
  };
}

interface BundleJudgment {
  readonly outcome: ApplyStepOutcome;
  readonly build?: JudgedBuild;
}

async function judgeBundle(input: ApplyInput, deps: ApplyCommandDeps): Promise<BundleJudgment> {
  let judged: JudgedOutcome;
  try {
    judged = await judgeDeployVerb(judgedRun(input, deps), contextToStderr(input.ctx), spawnToStderr(deps.spawn));
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { outcome: { kind: "failing", reason: error.message, sections: [], report: undefined } };
  }
  if (judged.kind === "judged") return { outcome: { kind: "done", sections: [], report: { code: 0 } }, build: judged.build };
  const { code } = judged;
  return { outcome: { kind: "failing", reason: `wrangler exited ${code} building the bundle to judge`, sections: [], report: { code } } };
}

function deployStep(deps: ApplyCommandDeps): ApplyStep {
  let kept: JudgedBuild | undefined;
  const release = (): void => {
    if (kept !== undefined) releaseJudgedBuild(kept);
    kept = undefined;
  };
  const judge = async (input: ApplyInput): Promise<ApplyStepOutcome> => {
    release();
    const { outcome, build } = await judgeBundle(input, deps);
    kept = build;
    return outcome;
  };
  return {
    name: "deploy",
    command: "forge cf deploy",
    preflight: (input) =>
      inWorkersBuilds(input.processEnv)
        ? null
        : `\`forge cf apply --commit\` deploys only as a Workers Builds command (WORKERS_CI=1), and this process is not one; an app is deployed only by Workers Builds: ${BUILD_DEPLOY_STEP}. \`forge cf apply\` without --commit prints the plan here and changes nothing`,
    judge,
    release,
    run: async (input) => {
      if (input.commit) {
        if (kept === undefined) {
          return { kind: "failing", reason: "no judged build to upload, and an unjudged one is never deployed", sections: [], report: undefined };
        }
        const code = uploadJudgedBuild(kept, deps.spawn);
        if (code === 0) return { kind: "done", sections: [], report: { code } };
        return { kind: "failing", reason: `wrangler exited ${code}`, sections: [], report: { code } };
      }
      const workersBuilds = inWorkersBuilds(input.processEnv);
      const line = workersBuilds
        ? "--commit builds and judges the bundle before the migrate step, then uploads that build with `wrangler deploy`"
        : `--commit is refused here: only Workers Builds (WORKERS_CI=1) deploys — ${BUILD_DEPLOY_STEP}`;
      const sections: TableSection[] = [{ title: "Deploy", rows: [], footers: [line] }];
      const judged = await judge(input);
      release();
      if (judged.kind === "failing") return { kind: "failing", reason: judged.reason, sections, report: { workersBuilds } };
      return { kind: "done", sections, report: { workersBuilds } };
    },
  };
}

/** Builds the ordered apply steps; with no migration runner wired, the migrate step fails a config that declares D1 rather than deploy past it. @internal */
export function createApplySteps(deps: ApplyCommandDeps): ApplyStep[] {
  const migrate = deps.migrate === undefined ? unwiredMigrateStep() : migrateStep(deps.migrate);
  return [secretsStep(deps), syncStep(deps), zoneStep(deps), migrate, deployStep(deps)];
}
