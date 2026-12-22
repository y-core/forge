import { dirname, resolve } from "node:path";

import { listRootSlots, listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { CliError } from "../../cli/errors";
import { createCfClient } from "../api/client";
import { CF_ERROR_CODES, WORKERS_SCRIPTS_READ_PERMISSION, workerScript, workerSecrets, workerSecretsBulk, workerSubdomain } from "../api/endpoints";
import { describeCfFailure } from "../api/errors";
import { CF_OPERATIONS } from "../api/operations";
import type { CfApiClientError, CfClient } from "../api/types";
import { resolveCfAuth } from "../auth";
import { isLocalEnvironment, localServeCommand, listDeployments, readDeployment } from "../config/environment";
import type { ResolvedDeployment } from "../config/types";
import type { CfCredentialEnv } from "../types";
import type { WranglerConfig } from "../types";
import { loadSecretDeclaration } from "./declaration";
import { generateSecret } from "./random";
import { BUILD_DEPLOY_STEP, pruneFlag, assessRemoteSecrets } from "./status";
import type { SecretsPlan, SecretsPlanRow, SecretsTarget, SecretsTargetError, SecretStatusReport, SecretsWriteFailure } from "./types";

const SECRETS_BULK_MAX = 100;

const STUB_MODULE = "stub.js";
const STUB_SOURCE = "export default { fetch() { return new Response(null, { status: 404 }); } };";

function codeIn(error: CfApiClientError, codes: readonly number[]): number | undefined {
  return error.cfErrors?.find((entry) => codes.includes(entry.code))?.code;
}

function toTarget(config: WranglerConfig, deployment: ResolvedDeployment): SecretsTarget {
  return {
    env: deployment.env,
    // Under an `--env` the config states no `env` block for, wrangler reads the top level's keys.
    prefix: config.env === undefined ? "" : deployment.prefix,
    scriptName: deployment.effective.name ?? config.name,
    compatibilityDate: deployment.effective.compatibility_date,
    accountId: deployment.effective.account_id,
  };
}

/** The deployed Workers a reconcile addresses: the one `env` names (`null` the top level), or every deployment but the local `dev` and `test` when `env` is undefined. @internal */
export function resolveSecretsTargets(
  config: WranglerConfig,
  env: string | null | undefined,
): Result<readonly SecretsTarget[], SecretsTargetError> {
  if (env === undefined) {
    return ok(listDeployments(config).flatMap((deployment) => (isLocalEnvironment(deployment.env) ? [] : [toTarget(config, deployment)])));
  }
  if (isLocalEnvironment(env)) return err("local-environment");
  const read = readDeployment(config, env);
  return read.ok ? ok([toTarget(config, read.data)]) : err(read.error);
}

/** One line naming why `resolveSecretsTargets` named no deployed Worker for `env`. @internal */
export function describeSecretsTargetError(env: string | null, error: SecretsTargetError): string {
  switch (error) {
    case "undeclared-environment":
      return `\`${env}\` is not an environment the wrangler config declares`;
    case "local-environment":
      return `\`${env}\` is served only by \`${localServeCommand(env)}\` and never deployed; name a deployed environment with --env, or drop it for the top level`;
  }
}

/** The one deployed Worker `env` names, `null` the top level, refused when the config names none. @internal */
export function requireSecretsTarget(config: WranglerConfig, env: string | null): SecretsTarget {
  const targets = resolveSecretsTargets(config, env);
  if (!targets.ok) throw new CliError("invalid-args", describeSecretsTargetError(env, targets.error));
  const [target] = targets.data;
  if (target === undefined) throw new CliError("invalid-args", describeSecretsTargetError(env, "undeclared-environment"));
  return target;
}

/** The secret names a deployed Worker holds, or `null` when the Worker does not exist yet. @internal */
export async function readRemoteSecretNames(
  client: CfClient,
  accountId: string,
  scriptName: string,
): Promise<Result<readonly string[] | null, CfApiClientError>> {
  const listed = await client.get(workerSecrets(accountId, scriptName), CF_OPERATIONS.listWorkerSecrets);
  if (listed.ok) return ok(listed.data.map((secret) => secret.name));
  return codeIn(listed.error, CF_ERROR_CODES.workerMissing) === undefined ? err(listed.error) : ok(null);
}

/** `readRemoteSecretNames`, thrown as an `external` failure when Cloudflare does not answer. @internal */
export async function requireRemoteSecretNames(client: CfClient, accountId: string, scriptName: string): Promise<readonly string[] | null> {
  const names = await readRemoteSecretNames(client, accountId, scriptName);
  if (names.ok) return names.data;
  const detail = describeCfFailure(names.error, scriptName, { redactMessage: true });
  throw new CliError("external", `reading the secret names of ${scriptName} failed: ${detail}`);
}

function declaredBindingNames(definitions: SecretDefinitions): ReadonlySet<string> {
  const { required, optional } = listSecretBindingNames(definitions);
  return new Set([...required, ...optional]);
}

/** Compares a deployed Worker's secret names with the declaration, deleting only the stale names `prune` holds. @internal */
export function planSecrets(input: {
  definitions: SecretDefinitions;
  target: SecretsTarget;
  remote: readonly string[] | null;
  prune?: readonly string[];
}): SecretsPlan {
  const { definitions, target, remote } = input;
  const deployed = new Set(remote ?? []);
  const declaredRows = Object.entries(definitions).map(([name, definition]): SecretsPlanRow =>
    definition.kind === "root"
      ? { kind: "root", name, missing: listRootSlots(name).filter((slot) => !deployed.has(slot)) }
      : { kind: "provided", name, present: deployed.has(name), optional: definition.optional === true },
  );
  const declared = declaredBindingNames(definitions);
  const stale = [...deployed].filter((name) => !declared.has(name));
  const prune = input.prune ?? [];
  const remove = stale.filter((name) => prune.includes(name));
  return {
    target,
    workerExists: remote !== null,
    rows: [...declaredRows, ...stale.map((name): SecretsPlanRow => ({ kind: "stale", name }))],
    generate: declaredRows.flatMap((row) => (row.kind === "root" ? row.missing : [])),
    remove,
  };
}

/** The deployed names `--prune` and `--prune-key` name, or every reason one cannot be deleted. @internal */
export function resolvePruneNames(
  definitions: SecretDefinitions | undefined,
  named: { readonly prune: readonly string[]; readonly pruneKeys: readonly string[] },
): Result<readonly string[], readonly string[]> {
  const all = [...named.prune, ...named.pruneKeys];
  if (all.length === 0) return ok([]);
  if (definitions === undefined) return err(["no secrets declaration beside the config, so --prune has no declaration to judge a name against"]);
  const declared = declaredBindingNames(definitions);
  const refusals = [
    ...all.filter((name) => declared.has(name)).map((name) => `${name} is declared, and --prune deletes only a name no declaration holds`),
    ...named.prune
      .filter((name) => pruneFlag(name) === "--prune-key")
      .map(
        (name) =>
          `${name} is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key ${name} once nothing sealed under it remains`,
      ),
    ...named.pruneKeys.filter((name) => pruneFlag(name) === "--prune").map((name) => `${name} is not a key slot or key ring; name it with --prune`),
  ];
  return refusals.length > 0 ? err(refusals) : ok([...new Set(all)]);
}

function writeFailure(error: CfApiClientError): SecretsWriteFailure {
  const code = codeIn(error, CF_ERROR_CODES.versionNotDeployed);
  return code === undefined ? { kind: "api", step: "write", error } : { kind: "version-not-deployed", code };
}

async function draftWorker(client: CfClient, accountId: string, target: SecretsTarget): Promise<Result<void, SecretsWriteFailure>> {
  const form = new FormData();
  form.set(
    "metadata",
    new Blob([JSON.stringify({ main_module: STUB_MODULE, compatibility_date: target.compatibilityDate })], { type: "application/json" }),
  );
  form.set(STUB_MODULE, new Blob([STUB_SOURCE], { type: "application/javascript+module" }), STUB_MODULE);
  const uploaded = await client.put(workerScript(accountId, target.scriptName), form, CF_OPERATIONS.putWorkerScript);
  if (!uploaded.ok) return err({ kind: "api", step: "draft", error: uploaded.error });
  const routed = await client.post(
    workerSubdomain(accountId, target.scriptName),
    { enabled: false, previews_enabled: false },
    CF_OPERATIONS.postWorkerSubdomain,
  );
  return routed.ok ? ok() : err({ kind: "api", step: "subdomain", error: routed.error });
}

/** Writes `secrets` to the target's Worker in one bulk call, `null` deleting a name, drafting the Worker first when it does not exist unless `draft` is false. @internal */
export async function writeSecrets(
  client: CfClient,
  accountId: string,
  target: SecretsTarget,
  secrets: Readonly<Record<string, string | null>>,
  options: { readonly draft?: boolean } = {},
): Promise<Result<{ drafted: boolean }, SecretsWriteFailure>> {
  const entries = Object.entries(secrets);
  if (entries.length > SECRETS_BULK_MAX) return err({ kind: "over-limit", count: entries.length });
  const body = { secrets: Object.fromEntries(entries.map(([name, text]) => [name, text === null ? null : { name, text, type: "secret_text" }])) };
  const path = workerSecretsBulk(accountId, target.scriptName);
  const first = await client.patch(path, body, CF_OPERATIONS.patchWorkerSecretsBulk);
  if (first.ok) return ok({ drafted: false });
  if (codeIn(first.error, CF_ERROR_CODES.workerMissing) === undefined) return err(writeFailure(first.error));
  if (options.draft === false) return err({ kind: "api", step: "write", error: first.error });
  const drafted = await draftWorker(client, accountId, target);
  if (!drafted.ok) return drafted;
  const retried = await client.patch(path, body, CF_OPERATIONS.patchWorkerSecretsBulk);
  return retried.ok ? ok({ drafted: true }) : err(writeFailure(retried.error));
}

/** Generates each missing slot in memory and deletes each name the plan's `remove` holds in one write; sends nothing when nothing is pending. @internal */
export async function applySecretsPlan(
  client: CfClient,
  accountId: string,
  plan: SecretsPlan,
  generate: () => string = generateSecret,
): Promise<Result<{ drafted: boolean; generated: readonly string[]; removed: readonly string[] }, SecretsWriteFailure>> {
  if (plan.generate.length === 0 && plan.remove.length === 0) return ok({ drafted: false, generated: [], removed: [] });
  const secrets: Record<string, string | null> = {};
  for (const slot of plan.generate) secrets[slot] = generate();
  for (const name of plan.remove) secrets[name] = null;
  const written = await writeSecrets(client, accountId, plan.target, secrets);
  return written.ok ? ok({ drafted: written.data.drafted, generated: plan.generate, removed: plan.remove }) : written;
}

const WRITE_STEPS: Readonly<Record<"draft" | "subdomain" | "write", string>> = {
  draft: "drafting the deny-all stub Worker",
  subdomain: "turning off the stub's workers.dev route and preview URLs",
  write: "writing the secrets",
};

/** One line naming why a secrets write to the target's Worker failed and the safe next step. @internal */
export function describeSecretsWriteFailure(failure: SecretsWriteFailure, target: Pick<SecretsTarget, "scriptName" | "env">): string {
  const { scriptName } = target;
  switch (failure.kind) {
    case "over-limit":
      return `${failure.count} secrets in one write is over the ${SECRETS_BULK_MAX} Cloudflare takes at once; nothing was sent`;
    case "version-not-deployed":
      if (failure.code === 10215) {
        return `${scriptName}'s latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: ${BUILD_DEPLOY_STEP}, then run again`;
      }
      return `${scriptName} is part-way through a gradual deployment (Cloudflare error ${failure.code}), and a secret write would deploy over the split. Nothing was written; finish it in the dashboard by sending 100% of traffic to the version that should serve, never to the latest upload by default, then run again`;
    case "api":
      return `${WRITE_STEPS[failure.step]} failed: ${describeCfFailure(failure.error, scriptName, { redactMessage: true })}`;
  }
}

/** Loads the secrets declaration beside the config, or the module `module` names, refusing one that does not exist; `undefined` when the default module is absent. @internal */
export async function loadDeclaredSecrets(configPath: string, module: string | undefined): Promise<SecretDefinitions | undefined> {
  try {
    return await loadSecretDeclaration(dirname(resolve(configPath)), module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
}

/** The status of one deployed Worker's secrets against a loaded declaration, read with a Workers Scripts Read token. @internal */
export async function readRemoteSecretStatus(input: {
  definitions: SecretDefinitions;
  config: WranglerConfig;
  env: string | null;
  fetch?: typeof globalThis.fetch;
  credentials: CfCredentialEnv;
}): Promise<SecretStatusReport> {
  const target = requireSecretsTarget(input.config, input.env);
  const auth = await resolveCfAuth({
    env: input.credentials,
    scope: WORKERS_SCRIPTS_READ_PERMISSION,
    accountId: target.accountId,
    fetch: input.fetch,
  });
  const client = createCfClient(auth, input.fetch);
  const remote = await requireRemoteSecretNames(client, auth.accountId, target.scriptName);
  const plan = planSecrets({ definitions: input.definitions, target, remote });
  return assessRemoteSecrets({ plan, definitions: input.definitions, config: input.config });
}

/** The status of one deployed Worker's secrets, read with a Workers Scripts Read token, or `undefined` when no declaration sits beside the config. @internal */
export async function loadRemoteSecretStatus(input: {
  configPath: string;
  config: WranglerConfig;
  env: string | null;
  module?: string;
  fetch?: typeof globalThis.fetch;
  credentials: CfCredentialEnv;
}): Promise<SecretStatusReport | undefined> {
  const { configPath, module, ...read } = input;
  const definitions = await loadDeclaredSecrets(configPath, module);
  return definitions === undefined ? undefined : readRemoteSecretStatus({ ...read, definitions });
}
