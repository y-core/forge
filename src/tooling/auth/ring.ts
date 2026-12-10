import { dirname } from "node:path";

import { importAuthKeyRing } from "../../auth/keys/ring";
import { defineSecrets, resolveSecret } from "../../config/secrets";
import type { RootSlots } from "../../config/types";
import type { KeyRing } from "../../crypto/keyring/types";
import { loadSecretDeclaration } from "../cf/secrets/declaration";
import { loadFixtureEnv } from "../cf/secrets/fixture-env";
import { SECRETS_MODULE_DEFAULT } from "../cf/secrets/fixtures";
import { CliError } from "../cli/errors";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

/** The auth host's key ring under its committed fixtures: the one `auth`-domain root `secretsModule` declares, resolved from `secrets.fixtures.ts`. @internal */
export async function loadTestsAuthKeyRing(configPath: string, secretsModule: string | undefined): Promise<KeyRing> {
  const module = secretsModule ?? SECRETS_MODULE_DEFAULT;
  let definitions: Awaited<ReturnType<typeof loadSecretDeclaration>>;
  try {
    definitions = await loadSecretDeclaration(dirname(configPath), secretsModule);
  } catch (error) {
    if (error instanceof Error) refuse(error.message);
    throw error;
  }
  if (definitions === undefined) refuse(`forge auth user add --totp seals under the auth host's key root, and ${module} declares no secrets`);
  const roots = Object.entries(definitions)
    .filter(([, definition]) => definition.kind === "root" && definition.domain === "auth")
    .map(([name]) => name);
  const [root] = roots;
  if (root === undefined)
    refuse(`forge auth user add --totp seals under the auth host's key root, and ${module} declares no root in the auth domain`);
  if (roots.length > 1)
    refuse(
      `${module} declares ${roots.length} roots in the auth domain (${roots.join(", ")}); forge auth user add --totp cannot tell which one seals`,
    );
  let env: Readonly<Record<string, unknown>>;
  try {
    ({ env } = await loadFixtureEnv(configPath, secretsModule === undefined ? {} : { module: secretsModule }));
  } catch (error) {
    if (error instanceof Error) refuse(error.message);
    throw error;
  }
  const slots = resolveSecret(env, defineSecrets(definitions).secret(root)) as RootSlots;
  return importAuthKeyRing(slots);
}
