import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { splitList } from "../../cli/parse";
import type { CliContext } from "../../cli/types";
import { PLAIN } from "../../term/color";
import type { Colorize } from "../../term/types";
import { WORKERS_SCRIPTS_EDIT_PERMISSION } from "../api/endpoints";
import { resolveCfAuth } from "../auth";
import { listDeployments, readDeployment } from "../config/environment";
import { loadWranglerConfig } from "../config/parse";
import type { WriteOutcome } from "../config/types";
import { writeWranglerConfig } from "../config/write";
import { SYNC_KINDS } from "../kinds/kinds";
import { describeSecretsProblem, repairSecretsConfig, assessSecretsConfig } from "../secrets/config";
import { loadSecretDeclaration } from "../secrets/declaration";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { LOCAL_ENVIRONMENT, resolvePruneNames } from "../secrets/remote";
import { renderSections } from "../table";
import { refusePagesConfig, WORKER_SURFACE } from "../target";
import type { TableOptions, TableSection } from "../types";
import type { PrefixStrategy, ResolvedPrefix, ResourceType, SyncAction, SyncNote, SyncResult, WranglerConfig } from "../types";
import { ACTION_LABELS, RESOURCE_TYPES } from "../types";
import { syncBindings } from "./engine";
import { buildHandlers } from "./handlers/registry";
import type { SyncPass, SyncReport } from "./types";

