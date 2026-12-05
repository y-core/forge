import { dirname, posix, relative, resolve, sep } from "node:path";

import { loadSecretDeclaration } from "../../cf/secrets/declaration";
import { SECRETS_MODULE_DEFAULT } from "../../cf/secrets/fixtures";
import { detectStraySecretFiles } from "../../cf/secrets/stray";
import type { StraySecretFile } from "../../cf/secrets/types";
import { checkResult, fail } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { SecretsCheckConfig } from "./types";
import { readWorkerConfig } from "./worker-config";

const PROVIDED_STORE = ".forge/secrets/provided.json";

function describeStray(stray: StraySecretFile, file: string): string {
  switch (stray.reason) {
    case "dev-vars":
      return `\`${file}\` is a second source of secret values — \`wrangler dev\` reads it in place of the environment`;
    case "secrets-local-json":
      return `\`${file}\` is a second source of secret values, from forge's earlier design`;
    case "env-unreadable":
      return `\`${file}\` is a link that resolves to nothing, so forge cannot read whether it holds a secret`;
    case "env-holds-secret":
      return stray.key === null ? `\`${file}\` holds a declared secret` : `\`${file}\` holds \`${stray.key}\`, a declared secret`;
    case "env-holds-var":
      return stray.key === null
        ? `\`${file}\` holds a var the wrangler config sets`
        : `\`${file}\` holds \`${stray.key}\`, a var the wrangler config sets`;
  }
}

function strayFix(stray: StraySecretFile): string {
  if (stray.reason === "env-unreadable") return "remove the link or repoint it";
  if (stray.key === null) return `move any value it holds to \`${PROVIDED_STORE}\`, then delete the file or link`;
  return `move the value to \`${PROVIDED_STORE}\`, then delete the \`${stray.key}\` line`;
}

function strayFinding(root: string, stray: StraySecretFile): Finding {
  const file = relative(root, stray.file).split(sep).join(posix.sep);
  return fail(describeStray(stray, file), { file, rule: "forge-secrets-no-stray-file", detail: [strayFix(stray)] });
}

/** Fails each file beside the wrangler config that holds secret values outside `.forge/secrets`, naming the key and never the value. @public */
export async function checkStraySecretFiles(config: SecretsCheckConfig): Promise<CheckResult> {
  const module = config.module ?? SECRETS_MODULE_DEFAULT;
  const workerConfig = config.workerConfig ?? "wrangler.jsonc";
  let definitions: NonNullable<Awaited<ReturnType<typeof loadSecretDeclaration>>>;
  try {
    definitions = (await loadSecretDeclaration(config.root, config.module)) ?? {};
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return checkResult([fail(error.message, { file: module })], "");
  }

  const read = readWorkerConfig(config.root, workerConfig, "stray-secret-files");
  if (!("config" in read)) return read;
  const configDir = resolve(config.root, dirname(workerConfig));
  const findings = detectStraySecretFiles(configDir, definitions, read.config).map((stray) => strayFinding(config.root, stray));
  return checkResult(findings, `no file beside \`${workerConfig}\` holds a secret value`);
}
