import { basename, dirname, relative, resolve } from "node:path";

import { assessSecretValues, listRootSlots } from "../../../config/secrets";
import type { ProvidedSecretDefinition, SecretDefinitions } from "../../../config/types";
import { renderTable } from "../../term/table";
import type { TableOptions, TableRow, TableSection } from "../../term/types";
import type { WranglerConfig } from "../types";
import { describeSecretsProblem, describeSettlement, isSettledBySync, assessSecretsConfig, SECRETS_SYNC_ALTERNATIVE } from "./config";
import { describeLocalSecretsRemedy, localSecretPaths, localSecretsExposure, readDeclaredProvided, readGenerated, readProvided } from "./local";
import { detectStraySecretFiles } from "./stray";
import type {
  LocalSecretsProblem,
  SecretsConfigProblem,
  SecretsPlan,
  SecretsPlanRow,
  SecretStatusReport,
  SecretStatusRow,
  SecretStatusState,
  ServedSecrets,
  StraySecretFile,
} from "./types";

const SANDBOX_NOTE = "use a sandbox or least-scope key: any agent in this workspace can read a dev value";
const SETTLED: ReadonlySet<SecretStatusState> = new Set(["ok", "generated-on-first-run", "optional-absent"]);
const REMOTE_SETTLED: ReadonlySet<SecretStatusState> = new Set(["ok", "unverified", "stale", "optional-absent"]);
const HOST_ONLY = "on the host or in the dashboard, never in a workspace";

function targetFlag(env: string | null): string {
  return env === null ? "--remote" : `--env ${env}`;
}

/** The command that sets the provided secret `name`, locally when `env` is undefined, else on the deployed Worker it names. @internal */
export function secretSetCommand(name: string, env?: string | null): string {
  return env === undefined ? `forge cf secret set ${name}` : `forge cf secret set ${name} ${targetFlag(env)}`;
}

/** The `forge cf sync --commit` that settles one environment's Worker. @internal */
export function describeSyncCommand(env: string | null): string {
  return env === null ? "forge cf sync --commit" : `forge cf sync --env ${env} --commit`;
}

/** How the app's current commit is deployed: only by Workers Builds, from a push to the branch the Worker's build is connected to. @internal */
export const BUILD_DEPLOY_STEP = "push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard";

/** The flag that deletes the stale deployed name `name`: `--prune-key` for key material, a `{ROOT}_A`/`{ROOT}_B` slot or a `*_KEY_RING`, else `--prune`. @internal */
export function pruneFlag(name: string): "--prune" | "--prune-key" {
  return /^[A-Z][A-Z0-9_]*_[AB]$/.test(name) || /^[A-Z][A-Z0-9_]*_KEY_RING$/.test(name) ? "--prune-key" : "--prune";
}

interface StatusPaths {
  readonly appDir: string;
  readonly provided: string;
}

function slotRow(slot: string, root: string, state: SecretStatusState): SecretStatusRow {
  if (state === "missing")
    return { name: slot, kind: "root", root, state: "generated-on-first-run", next: ["run `forge cf dev`, which generates it"] };
  const next = state === "ok" ? [] : ["run `forge cf dev`, which replaces it"];
  return { name: slot, kind: "root", root, state, next };
}

function providedRow(name: string, definition: ProvidedSecretDefinition<unknown>, state: SecretStatusState, at: StatusPaths): SecretStatusRow {
  if (state === "ok") return { name, kind: "provided", root: null, state, next: [] };
  if (state === "missing" && definition.optional === true) return { name, kind: "provided", root: null, state: "optional-absent", next: [] };
  const file = at.provided;
  const fix = state === "invalid" ? `replace ${name} in ${file}: its value fails the declared schema` : `run \`${secretSetCommand(name)}\``;
  const egress = definition.host === undefined ? [] : [`devctl egress allow --for ${basename(at.appDir)} --apply ${definition.host}`];
  return { name, kind: "provided", root: null, state, next: [`source: ${definition.source}`, fix, SANDBOX_NOTE, ...egress] };
}

const PROBLEM_STATES: Readonly<Record<LocalSecretsProblem["kind"], SecretStatusState>> = {
  "loose-permissions": "loose-permissions",
  "undeclared-provided": "undeclared",
  malformed: "invalid",
  tracked: "tracked",
  unignored: "unignored",
  "git-failed": "git-failed",
};

function problemRow(problem: LocalSecretsProblem, appDir: string): SecretStatusRow {
  const name = relative(appDir, problem.path);
  return { name, kind: "file", root: null, state: PROBLEM_STATES[problem.kind], next: [...describeLocalSecretsRemedy(problem, appDir)] };
}