/** The flags of `cf sync`, which reports by default and changes nothing without `--commit`. */
const SYNC_FLAGS = {
  config: { type: "string" as const, short: "c", description: "Path to wrangler.jsonc", default: "wrangler.jsonc" },
  env: {
    type: "string" as const,
    short: "e",
    description:
      "Reconcile the secrets of one wrangler environment's Worker. Without it, every environment's but `dev`, which is local-only and refused here",
  },
  commit: {
    type: "boolean" as const,
    description:
      "Apply changes: create missing remote resources and write resolved IDs back into the config. Without this flag nothing is written anywhere",
  },
  force: {
    type: "boolean" as const,
    description:
      "With --commit, permit a whole-file JSON rewrite when comments cannot be preserved. Destroys comments; the run reports what it lost",
  },
  adopt: {
    type: "boolean" as const,
    description:
      "With --commit, bind a resource found by a name this project does not derive: a KV namespace or D1 database not named <PREFIX>_<BINDING> from the project name, or an R2 bucket or queue computed under --prefix or --no-prefix. Its id is written back where it has one",
  },
  prefix: { type: "string" as const, description: "Custom prefix for remote resource names" },
  "no-prefix": { type: "boolean" as const, description: "Disable prefixing (use binding name as-is)" },
  resources: {
    type: "string" as const,
    short: "r",
    multiple: true as const,
    description: "Categories (deploy, commit) or exact resource types to sync. Repeatable, and comma-separated lists are accepted",
  },
  check: {
    type: "boolean" as const,
    description: "Exit non-zero when anything is out of step — pending creates, drift, or names only the remote has. For CI",
  },
  json: { type: "boolean" as const, description: "Print the run as a JSON document instead of a table. The only thing written to stdout" },
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, whose names --commit writes into each \`secrets.required\` with any missing root selector. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
  prune: {
    type: "string" as const,
    multiple: true as const,
    description:
      "Delete this deployed secret that no declaration holds, under --commit; repeatable, comma-separated lists accepted. Key material, a {ROOT}_A/_B slot or a *_KEY_RING, is refused here",
  },
  "prune-key": {
    type: "string" as const,
    multiple: true as const,
    description:
      "Delete this deployed {ROOT}_A/_B slot or *_KEY_RING that no declaration holds, under --commit: every value sealed under it becomes unreadable. Repeatable",
  },
  "prune-resource": {
    type: "string" as const,
    multiple: true as const,
    description:
      "Delete this KV namespace, D1 database, R2 bucket or queue that carries the project prefix and that no deployment declares, under --commit; repeatable, comma-separated lists accepted. A D1 database or R2 bucket also needs --prune-data, and a bucket that still holds objects is refused",
  },
  "prune-data": {
    type: "boolean" as const,
    description:
      "With --prune-resource, permit deleting a D1 database or an empty R2 bucket, which destroys the data in it. Refused in a workspace (IS_SANDBOX=1)",
  },
};

/** The `--resources` categories that name more than one section. */
const COMPOUND_ALIASES: Record<string, readonly string[]> = { commit: ["secrets", "provision"] };

function aliasMap(): Map<string, ResourceType[]> {
  const bySection = new Map(SECTIONS.map((spec) => [spec.alias, typesFor(spec)]));
  const resolved = new Map(bySection);
  for (const [name, parts] of Object.entries(COMPOUND_ALIASES)) {
    resolved.set(
      name,
      parts.flatMap((part) => bySection.get(part) ?? []),
    );
  }
  return resolved;
}

function resourceVocabulary(): string {
  const categories = [...SECTIONS.map((s) => s.alias), ...Object.keys(COMPOUND_ALIASES)];
  return `categories: ${categories.join(", ")}; types: ${RESOURCE_TYPES.join(", ")}`;
}

/** Parses `--resources` into resource types, accepting a category name and rejecting unknown ones. */
export function parseResources(raw: string | readonly string[] | undefined): ResourceType[] | undefined {
  // An empty array is a repeatable flag's absence; `--resources ","` arrives as `[","]` and is
  // still refused as empty.
  if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return undefined;

  const requested = splitList(raw);
  if (requested.length === 0) {
    throw new CliError("invalid-args", `--resources was empty. Valid ${resourceVocabulary()}`);
  }

  const known = new Set<string>(RESOURCE_TYPES);
  const byAlias = aliasMap();

  const unknown = requested.filter((r) => !known.has(r) && !byAlias.has(r));
  if (unknown.length > 0) {
    throw new CliError("invalid-args", `Unknown resource${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Valid ${resourceVocabulary()}`);
  }

  // Deduped: `-r commit,secrets` names `secrets` twice, and the engine's filter would then run
  // that handler twice.
  return [...new Set(requested.flatMap((r) => byAlias.get(r) ?? [r as ResourceType]))];
}

function resolvePrefixStrategy(flags: Record<string, unknown>): PrefixStrategy {
  if (flags["no-prefix"]) return { kind: "none" };
  if (flags.prefix) return { kind: "custom", prefix: flags.prefix as string };
  return { kind: "project-name" };
}

/** One section of the report, grouping rows by the actor that changes them. */
interface SectionSpec {
  title: string;
  /** The word `--resources` accepts for this whole category. */
  alias: string;
  note: string | ((prefix: ResolvedPrefix) => string);
  /** Absent means "everything no other section claimed". */
  types?: ResourceType[];
  presence?: boolean;
  withType?: boolean;
}

const SECTIONS: SectionSpec[] = [
  {
    // The catch-all sits here rather than last: a binding this tool does not yet know about is
    // bound by the deploy, so that is the safe default section for a new one.
    title: "Pushed by the Next Deploy",
    alias: "deploy",
    note: "wrangler.jsonc declared keys; `deploy` writes them, sync only reports",
    withType: true,
  },
  {
    title: "Created by --commit",
    alias: "secrets",
    note: "Root slots generated remotely if missing; a stale name deleted only when --prune or --prune-key names it; nothing overwritten, nothing provided pushed",
    types: ["secrets"],
  },
  {
    title: "Provisioned by --commit",
    alias: "provision",
    note: (prefix) => `Bindings created as ${prefix ? `${prefix}_<BINDING>` : "<BINDING>"} with the id written back into wrangler.jsonc`,
    types: SYNC_KINDS.filter((kind) => kind.sync.merge !== undefined).map((kind) => kind.key),
    withType: true,
  },
  {
    title: "Set by --commit",
    alias: "build",
    note: "Workers Builds variables derived from package.json; --commit creates or overwrites them in each build settings scope",
    types: ["build_vars"],
  },
  {
    title: "Checked, Never Written",
    alias: "ci",
    note: "Workers Builds deploy commands, and each auto-building Preview's own; production must run `forge cf apply --commit` or `forge cf deploy`, and previews and each Preview `forge cf preview` or `forge cf upload`, directly or through a package.json script. --commit never changes them",
    types: ["build_commands"],
    presence: false,
  },
];

/** The resource types one section covers, with the catch-all taking whatever no section claimed. */
function typesFor(spec: SectionSpec): ResourceType[] {
  if (spec.types) return spec.types;
  const claimed = new Set(SECTIONS.flatMap((s) => s.types ?? []));
  return RESOURCE_TYPES.filter((t) => !claimed.has(t));
}

/** Renders a sync action's label in the color its outcome class is shown in. @public */
export function styleAction(action: SyncAction, style: Colorize): string {
  const label = ACTION_LABELS[action];
  switch (action) {
    case "created":
    case "adopted":
    case "updated":
    case "in-sync":
    case "deleted":
      return style.green(label);
    case "would-create":
    case "would-delete":
      return style.cyan(label);
    case "drift":
    case "would-adopt":
    case "remote-only":
    case "unavailable":
    case "missing":
    case "stale":
      return style.yellow(label);
    case "refused":
    case "error":
      return style.red(label);
    case "unverified":
      return style.dim(label);
    default:
      return style.dim(label);
  }
}

/** Whether a run's rows leave it failing: a row the tool could not resolve, or one it declined to write. @public */
export function isRunFailing(results: readonly SyncResult[], committed = false): boolean {
  return results.some((r) => r.action === "error" || r.action === "refused" || (committed && r.action === "would-adopt"));
}

/** `yes` / `no` for a side that was checked, blank for one that was not. */
const presenceCell = (known: boolean | undefined) => (known === undefined ? "" : known ? "yes" : "no");

/** Builds the printable rows for one section, dropping columns that would say nothing. */
function sectionRows(results: SyncResult[], spec: SectionSpec, strip: (detail: string) => string, style: Colorize) {
  const named = results.some((r) => r.remoteName !== undefined && r.remoteName !== r.binding);
  const presence = spec.presence !== false;

  return results.map((r) => ({
    ...(spec.withType ? { Type: r.resourceType } : {}),
    Binding: r.binding,
    ...(named ? { "Remote Name": r.remoteName ?? "" } : {}),
    ...(presence ? { Local: presenceCell(r.local), Remote: presenceCell(r.remote) } : {}),
    Action: styleAction(r.action, style),
    "Remote ID": r.remoteId ?? "",
    Detail: strip(r.detail ?? ""),
  }));
}

/** The rows a reader would act on: neither settled nor left unqueried. */
export function filterPendingRows(results: SyncResult[]): SyncResult[] {
  const settled = new Set<SyncResult["action"]>(["in-sync", "created", "adopted", "updated", "deleted", "unverified", "stale"]);
  return results.filter((r) => !settled.has(r.action) && r.remote !== undefined);
}

export function summarizeCommit(results: SyncResult[]): string {
  const count = (action: SyncResult["action"]) => results.filter((r) => r.action === action).length;
  const updates = results.filter((r) => r.action === "drift" && r.resourceType === "build_vars").length;
  const parts = [[count("would-create"), "create"] as const, [updates, "update"] as const, [count("would-delete"), "delete"] as const]
    .filter(([n]) => n > 0)
    .map(([n, verb]) => `${verb} ${n}`);
  const adoptions = count("would-adopt");

  if (parts.length === 0 && adoptions === 0) return "(status only — nothing was written, and --commit would change nothing here.)";
  const commitClause = parts.length === 0 ? "" : ` --commit would ${parts.join(" and ")}.`;
  const adoptClause = adoptions === 0 ? "" : ` --commit --adopt would adopt ${adoptions}.`;
  return `(status only — nothing was written.${commitClause}${adoptClause} Re-run with --commit to apply.)`;
}

export function buildSyncSections(results: SyncResult[], prefix: ResolvedPrefix, notes: SyncNote[], style: Colorize): TableSection[] {
  // `SyncResult.detail` stays self-describing for programmatic callers, so the surface prefix is
  // stripped here rather than omitted there.
  const surface = `${WORKER_SURFACE} · `;
  const strip = (detail: string) => (detail.startsWith(surface) ? detail.slice(surface.length) : detail);

  return SECTIONS.map((spec) => {
    const types = new Set(typesFor(spec));
    return {
      title: spec.title,
      note: typeof spec.note === "function" ? spec.note(prefix) : spec.note,
      rows: sectionRows(
        results.filter((r) => types.has(r.resourceType)),
        spec,
        strip,
        style,
      ),
      footers: [...new Set(notes.filter((n) => types.has(n.resourceType)).map((n) => n.message))],
    };
  });
}

export function printResults(
  results: SyncResult[],
  scriptName: string,
  prefix: ResolvedPrefix = "",
  notes: SyncNote[] = [],
  options: TableOptions = {},
): void {
  const style = options.style ?? PLAIN;
  if (results.length === 0 && notes.length === 0) {
    console.log("No bindings found.");
    return;
  }

  const sections = buildSyncSections(results, prefix, notes, style);

  console.log(`${style.bold(`${WORKER_SURFACE} · ${scriptName}`)}\n`);
  // `Action` and `Detail` are prose and may wrap; every other column is an identifier, which
  // truncates legibly but is no longer searchable once broken across two lines.
  console.log(renderSections(sections, { ...options, style, wrap: ["Action", "Detail"] }));
}

type LooseFlags = Record<string, string | string[] | boolean | undefined>;

type Declaration = Awaited<ReturnType<typeof loadSecretDeclaration>>;

/** Loads and checks the secrets declaration `--secrets` names beside the config, refusing the run on one `defineSecrets` refuses or that fails to import. */
async function loadCheckedDeclaration(configPath: string, flags: LooseFlags): Promise<Declaration> {
  try {
    return await loadSecretDeclaration(dirname(resolve(configPath)), flags.secrets as string | undefined);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
}

/** The config with its secrets blocks fixed on `--commit`, and a note for each disagreement a run leaves standing or skips. */
function reconcileSecretsConfig(updated: WranglerConfig, definitions: Declaration, commit: boolean): { config: WranglerConfig; notes: SyncNote[] } {
  if (definitions === undefined) {
    const message = `no secrets declaration at ${SECRETS_MODULE_DEFAULT}, so \`secrets.required\` was not checked`;
    return { config: updated, notes: [{ resourceType: "secrets", message }] };
  }
  const config = commit ? repairSecretsConfig(updated, definitions) : updated;
  const notes = assessSecretsConfig(config, definitions).map((problem): SyncNote => ({
    resourceType: "secrets",
    message: describeSecretsProblem(problem),
  }));
  return { config, notes };
}

