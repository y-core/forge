import { basename, dirname, relative, resolve } from "node:path";

import { secretValueStates } from "../../../config/secrets";
import type { ProvidedSecretDefinition, SecretDefinitions } from "../../../config/types";
import { renderTable } from "../table";
import type { TableOptions, WranglerConfig } from "../types";
import { describeSecretsProblem, judgeSecretsConfig } from "./config";
import { localSecretPaths, readDeclaredProvided, readGenerated, readProvided } from "./local";
import { detectStraySecretFiles } from "./stray";
import type {
  LocalSecretsProblem,
  SecretsConfigProblem,
  SecretsPlan,
  SecretsPlanRow,
  SecretStatusReport,
  SecretStatusRow,
  SecretStatusState,
  StraySecretFile,
} from "./types";

const SANDBOX_NOTE = "use a sandbox or least-scope key: any agent in this workspace can read a dev value";
const SETTLED: ReadonlySet<SecretStatusState> = new Set(["ok", "generated-on-first-run"]);
const REMOTE_SETTLED: ReadonlySet<SecretStatusState> = new Set(["ok", "unverified"]);
const HOST_ONLY = "on the host or in the dashboard, never in a workspace";

/** The flag a `forge cf secret` verb names a deployed target by: `--env X`, or `--remote` for the top level. */
function targetFlag(env: string | null): string {
  return env === null ? "--remote" : `--env ${env}`;
}

/** The command that sets the provided secret `name`, locally when `env` is undefined, else on the deployed Worker it names. @internal */
export function secretSetCommand(name: string, env?: string | null): string {
  return env === undefined ? `forge cf secret set ${name}` : `forge cf secret set ${name} ${targetFlag(env)}`;
}

function syncCommand(env: string | null): string {
  return env === null ? "forge cf sync --commit" : `forge cf sync --env ${env} --commit`;
}

function deployCommand(env: string | null): string {
  return env === null ? "forge cf deploy" : `forge cf deploy -- --env ${env}`;
}

/** The app's directory, and the provided-values file as a path relative to it. */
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
  const file = at.provided;
  const fix = state === "invalid" ? `replace ${name} in ${file}: its value fails the declared schema` : `run \`${secretSetCommand(name)}\``;
  const egress = definition.host === undefined ? [] : [`devctl egress allow --for ${basename(at.appDir)} --apply ${definition.host}`];
  return { name, kind: "provided", root: null, state, next: [`source: ${definition.source}`, fix, SANDBOX_NOTE, ...egress] };
}

function problemRow(problem: LocalSecretsProblem, appDir: string): SecretStatusRow {
  const name = relative(appDir, problem.path);
  switch (problem.kind) {
    case "loose-permissions": {
      const mode = problem.mode.toString(8).padStart(3, "0");
      const fix = name.endsWith(".json") ? "chmod 600" : "chmod 700";
      return { name, kind: "file", root: null, state: "loose-permissions", next: [`${fix} ${name}: it is ${mode}, readable beyond its owner`] };
    }
    case "undeclared-provided":
      return { name, kind: "file", root: null, state: "undeclared", next: [`remove ${problem.key} from ${name}: no provided secret declares it`] };
    case "malformed": {
      const what = problem.key === null ? "it is not one JSON object" : `${problem.key} is not a string`;
      return { name, kind: "file", root: null, state: "invalid", next: [`fix ${name}: ${what}`] };
    }
  }
}