function strayNext(stray: StraySecretFile, name: string, providedPath: string): string[] {
  switch (stray.reason) {
    case "dev-vars":
    case "secrets-local-json":
      return [`move each provided value it holds to ${providedPath}`, `delete ${name}: forge never reads it`];
    case "env-holds-slot":
      return [`delete the ${stray.key} line from ${name}: \`forge cf dev\` generates it`];
    case "env-holds-secret":
      return [`move ${stray.key} to ${providedPath}`, `delete the ${stray.key} line from ${name}`];
    case "env-holds-var":
      return [`delete the ${stray.key} line from ${name}: \`vars\` in the wrangler config supplies it`];
    case "env-unreadable":
      return [`delete ${name}: it links to nothing`];
  }
}

function strayRow(stray: StraySecretFile, at: StatusPaths): SecretStatusRow {
  const name = relative(at.appDir, stray.file);
  return { name, kind: "file", root: null, state: "stray", next: strayNext(stray, name, at.provided) };
}

function unboundRow(row: SecretStatusRow, optional: boolean, served: ServedSecrets, at: StatusPaths): SecretStatusRow {
  if (row.state !== "ok" || served.required.has(row.name)) return row;
  const next =
    optional && !served.local
      ? `\`forge cf dev\` serves a block a deploy reads, whose \`secrets.required\` lists no optional secret: serve \`env.dev\` (declare it, or set \`dev.env\` in .forge/settings.json), or remove it from ${at.provided}`
      : `add \`${row.name}\` to the served block's \`secrets.required\`, since wrangler binds no other secret from forge cf dev's environment; ${SECRETS_SYNC_ALTERNATIVE}`;
  return { ...row, state: "unbound", next: [next] };
}

function uniqueProblems(problems: readonly LocalSecretsProblem[]): LocalSecretsProblem[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = `${problem.kind}:${problem.path}:${"key" in problem ? problem.key : ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One row per declared secret binding, `unbound` where the block `forge cf dev` serves would not bind it, each local secrets file at fault and each stray secret file beside the config, with the steps left. @internal */
export function assessLocalSecrets(input: {
  configPath: string;
  definitions: SecretDefinitions;
  config: WranglerConfig;
  served: ServedSecrets;
}): SecretStatusReport {
  const { configPath, definitions, config, served } = input;
  const appDir = dirname(resolve(configPath));
  const at: StatusPaths = { appDir, provided: relative(appDir, localSecretPaths(configPath).provided) };
  const generated = readGenerated(configPath);
  const provided = readProvided(configPath, definitions);
  const providedValues = provided.ok ? provided.data : readDeclaredProvided(configPath, definitions);
  const values = { ...(generated.ok ? generated.data : {}), ...providedValues };
  const states = assessSecretValues(definitions, values);
  const secretRows = Object.entries(definitions).flatMap(([name, definition]): SecretStatusRow[] => {
    if (definition.kind === "provided") {
      const row = providedRow(name, definition, states.get(name) ?? "missing", at);
      return [unboundRow(row, definition.optional === true, served, at)];
    }
    return listRootSlots(name).map((slot) => unboundRow(slotRow(slot, name, states.get(slot) ?? "missing"), false, served, at));
  });
  const problems = uniqueProblems([
    ...localSecretsExposure(configPath),
    ...(generated.ok ? [] : generated.error),
    ...(provided.ok ? [] : provided.error),
  ]);
  const fileRows = [
    ...problems.map((problem) => problemRow(problem, appDir)),
    ...detectStraySecretFiles(appDir, definitions, config).map((stray) => strayRow(stray, at)),
  ];
  const rows = [...secretRows, ...fileRows];
  const remaining = rows.filter((row) => !SETTLED.has(row.state)).length;
  return { target: { kind: "local" }, rows, steps: [], remaining, blocking: remaining };
}

function planRows(row: SecretsPlanRow, definitions: SecretDefinitions, env: string | null): SecretStatusRow[] {
  const sync = `run \`${describeSyncCommand(env)}\``;
  switch (row.kind) {
    case "root":
      return listRootSlots(row.name).map((slot): SecretStatusRow => {
        const missing = row.missing.includes(slot);
        return {
          name: slot,
          kind: "root",
          root: row.name,
          state: missing ? "missing" : "ok",
          next: missing ? [`${sync}, which generates it`] : [],
        };
      });
    case "provided": {
      if (row.present) return [{ name: row.name, kind: "provided", root: null, state: "unverified", next: [] }];
      if (row.optional) return [{ name: row.name, kind: "provided", root: null, state: "optional-absent", next: [] }];
      const definition = definitions[row.name] as ProvidedSecretDefinition<unknown>;
      const next = [`source: ${definition.source}`, `run \`${secretSetCommand(row.name, env)}\` ${HOST_ONLY}`];
      return [{ name: row.name, kind: "provided", root: null, state: "missing", next }];
    }
    case "stale":
      return [
        {
          name: row.name,
          kind: "deployed",
          root: null,
          state: "stale",
          next: [
            `kept: no declaration holds it; once nothing reads it, run \`${describeSyncCommand(env)} ${pruneFlag(row.name)} ${row.name}\`, which deletes it`,
          ],
        },
      ];
  }
}

