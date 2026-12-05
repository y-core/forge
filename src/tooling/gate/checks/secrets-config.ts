import { describeSecretsProblem, judgeSecretsConfig } from "../../cf/secrets/config";
import { loadSecretDeclaration } from "../../cf/secrets/declaration";
import { SECRETS_MODULE_DEFAULT } from "../../cf/secrets/fixtures";
import type { SecretsConfigProblem } from "../../cf/secrets/types";
import { checkResult, fail } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { SecretsCheckConfig } from "./types";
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
  return fail(describeSecretsProblem(problem), { file, rule: ruleOf(problem), detail: [fixOf(problem)] });
}

/** Fails each wrangler deployment whose `secrets.required` or `vars` disagrees with the app's secrets declaration. @public */
export async function checkSecretsConfig(config: SecretsCheckConfig): Promise<CheckResult> {
  const module = config.module ?? SECRETS_MODULE_DEFAULT;
  const workerConfig = config.workerConfig ?? "wrangler.jsonc";
  let definitions: Awaited<ReturnType<typeof loadSecretDeclaration>>;
  try {
    definitions = await loadSecretDeclaration(config.root, config.module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return checkResult([fail(error.message, { file: module })], "");
  }
  if (definitions === undefined) return checkResult([], `no secrets declaration at \`${module}\`, so no \`secrets.required\` is held to one`);

  const read = readWorkerConfig(config.root, workerConfig, "secrets-config");
  if (!("config" in read)) return read;
  const findings = judgeSecretsConfig(read.config, definitions).map((problem) => problemFinding(problem, workerConfig));
  return checkResult(findings, `every deployment in \`${workerConfig}\` requires exactly the secrets \`${module}\` declares`);
}