/** The top level's `account_id`, refused when a deployment the run reconciles resolves another: the top level's bindings are reconciled on every run, `--env` included, and a run reaches one account. */
function syncAccountId(config: WranglerConfig, env: string | undefined): string | undefined {
  const top = readDeployment(config, null);
  const accountId = top.ok ? top.data.effective.account_id : undefined;
  const reconciled = env === undefined ? listDeployments(config).filter((deployment) => deployment.env !== LOCAL_ENVIRONMENT) : [];
  const named = env === undefined ? [] : [readDeployment(config, env)].flatMap((read) => (read.ok ? [read.data] : []));
  const differing = [...reconciled, ...named]
    .filter((deployment) => deployment.env !== null && deployment.effective.account_id !== accountId)
    .map((deployment) => `env.${deployment.env}`);
  if (differing.length === 0) return accountId;
  throw new CliError(
    "invalid-args",
    `${differing.join(", ")} ${differing.length === 1 ? "resolves" : "resolve"} an \`account_id\` the top level does not; one \`forge cf sync\` run reconciles one account, so state \`account_id\` once at the top level, which every environment inherits`,
  );
}

/** Refuses `--env dev` before any request: `dev` is local by definition and never provisioned remotely (BUILD_TOOLING.md §4c). */
function refuseLocalEnvironment(env: string | undefined): void {
  if (env !== LOCAL_ENVIRONMENT) return;
  throw new CliError(
    "invalid-args",
    `\`${LOCAL_ENVIRONMENT}\` is local and never provisioned remotely; run \`forge cf dev\` for it, or drop --env to reconcile production`,
  );
}