function strayNext(stray: StraySecretFile, name: string, providedPath: string): string[] {
  switch (stray.reason) {
    case "dev-vars":
    case "secrets-local-json":
      return [`move each provided value it holds to ${providedPath}`, `delete ${name}: forge never reads it`];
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

function uniqueProblems(problems: readonly LocalSecretsProblem[]): LocalSecretsProblem[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = `${problem.kind}:${problem.path}:${"key" in problem ? problem.key : ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One row per declared secret binding, each local secrets file at fault and each stray secret file beside the config, with the steps left; never a value. @public */
export function localSecretStatus(input: { configPath: string; definitions: SecretDefinitions; config: WranglerConfig }): SecretStatusReport {
  const { configPath, definitions, config } = input;
  const appDir = dirname(resolve(configPath));
  const at: StatusPaths = { appDir, provided: relative(appDir, localSecretPaths(configPath).provided) };
  const generated = readGenerated(configPath);
  const provided = readProvided(configPath, definitions);
  // An undeclared key refuses the run, but the declared values beside it are still known, so each is judged as it stands.
  const providedValues = provided.ok ? provided.data : readDeclaredProvided(configPath, definitions);
  const values = { ...(generated.ok ? generated.data : {}), ...providedValues };
  const states = secretValueStates(definitions, values);
  const secretRows = Object.entries(definitions).flatMap(([name, definition]): SecretStatusRow[] => {
    if (definition.kind === "provided") return [providedRow(name, definition, states.get(name) ?? "missing", at)];
    return [`${name}_A`, `${name}_B`].map((slot) => slotRow(slot, name, states.get(slot) ?? "missing"));
  });
  // A malformed `generated.json` is no step of the developer's: `forge cf dev` rewrites it, so its slots read as generated on first run.
  const generatedProblems = generated.ok ? [] : generated.error.filter((problem) => problem.kind !== "malformed");
  const problems = uniqueProblems([...generatedProblems, ...(provided.ok ? [] : provided.error)]);
  const fileRows = [
    ...problems.map((problem) => problemRow(problem, appDir)),
    ...detectStraySecretFiles(appDir, definitions, config).map((stray) => strayRow(stray, at)),
  ];
  const rows = [...secretRows, ...fileRows];
  const remaining = rows.filter((row) => !SETTLED.has(row.state)).length;
  return { target: { kind: "local" }, rows, steps: [], remaining, blocking: remaining };
}

function planRows(row: SecretsPlanRow, definitions: SecretDefinitions, env: string | null): SecretStatusRow[] {
  const sync = `run \`${syncCommand(env)}\``;
  switch (row.kind) {
    case "root":
      return [`${row.name}_A`, `${row.name}_B`].map((slot): SecretStatusRow => {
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
      const definition = definitions[row.name] as ProvidedSecretDefinition<unknown>;
      const next = [`source: ${definition.source}`, `run \`${secretSetCommand(row.name, env)}\` ${HOST_ONLY}`];
      return [{ name: row.name, kind: "provided", root: null, state: "missing", next }];
    }
    case "stale":
      return [{ name: row.name, kind: "deployed", root: null, state: "stale", next: [`${sync}, which deletes it: no declaration holds it`] }];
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
    case "var-shadows-secret":
      return problem.name;
  }
}

function driftRow(problem: SecretsConfigProblem, env: string | null): SecretStatusRow {
  const fix = problem.kind === "var-shadows-secret" ? `remove ${problem.name} from \`vars\`` : `run \`${syncCommand(env)}\`, which rewrites it`;
  return { name: problemName(problem), kind: "config", root: null, state: "drift", next: [describeSecretsProblem(problem), fix] };
}

function remoteSteps(plan: SecretsPlan, drift: readonly SecretsConfigProblem[], definitions: SecretDefinitions): string[] {
  const { env } = plan.target;
  const drafts = plan.workerExists ? "" : "; this drafts the Worker, which does not exist yet";
  const provided = plan.rows.flatMap((row) => {
    if (row.kind !== "provided" || row.present) return [];
    const { source } = definitions[row.name] as ProvidedSecretDefinition<unknown>;
    return [`${row.name} — source: ${source}; then run \`${secretSetCommand(row.name, env)}\` ${HOST_ONLY}${drafts}`];
  });
  const syncs = plan.generate.length > 0 || plan.remove.length > 0 || drift.some((problem) => problem.kind !== "var-shadows-secret");
  return [...provided, ...(syncs ? [`run \`${syncCommand(env)}\``] : []), `deploy with \`${deployCommand(env)}\``];
}

/** One row per declared slot and provided secret of a deployed Worker, each stale name and each config drift in its block, and the ordered steps that make it ready to deploy; never a value. @public */
export function remoteSecretStatus(input: { plan: SecretsPlan; definitions: SecretDefinitions; config: WranglerConfig }): SecretStatusReport {
  const { plan, definitions, config } = input;
  const { env, prefix, scriptName } = plan.target;
  const drift = judgeSecretsConfig(config, definitions).filter((problem) => problem.prefix === prefix);
  const rows = [...plan.rows.flatMap((row) => planRows(row, definitions, env)), ...drift.map((problem) => driftRow(problem, env))];
  return {
    target: { kind: "remote", env, scriptName, workerExists: plan.workerExists },
    rows,
    steps: remoteSteps(plan, drift, definitions),
    remaining: rows.filter((row) => !REMOTE_SETTLED.has(row.state)).length,
    blocking: rows.filter((row) => row.kind === "provided" && (row.state === "missing" || row.state === "invalid")).length,
  };
}

function kindCell(row: SecretStatusRow): string {
  return row.root === null ? row.kind : `${row.kind} ${row.root}`;
}

/** The status report as one table and a closing verdict line: ready, or how many steps remain. @public */
export function renderSecretStatus(report: SecretStatusReport, options: TableOptions = {}): string {
  const rows = report.rows.map((row) => ({
    Name: row.name,
    Kind: kindCell(row),
    State: row.state.replaceAll("-", " "),
    Next: row.next.join("; "),
  }));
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
      : `${n} row${n === 1 ? " stands" : "s stand"} between ${target.scriptName} and a deploy, ${report.blocking} of them a provided value only a person can set`;
  return `${steps}\n${verdict}`;
}
