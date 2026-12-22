import process from "node:process";

import type { SecretDefinitions } from "../../../config/types";
import { CliError } from "../../cli/errors";
import type { CliContext } from "../../cli/types";
import { createCfClient } from "../api/client";
import { WORKERS_SCRIPTS_EDIT_PERMISSION } from "../api/endpoints";
import { resolveCfAuth } from "../auth";
import { findDefinition, findSlotRoot } from "./names";
import { describeSecretsWriteFailure, requireRemoteSecretNames, requireSecretsTarget, writeSecrets } from "./remote";
import { isRemoteTarget, locateSecretsConfig, refuseSandboxed, requireDeclaredSecrets } from "./resolve";
import { describeSyncCommand, pruneFlag } from "./status";
import type { SecretCommandDeps } from "./types";

type DeleteFlags = { config?: string | undefined; secrets?: string | undefined; env?: string | undefined; remote: boolean };

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

/** Why `name` may not be deleted from the Worker of `env` under `definitions`, or `undefined` for a declared optional provided secret. @internal */
export function findDeleteRefusal(name: string, definitions: SecretDefinitions, env: string | null): string | undefined {
  const definition = findDefinition(definitions, name);
  if (definition?.kind === "root") {
    return `${name} is a key root, whose slots are key material: \`forge cf secret rotate ${name}\` replaces one, and nothing deletes a declared root's slot`;
  }
  const slot = findSlotRoot(name, definitions);
  if (slot !== undefined) {
    return `${name} is a slot of the key root ${slot.root}, and deleting it leaves every value sealed or signed under it unreadable: \`forge cf secret rotate ${slot.root}\` replaces it`;
  }
  if (definition === undefined) {
    const prune = `\`${describeSyncCommand(env)} ${pruneFlag(name)} ${name}\``;
    return pruneFlag(name) === "--prune-key"
      ? `${name} is key material no declaration holds; once nothing sealed or signed under it remains, ${prune} deletes it`
      : `${name} is not a secret the declaration holds; once nothing reads it, ${prune} deletes it`;
  }
  if (definition.optional !== true) {
    return `${name} is a required secret, and its Worker fails to resolve it once deleted; declare it \`optional: true\` first, then delete it`;
  }
  return undefined;
}

/** `forge cf secret delete NAME --env X | --remote`: removes a declared optional secret from a deployed Worker. @internal */
export async function runSecretDelete(args: readonly string[], flags: DeleteFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
  if (args.length !== 1) refuse("name the one optional secret to delete");
  const name = args[0] ?? "";
  if (!isRemoteTarget(flags)) {
    refuse(
      "`forge cf secret delete` removes a deployed Worker's secret: pass --env X, or --remote for the top level. Locally, remove the key from .forge/secrets/provided.json",
    );
  }
  const credentials = deps.env ?? process.env;
  refuseSandboxed(credentials, "a deployed Worker's secret is deleted on the host or in the dashboard");
  const { configPath, config } = locateSecretsConfig(deps.cwd ?? process.cwd(), flags.config);
  const definitions = await requireDeclaredSecrets(configPath, flags.secrets, "no optional secret is declared");
  const refusal = findDeleteRefusal(name, definitions, flags.env ?? null);
  if (refusal !== undefined) refuse(`${refusal}; nothing was deleted`);

  const target = requireSecretsTarget(config, flags.env ?? null);
  const auth = await resolveCfAuth({ env: credentials, scope: WORKERS_SCRIPTS_EDIT_PERMISSION, accountId: target.accountId, fetch: deps.fetch });
  const client = createCfClient(auth, deps.fetch);
  const print = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));

  const names = await requireRemoteSecretNames(client, auth.accountId, target.scriptName);
  if (names === null || !names.includes(name)) {
    print(`${name} is not set on ${target.scriptName}; nothing to delete`);
    return;
  }
  const written = await writeSecrets(client, auth.accountId, target, { [name]: null }, { draft: false });
  if (!written.ok) {
    throw new CliError("external", `${name} was not deleted from ${target.scriptName}: ${describeSecretsWriteFailure(written.error, target)}`);
  }
  print(`deleted ${name} from ${target.scriptName}; \`forge cf secret status\` now reports it optional absent`);
}