export async function reconcileSyncAccount(flags: LooseFlags): Promise<SyncPass> {
  const commit = Boolean(flags.commit);
  if (!commit && flags.force) {
    throw new CliError("invalid-args", "--force only means something alongside --commit, which is what permits a write.");
  }
  if (!commit && flags.adopt) {
    throw new CliError("invalid-args", "--adopt only means something alongside --commit, which is what permits a write.");
  }
  if (commit && flags.check) {
    throw new CliError(
      "invalid-args",
      "--check asks whether anything is pending; --commit applies it. Asking for both is asking whether the change you just made was needed.",
    );
  }
  refuseLocalEnvironment(flags.env as string | undefined);
  const configPath = (flags.config as string) ?? "wrangler.jsonc";

  const resources = parseResources(flags.resources as string[] | undefined);
  // Loaded once, with its source text, so write-back splices offsets computed from
  // bytes it actually validated rather than from a re-read after the API round-trip.
  const loaded = loadWranglerConfig(configPath);
  // Also before the first request: a refused declaration found after `--commit` created
  // resources would abort before their resolved IDs are written back.
  const declaration = await loadCheckedDeclaration(configPath, flags);
  const env = flags.env as string | undefined;
  if (env !== undefined && !readDeployment(loaded.config, env).ok) {
    throw new CliError("invalid-args", `\`${env}\` is not an environment the wrangler config declares`);
  }
  const pruned = resolvePruneNames(declaration, {
    prune: splitList(flags.prune as string[] | undefined),
    pruneKeys: splitList(flags["prune-key"] as string[] | undefined),
  });
  if (!pruned.ok) throw new CliError("invalid-args", pruned.error.join("\n"));
  const prune = pruned.data;
  if (prune.length > 0 && resources !== undefined && !resources.includes("secrets")) {
    throw new CliError("invalid-args", "--prune deletes deployed secrets, and --resources leaves the secrets section out");
  }
  const pruneResources = splitList(flags["prune-resource"] as string[] | undefined);
  if (flags["prune-data"] && pruneResources.length === 0) {
    throw new CliError("invalid-args", "--prune-data only means something alongside --prune-resource, which names what is deleted.");
  }
  if (pruneResources.length > 0 && flags["no-prefix"]) {
    throw new CliError(
      "invalid-args",
      "--prune-resource deletes a resource the project prefix proves is this project's, and under --no-prefix no name proves that",
    );
  }
  const provisionTypes = aliasMap().get("provision") ?? [];
  if (pruneResources.length > 0 && resources !== undefined && !provisionTypes.some((type) => resources.includes(type))) {
    throw new CliError("invalid-args", "--prune-resource deletes provisioned resources, and --resources leaves the provision section out");
  }

  if (commit) refusePagesConfig(loaded.config, loaded.config.name);
  const auth = await resolveCfAuth({ env: process.env, scope: WORKERS_SCRIPTS_EDIT_PERMISSION, accountId: syncAccountId(loaded.config, env) });

  const output = await syncBindings(
    loaded.config,
    // `dryRun` is the engine's word for the same switch: without --commit, handlers
    // read but never write.
    {
      auth,
      dryRun: !commit,
      prefix: resolvePrefixStrategy(flags),
      resources,
      adopt: Boolean(flags.adopt),
      pruneResources,
      pruneData: Boolean(flags["prune-data"]),
    },
    // Rebuilt per invocation so that handlers needing the resolved --config path
    // — the Workers Builds ones, which read the package.json beside it — actually receive it.
    buildHandlers({ configPath, secrets: { definitions: declaration, env, prune } }),
  );

  const secrets = reconcileSecretsConfig(output.updatedConfig, declaration, commit);
  const types = provisionTypes.filter((type) => resources === undefined || resources.includes(type));
  const notes = [...output.notes, ...secrets.notes, ...describeUnmatchedPrune(output.results, pruneResources, types)];

  return {
    report: {
      scriptName: output.scriptName,
      prefix: output.prefix,
      committed: commit,
      results: output.results,
      notes,
      pending: filterPendingRows(output.results).length,
    },
    loaded,
    updated: secrets.config,
    changed: output.configChanged || secrets.config !== output.updatedConfig,
  };
}

