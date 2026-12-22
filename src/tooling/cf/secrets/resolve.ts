import { resolve } from "node:path";

import type { SecretDefinitions } from "../../../config/types";
import { CliError } from "../../cli/errors";
import { locateWorkerConfig } from "../dev/unarmed";
import type { CfCredentialEnv, WranglerConfig } from "../types";
import { SECRETS_MODULE_DEFAULT } from "./fixtures";
import { loadDeclaredSecrets } from "./remote";

/** Whether `--env` or `--remote` names a deployed Worker, refusing both at once. @internal */
export function isRemoteTarget(flags: { readonly env?: string | undefined; readonly remote?: boolean | undefined }): boolean {
  if (flags.env !== undefined && flags.remote === true) {
    throw new CliError("invalid-args", "--env names an environment's Worker and --remote the top level's; pass one");
  }
  return flags.env !== undefined || flags.remote === true;
}

/** Refuses a deployed Worker's write under `IS_SANDBOX=1`: `action` says where it is done instead, and `localCommand` the run a workspace may make. @internal */
export function refuseSandboxed(env: CfCredentialEnv, action: string, localCommand?: string): void {
  if (env.IS_SANDBOX !== "1") return;
  const local = localCommand === undefined ? "" : `; here only the local \`${localCommand}\` runs`;
  throw new CliError("invalid-args", `${action}, never in a workspace (IS_SANDBOX=1)${local}`);
}

/** The wrangler config `config` names under `root`, or the first one there, as an absolute path and its contents. @internal */
export function locateSecretsConfig(root: string, config: string | undefined): { configPath: string; config: WranglerConfig } {
  const located = locateWorkerConfig(root, config);
  if ("message" in located) throw new CliError("invalid-args", [located.message, ...located.detail].join("\n"));
  return { configPath: resolve(root, located.file), config: located.config };
}

/** `loadDeclaredSecrets`, refused when no declaration exists: `lacking` says what the command then has nothing of. @internal */
export async function requireDeclaredSecrets(configPath: string, module: string | undefined, lacking: string): Promise<SecretDefinitions> {
  const definitions = await loadDeclaredSecrets(configPath, module);
  if (definitions !== undefined) return definitions;
  throw new CliError("invalid-args", `no secrets declaration at ${module ?? SECRETS_MODULE_DEFAULT} beside the config, so ${lacking}`);
}