function problemName(problem: SecretsConfigProblem): string {
  switch (problem.kind) {
    case "no-secrets-block":
      return "secrets";
    case "missing-slot":
      return problem.slot;
    case "bad-selector":
      return problem.selector;
    case "unrequired":
    case "undeclared":
    case "optional-required":
    case "var-shadows-secret":
      return problem.name;
  }
}

interface Drift {
  readonly problem: SecretsConfigProblem;
  readonly byHand: string | undefined;
}

function driftRow({ problem, byHand }: Drift, env: string | null): SecretStatusRow {
  const fix = byHand ?? `run \`${describeSyncCommand(env)}\`, which rewrites it`;
  return { name: problemName(problem), kind: "config", root: null, state: "drift", next: [describeSecretsProblem(problem), fix] };
}

function remoteSteps(plan: SecretsPlan, drift: readonly Drift[], definitions: SecretDefinitions): string[] {
  const { env } = plan.target;
  const drafts = plan.workerExists ? "" : "; this drafts the Worker, which does not exist yet";
  const provided = plan.rows.flatMap((row) => {
    if (row.kind !== "provided" || row.present || row.optional) return [];
    const { source } = definitions[row.name] as ProvidedSecretDefinition<unknown>;
    return [`${row.name} — source: ${source}; then run \`${secretSetCommand(row.name, env)}\` ${HOST_ONLY}${drafts}`];
  });
  const syncs = plan.generate.length > 0 || plan.remove.length > 0 || drift.some(({ byHand }) => byHand === undefined);
  const edits = drift.flatMap(({ byHand }) => (byHand === undefined ? [] : [byHand]));
  return [...provided, ...edits, ...(syncs ? [`run \`${describeSyncCommand(env)}\``] : []), `deploy it: ${BUILD_DEPLOY_STEP}`];
}

/** One row per declared slot and provided secret of a deployed Worker, each stale name and each config drift in its block, and the ordered steps that make it ready to deploy. @internal */
export function assessRemoteSecrets(input: { plan: SecretsPlan; definitions: SecretDefinitions; config: WranglerConfig }): SecretStatusReport {
  const { plan, definitions, config } = input;
  const { env, prefix, scriptName } = plan.target;
  const drift = assessSecretsConfig(config, definitions)
    .filter((problem) => problem.prefix === prefix)
    .map((problem): Drift => ({
      problem,
      byHand: isSettledBySync(problem, config, definitions) ? undefined : describeSettlement(problem, config, definitions),
    }));
  const rows = [...plan.rows.flatMap((row) => planRows(row, definitions, env)), ...drift.map((entry) => driftRow(entry, env))];
  return {
    target: { kind: "remote", env, scriptName, workerExists: plan.workerExists },
    rows,
    steps: remoteSteps(plan, drift, definitions),
    remaining: rows.filter((row) => !REMOTE_SETTLED.has(row.state)).length,
    blocking:
      rows.filter((row) => row.kind === "provided" && row.state === "missing").length + drift.filter(({ byHand }) => byHand !== undefined).length,
  };
}

function kindCell(row: SecretStatusRow): string {
  return row.root === null ? row.kind : `${row.kind} ${row.root}`;
}

function statusRows(report: SecretStatusReport): TableRow[] {
  return report.rows.map((row) => ({ Name: row.name, Kind: kindCell(row), State: row.state.replaceAll("-", " "), Next: row.next.join("; ") }));
}

/** Renders a secret status report as one titled table section, its verdict as the footers. @internal */
export function describeSecretStatus(report: SecretStatusReport): TableSection {
  const title = report.target.kind === "remote" ? `Deployed secrets — ${report.target.scriptName}` : "Local secrets";
  const rows = statusRows(report);
  const verdict = verdictOf(report)
    .split("\n")
    .filter((line) => line !== "");
  return { title, rows, footers: rows.length === 0 ? ["no secret is declared", ...verdict] : verdict };
}

/** The status report as one table and a closing verdict line: ready, or how many steps remain. @internal */
export function renderSecretStatus(report: SecretStatusReport, options: TableOptions = {}): string {
  const rows = statusRows(report);
  const table = rows.length === 0 ? "no secret is declared" : renderTable(rows, { ...options, wrap: ["Next"] });
  return `${table}\n${verdictOf(report)}`;
}

function verdictOf(report: SecretStatusReport): string {
  const n = report.remaining;
  const { target } = report;
  if (target.kind === "local") {
    return n === 0
      ? "ready: every declared secret is set locally"
      : `${n} step${n === 1 ? " remains" : "s remain"} before \`forge cf dev\` will start`;
  }
  const steps = report.steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
  const verdict =
    n === 0
      ? `ready: every declared secret is set on ${target.scriptName}`
      : `${n} row${n === 1 ? " stands" : "s stand"} between ${target.scriptName} and a deploy, ${report.blocking} of them only a person can settle`;
  return `${steps}\n${verdict}`;
}