export function commitSyncConfig(pass: SyncPass, force: boolean): WriteOutcome | undefined {
  if (!pass.report.committed || !pass.changed) return undefined;
  const write = writeWranglerConfig(pass.loaded, pass.updated, { force });
  if (!write.ok) throw write.error;
  return write.data;
}

async function runSync(flags: LooseFlags, ctx?: CliContext): Promise<void> {
  const commit = Boolean(flags.commit);
  const json = Boolean(flags.json);
  // `--json` selects PLAIN before anything is rendered: the payload is data, and no escape
  // sequence may reach a caller parsing stdout.
  const style = json ? PLAIN : (ctx?.out ?? PLAIN);
  const pass = await reconcileSyncAccount(flags);
  const { results, scriptName, prefix, notes } = pass.report;

  // Absent a context — a direct programmatic call — no width is imposed and the grid is as wide
  // as its content.
  if (!json) printResults(results, scriptName, prefix, notes, { style, ...(ctx === undefined ? {} : { width: ctx.width }) });

  if (!json) {
    const untouched = describeUntouchedZone(process.cwd());
    if (untouched !== null) console.log(`\n${style.dim(untouched)}`);
  }

  let report: SyncReport = pass.report;
  if (!commit) {
    if (!json) console.log(`\n${summarizeCommit(results)}`);
  } else {
    const write = commitSyncConfig(pass, Boolean(flags.force));
    if (write !== undefined) {
      report = { ...pass.report, configWrite: { path: write.path, edits: write.edits, rewritten: Boolean(write.lost) } };

      if (json) {
        // Nothing but the document reaches stdout, or the caller has to parse around it.
      } else if (write.lost) {
        // The one destructive outcome `forge cf sync` has: comments and formatting are gone and cannot
        // be recovered from the file. It is yellow because it is a warning, not a report.
        const { comments, unsupported } = write.lost;
        console.log(`\n${style.yellow(`Rewrote ${write.path} as plain JSON (--force).`)}`);
        console.log(`  lost: ${comments} comment${comments === 1 ? "" : "s"} and all original formatting`);
        console.log(`  changes that could not be spliced: ${unsupported.join(", ")}`);
      } else if (write.written) {
        console.log(
          `\n${style.green(`Updated ${write.path}`)} — ${write.edits} value${write.edits === 1 ? "" : "s"} spliced in; every other byte is unchanged.`,
        );
      }
    }
  }

  if (json) console.log(JSON.stringify(report, null, 2));

  // Signalled without returning early: a failing row must not suppress the
  // write-back of the rows that did resolve.
  if (isRunFailing(results, commit)) process.exitCode = 1;
  else if (flags.check && report.pending > 0) process.exitCode = 1;
}

