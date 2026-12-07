import { dirname, resolve } from "node:path";

import { checkSecretFixtures, defineSecrets, listSecretBindingNames } from "../../../config/secrets";
import { loadWranglerConfig } from "../config/parse";
import { loadSecretDeclaration } from "./declaration";
import { emptyEnvFile } from "./env-file";
import { loadSecretFixtures, SECRETS_MODULE_DEFAULT } from "./fixtures";
import type { FixtureEnv } from "./types";

const SELECTOR_VALUES: readonly unknown[] = ["A", "B"];

/** The committed fixtures for every declared secret and each root's selector from the config's top-level `vars`, with the empty `--env-file` argument `forge cf dev` passes; refuses a missing fixture or selector by name, never a value. @public */
export async function loadFixtureEnv(configPath: string, options: { module?: string } = {}): Promise<FixtureEnv> {
  const configDir = dirname(resolve(configPath));
  const args = ["--env-file", emptyEnvFile(configDir)] as const;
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
  const vars = (loadWranglerConfig(resolve(configPath)).config.vars ?? {}) as Readonly<Record<string, unknown>>;
  const selectors = listSecretBindingNames(definitions).selectors;
  const unset = selectors.filter((selector) => !SELECTOR_VALUES.includes(vars[selector]));
  if (unset.length > 0) {
    throw new Error(`loadFixtureEnv: the config's top-level \`vars\` sets no "A" or "B" for ${unset.join(", ")} — run \`forge cf sync --commit\`.`);
  }
  return { env: { ...fixtures, ...Object.fromEntries(selectors.map((selector) => [selector, String(vars[selector])])) }, args };
}
