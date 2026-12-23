import { dirname, resolve } from "node:path";

import { checkSecretFixtures, defineSecrets, listSecretBindingNames } from "../../../config/secrets";
import { readTestDeployment } from "../config/environment";
import { loadWranglerConfig } from "../config/parse";
import { describeSecretsProblem, describeSettlement, isSelectorValue } from "./config";
import { loadSecretDeclaration } from "./declaration";
import { emptyEnvFile } from "./env-file";
import { loadSecretFixtures, SECRETS_MODULE_DEFAULT } from "./fixtures";
import type { FixtureEnv } from "./types";

/** The committed fixtures for every declared secret and each root's selector, read from `env.test`'s vars where the config declares it, with the `wrangler dev` arguments: the empty `--env-file`, and `--env test` where `env.test` was read. @public */
export async function loadFixtureEnv(configPath: string, options: { module?: string } = {}): Promise<FixtureEnv> {
  const configDir = dirname(resolve(configPath));
  const { config } = loadWranglerConfig(resolve(configPath));
  const served = readTestDeployment(config);
  const envFile = ["--env-file", emptyEnvFile(configDir)] as const;
  const args: FixtureEnv["args"] = served.env === null ? envFile : [...envFile, "--env", served.env];
  const definitions = await loadSecretDeclaration(configDir, options.module);
  if (definitions === undefined) return { env: {}, args };
  const fixtures = await loadSecretFixtures(configPath, options.module);
  if (fixtures === undefined) {
    throw new Error(
      `loadFixtureEnv: no \`secrets.fixtures.ts\` beside \`${options.module ?? SECRETS_MODULE_DEFAULT}\`, so no declared secret has a fixture.`,
    );
  }
  const checked = checkSecretFixtures(defineSecrets(definitions), fixtures);
  if (!checked.ok) throw new Error(`loadFixtureEnv: the secrets fixtures are incomplete — ${checked.error.join("; ")}`);
  const vars: Readonly<Record<string, unknown>> = served.effective.vars ?? {};
  const selectors = listSecretBindingNames(definitions).selectors;
  const unset = selectors.filter((selector) => !isSelectorValue(vars[selector]));
  if (unset.length > 0) {
    const prefix = served.env === null ? "" : `env.${served.env}.`;
    const lines = unset.map((selector) => {
      const problem = { kind: "bad-selector", prefix, selector } as const;
      return `${describeSecretsProblem(problem)}: ${describeSettlement(problem, config, definitions)}`;
    });
    throw new Error(`loadFixtureEnv: ${lines.join("; ")}.`);
  }
  return { env: { ...fixtures, ...Object.fromEntries(selectors.map((selector) => [selector, String(vars[selector])])) }, args };
}
