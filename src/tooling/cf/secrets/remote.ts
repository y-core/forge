import { dirname, resolve } from "node:path";

import { secretBindingNames } from "../../../config/secrets";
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
import { listDeployments, readDeployment } from "../config/environment";
import type { ResolvedDeployment } from "../config/types";
import type { CfCredentialEnv } from "../types";
import type { WranglerConfig } from "../types";
import { loadSecretDeclaration } from "./declaration";
import { randomSecret } from "./random";
import { remoteSecretStatus } from "./status";
import type { SecretsPlan, SecretsPlanRow, SecretsTarget, SecretStatusReport, SecretsWriteFailure } from "./types";

/** The environment served by `forge cf dev` alone, which a bare `forge cf sync` never reconciles. @internal */
export const LOCAL_ENVIRONMENT = "dev";

/** The most secrets Cloudflare takes in one bulk write. @internal */
export const SECRETS_BULK_MAX = 100;

const STUB_MODULE = "stub.js";
// Every request answers 404 with no body, so a drafted Worker serves nothing until its first real deploy.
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

/** The deployed Workers a reconcile addresses: the one `env` names (`null` the top level), or every deployment but `dev` when `env` is undefined. @public */
export function secretsTargets(config: WranglerConfig, env: string | null | undefined): Result<readonly SecretsTarget[], "undeclared-environment"> {
  if (env === undefined) {
    return ok(listDeployments(config).flatMap((deployment) => (deployment.env === LOCAL_ENVIRONMENT ? [] : [toTarget(config, deployment)])));
  }
  const read = readDeployment(config, env);
  return read.ok ? ok([toTarget(config, read.data)]) : err(read.error);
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

/** Compares a deployed Worker's secret names with the declaration: each root's missing slots, whether each provided secret is set, and each name no declaration holds. @public */
export function planSecrets(input: { definitions: SecretDefinitions; target: SecretsTarget; remote: readonly string[] | null }): SecretsPlan {
  const { definitions, target, remote } = input;
  const deployed = new Set(remote ?? []);
  const declaredRows = Object.entries(definitions).map(([name, definition]): SecretsPlanRow =>
    definition.kind === "root"
      ? { kind: "root", name, missing: [`${name}_A`, `${name}_B`].filter((slot) => !deployed.has(slot)) }
      : { kind: "provided", name, present: deployed.has(name) },
  );
  const declared = new Set(secretBindingNames(definitions).required);
  const remove = [...deployed].filter((name) => !declared.has(name));
  return {
    target,
    workerExists: remote !== null,
    rows: [...declaredRows, ...remove.map((name): SecretsPlanRow => ({ kind: "stale", name }))],
    generate: declaredRows.flatMap((row) => (row.kind === "root" ? row.missing : [])),
    remove,
  };
}

function writeFailure(error: CfApiClientError): SecretsWriteFailure {
  const code = codeIn(error, CF_ERROR_CODES.versionNotDeployed);
  return code === undefined ? { kind: "api", step: "write", error } : { kind: "version-not-deployed", code };
}

/** Uploads a deny-all stub under the target's name, then turns its `workers.dev` route and preview URLs off. */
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

/** Generates each missing slot in memory and deletes each stale name in one write; sends nothing when nothing is pending. @internal */
export async function applySecretsPlan(
  client: CfClient,
  accountId: string,
  plan: SecretsPlan,
  generate: () => string = randomSecret,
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

/** One line naming why a secrets write to `scriptName` failed, never the upstream message, which can echo a value. @internal */
export function describeSecretsWriteFailure(failure: SecretsWriteFailure, scriptName: string): string {
  switch (failure.kind) {
    case "over-limit":
      return `${failure.count} secrets in one write is over the ${SECRETS_BULK_MAX} Cloudflare takes at once; nothing was sent`;
    case "version-not-deployed":
      return `${scriptName} has a version not fully deployed (Cloudflare error ${failure.code}), and a secret write would deploy over it; settle it with \`wrangler versions deploy\`, then run again`;
    case "api":
      return `${WRITE_STEPS[failure.step]} failed: ${describeCfFailure(failure.error, scriptName, { redactMessage: true })}`;
  }
}

async function loadDefinitions(configPath: string, module: string | undefined): Promise<SecretDefinitions | undefined> {
  try {
    return await loadSecretDeclaration(dirname(resolve(configPath)), module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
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
  const definitions = await loadDefinitions(input.configPath, input.module);
  if (definitions === undefined) return undefined;
  const target = secretsTargets(input.config, input.env);
  const first = target.ok ? target.data[0] : undefined;
  if (first === undefined) throw new CliError("invalid-args", `\`${input.env}\` is not an environment the wrangler config declares`);
  const auth = await resolveCfAuth({
    env: input.credentials,
    scope: WORKERS_SCRIPTS_READ_PERMISSION,
    accountId: first.accountId,
    fetch: input.fetch,
  });
  const client = createCfClient(auth, input.fetch);
  const remote = await readRemoteSecretNames(client, auth.accountId, first.scriptName);
  if (!remote.ok) {
    const detail = describeCfFailure(remote.error, first.scriptName, { redactMessage: true });
    throw new CliError("external", `reading the secret names of ${first.scriptName} failed: ${detail}`);
  }
  return remoteSecretStatus({ plan: planSecrets({ definitions, target: first, remote: remote.data }), definitions, config: input.config });
}