function describeUnmatchedPrune(results: readonly SyncResult[], names: readonly string[], types: readonly ResourceType[]): SyncNote[] {
  const first = types[0];
  if (first === undefined) return [];
  const orphaned = new Set(results.filter((r) => types.includes(r.resourceType) && r.local === false).map((r) => r.remoteName));
  return names
    .filter((name) => !orphaned.has(name))
    .map((name) => ({ resourceType: first, message: `--prune-resource named ${name}, which is no orphan this run listed; nothing was deleted` }));
}

/** Description shared by `cf sync` and `cf sync account`, which are the same command. @internal */
export const SYNC_ACCOUNT_DESCRIPTION =
  "Compare the account's bindings, vars and secrets against the remote and report on them. Read-only unless --commit, which creates the missing resources and writes resolved IDs back into the config";

/** Flags shared by `cf sync` and `cf sync account`. @internal */
export const SYNC_ACCOUNT_FLAGS = SYNC_FLAGS;

/** Runs an account-scope reconciliation. Shared by the bare `cf sync` and by `cf sync account`. @internal */
export function runSyncAccount(flags: LooseFlags, ctx?: CliContext): Promise<void> {
  return runSync(flags, ctx);
}

/** Names the zone scope a defaulted account run did not touch, or null when none is declared. @internal */
export function describeUntouchedZone(root: string, siteConfigPath = "config/site.config.ts"): string | null {
  const path = resolve(root, siteConfigPath);
  if (!existsSync(path)) return null;
  // A textual probe, not an import: loading the site config would execute the app's route table to
  // answer a question about whether a file mentions a zone.
  if (!/\bzone\s*:/.test(readFileSync(path, "utf-8"))) return null;
  return `${siteConfigPath} declares zone rules, which this run did not touch — reconcile them with \`forge cf sync zone\`.`;
}

/** The `forge cf sync account` subcommand. @public */
export function createSyncAccountCommand() {
  return createCommand({
    name: "account",
    description: SYNC_ACCOUNT_DESCRIPTION,
    flags: SYNC_ACCOUNT_FLAGS,
    run: (_args, flags, ctx) => runSyncAccount(flags as LooseFlags, ctx),
  });
}
