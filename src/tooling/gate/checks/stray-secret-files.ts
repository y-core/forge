import { dirname, posix, relative, resolve, sep } from "node:path";

import { loadSecretDeclaration } from "../../cf/secrets/declaration";
import { SECRETS_MODULE_DEFAULT } from "../../cf/secrets/fixtures";
import { localSecretsExposure } from "../../cf/secrets/local";
import { detectStraySecretFiles } from "../../cf/secrets/stray";
import type { LocalSecretsProblem, StraySecretFile } from "../../cf/secrets/types";
import { createCheckResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { SecretsCheckOptions } from "./types";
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
    case "env-holds-slot":
      return `\`${file}\` holds \`${stray.key}\`, a slot of a declared key root`;
    case "env-holds-secret":
      return `\`${file}\` holds \`${stray.key}\`, a declared secret`;
    case "env-holds-var":
      return `\`${file}\` holds \`${stray.key}\`, a var the wrangler config sets`;
  }
}

function strayFix(stray: StraySecretFile): string {
  switch (stray.reason) {
    case "dev-vars":
    case "secrets-local-json":
      return `move any value it holds to \`${PROVIDED_STORE}\`, then delete the file or link`;
    case "env-unreadable":
      return "remove the link or repoint it";
    case "env-holds-slot":
      return `delete the \`${stray.key}\` line: \`forge cf dev\` generates it`;
    case "env-holds-var":
      return `delete the \`${stray.key}\` line: \`vars\` in the wrangler config supplies it`;
    case "env-holds-secret":
      return `move the value to \`${PROVIDED_STORE}\`, then delete the \`${stray.key}\` line`;
  }
}

function strayFinding(root: string, stray: StraySecretFile): Finding {
  const file = relative(root, stray.file).split(sep).join(posix.sep);
  return createFailure(describeStray(stray, file), { file, rule: "forge-secrets-no-stray-file", detail: [strayFix(stray)] });
}

function exposureFinding(root: string, problem: LocalSecretsProblem): Finding {
  const file = relative(root, problem.path).split(sep).join(posix.sep);
  if (problem.kind === "git-failed") {
    return createFailure(`git could not list \`${file}\`, so whether it commits the secret values there is unknown`, {
      file,
      rule: "forge-local-secrets-gitignored",
      detail: [problem.reason, "repair the repository, then run the gate again"],
    });
  }
  if (problem.kind === "tracked") {
    return createFailure(`\`${file}\` is tracked by git, so the secret values in it are committed`, {
      file,
      rule: "forge-local-secrets-gitignored",
      detail: [`run \`git rm --cached ${file}\`, then add \`.forge/\` to \`.gitignore\``],
    });
  }
  return createFailure(`\`${file}\` is not ignored by git, so \`git add -A\` would commit the secret values forge writes there`, {
    file,
    rule: "forge-local-secrets-gitignored",
    detail: ["add `.forge/` to `.gitignore`"],
  });
}

/** Fails each file beside the wrangler config that holds secret values outside `.forge/secrets`, and each `.forge/secrets` file git tracks or does not ignore, naming the key and never the value. @public */
export async function checkStraySecretFiles(config: SecretsCheckOptions): Promise<CheckResult> {
  const module = config.module ?? SECRETS_MODULE_DEFAULT;
  const workerConfig = config.workerConfig ?? "wrangler.jsonc";
  let definitions: NonNullable<Awaited<ReturnType<typeof loadSecretDeclaration>>>;
  try {
    definitions = (await loadSecretDeclaration(config.root, config.module)) ?? {};
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return createCheckResult([createFailure(error.message, { file: module })], "");
  }

  const read = readWorkerConfig(config.root, workerConfig, "stray-secret-files");
  if (!("config" in read)) return read;
  const configDir = resolve(config.root, dirname(workerConfig));
  const findings = [
    ...detectStraySecretFiles(configDir, definitions, read.config).map((stray) => strayFinding(config.root, stray)),
    ...localSecretsExposure(resolve(config.root, workerConfig)).map((problem) => exposureFinding(config.root, problem)),
  ];
  const declared = Object.keys(definitions).length;
  return createCheckResult(
    findings,
    `no file beside \`${workerConfig}\` holds a value of the ${declared} declared secrets, and none under \`.forge/secrets\` can be committed`,
  );
}
