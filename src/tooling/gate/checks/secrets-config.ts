import { listDeployments } from "../../cf/config/environment";
import type { ResolvedDeployment } from "../../cf/config/types";
import { describeSecretsProblem, assessSecretsConfig } from "../../cf/secrets/config";
import { loadSecretDeclaration } from "../../cf/secrets/declaration";
import { SECRETS_MODULE_DEFAULT } from "../../cf/secrets/fixtures";
import type { SecretsConfigProblem } from "../../cf/secrets/types";
import { createCheckResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { SecretsCheckOptions } from "./types";
import { readWorkerConfig } from "./worker-config";

const SYNC_FIX = "run `forge cf sync --commit`, which writes `secrets.required` and each missing selector into the config";

function ruleOf(problem: SecretsConfigProblem): string {
  if (problem.kind === "bad-selector") return "forge-secrets-selector-var";
  if (problem.kind === "var-shadows-secret") return "forge-secrets-no-var-shadow";
  return "forge-secrets-required-match";
}

function fixOf(problem: SecretsConfigProblem): string {
  if (problem.kind === "var-shadows-secret")
    return `remove \`${problem.name}\` from \`vars\`: Cloudflare deletes a secret when a var takes its name`;
  return SYNC_FIX;
}

function problemFinding(problem: SecretsConfigProblem, file: string): Finding {
  return createFailure(describeSecretsProblem(problem), { file, rule: ruleOf(problem), detail: [fixOf(problem)] });
}

function undeclaredFix(module: string): string {
  return `export a \`defineSecrets\` declaration from \`${module}\`, or point the row at the module that holds it`;
}

function deploymentName(deployment: ResolvedDeployment): string {
  return deployment.env === null ? "the top level" : `\`env.${deployment.env}\``;
}

/** Fails each wrangler deployment whose `secrets.required` or `vars` disagrees with the app's secrets declaration, or that lists `secrets.required` with no declaration to hold it to. @public */
export async function checkSecretsConfig(config: SecretsCheckOptions): Promise<CheckResult> {
  const module = config.module ?? SECRETS_MODULE_DEFAULT;
  const workerConfig = config.workerConfig ?? "wrangler.jsonc";
  const read = readWorkerConfig(config.root, workerConfig, "secrets-config");
  if (!("config" in read)) return read;
  let definitions: Awaited<ReturnType<typeof loadSecretDeclaration>>;
  try {
    definitions = await loadSecretDeclaration(config.root, config.module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return createCheckResult([createFailure(error.message, { file: module })], "");
  }
  const deployments = listDeployments(read.config);
  if (definitions === undefined) {
    const requiring = deployments.filter(({ effective }) => (effective.secrets?.required ?? []).length > 0);
    const findings = requiring.map((deployment) =>
      createFailure(`${deploymentName(deployment)} lists \`secrets.required\`, but no secrets declaration exists at \`${module}\``, {
        file: workerConfig,
        rule: "forge-secrets-required-match",
        detail: [undeclaredFix(module)],
      }),
    );
    return createCheckResult(
      findings,
      `no secrets declaration at \`${module}\`, and none of the ${deployments.length} deployments in \`${workerConfig}\` lists \`secrets.required\``,
    );
  }
  const findings = assessSecretsConfig(read.config, definitions).map((problem) => problemFinding(problem, workerConfig));
  return createCheckResult(
    findings,
    `all ${deployments.length} deployments in \`${workerConfig}\` require exactly the secrets \`${module}\` declares`,
  );
}
