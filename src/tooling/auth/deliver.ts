import { dirname, resolve } from "node:path";
import { PassThrough } from "node:stream";

import { createCfClient } from "../cf/api/client";
import { WORKERS_SCRIPTS_READ_PERMISSION } from "../cf/api/endpoints";
import { describeCfFailure } from "../cf/api/errors";
import { resolveCfAuth } from "../cf/auth";
import { localServeCommand } from "../cf/config/environment";
import { locateWorkerConfig } from "../cf/dev/unarmed";
import { loadSecretDeclaration } from "../cf/secrets/declaration";
import { readRemoteSecretNames, resolveSecretsTargets } from "../cf/secrets/remote";
import { runSecretSet } from "../cf/secrets/set";
import type { SecretsTarget } from "../cf/secrets/types";
import type { WranglerConfig } from "../cf/types";
import { CliError } from "../cli/errors";
import type { CliContext } from "../cli/types";
import type { DbRunContext } from "../db/types";
import { stylePlain } from "../term/color";
import type { ClientSecretDelivery } from "./types";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function resolveAppTarget(config: WranglerConfig, delivery: ClientSecretDelivery): SecretsTarget {
  const { appRoot, appEnv } = delivery;
  const targets = resolveSecretsTargets(config, appEnv ?? null);
  if (!targets.ok && targets.error === "local-environment") {
    refuse(`--app-env ${appEnv} is served only by \`${localServeCommand(appEnv)}\` and never deployed; name a deployed environment of the app`);
  }
  const target = targets.ok ? targets.data[0] : undefined;
  return target ?? refuse(`--app-env ${appEnv} is not an environment ${appRoot}'s wrangler config declares`);
}

/** Refuses, before the auth host's database is touched, a delivery that `forge cf secret set` would refuse after it, answering the app's deployed Worker a remote delivery sets the secret on. @internal */
export async function assertDeliverable(delivery: ClientSecretDelivery, run: DbRunContext): Promise<SecretsTarget | undefined> {
  const { appRoot, secretName, remote } = delivery;
  if (remote && run.io.env.IS_SANDBOX === "1") {
    refuse(`a deployed Worker's ${secretName} is set from the host, never from a workspace (IS_SANDBOX=1); here only a local client is registered`);
  }
  const located = locateWorkerConfig(appRoot, undefined);
  if ("message" in located) refuse(`--app ${appRoot}: ${[located.message, ...located.detail].join("; ")}`);
  const target = remote ? resolveAppTarget(located.config, delivery) : undefined;
  let declared: Awaited<ReturnType<typeof loadSecretDeclaration>>;
  try {
    declared = await loadSecretDeclaration(dirname(resolve(appRoot, located.file)));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    refuse(`--app ${appRoot}: ${error.message}`);
  }
  if (declared?.[secretName]?.kind !== "provided") {
    refuse(
      `${appRoot} declares no provided secret ${secretName}; add it to the app's secrets declaration first, so the secret has a slot to go to`,
    );
  }
  return target;
}

/** Refuses, before the auth host's database is touched, a fresh client whose secret would overwrite the one the app's deployed Worker already holds. @internal */
export async function assertAppSecretUnset(target: SecretsTarget, secretName: string, run: DbRunContext): Promise<void> {
  const { scriptName } = target;
  const auth = await resolveCfAuth({ env: run.io.env, scope: WORKERS_SCRIPTS_READ_PERMISSION, accountId: target.accountId, fetch: run.io.fetch });
  const names = await readRemoteSecretNames(createCfClient(auth, run.io.fetch), auth.accountId, scriptName);
  if (!names.ok) {
    throw new CliError(
      "external",
      `reading the secret names of ${scriptName} failed: ${describeCfFailure(names.error, scriptName, { redactMessage: true })}`,
    );
  }
  if (names.data?.includes(secretName)) {
    refuse(
      `${scriptName} already holds ${secretName}, and add never overwrites a secret the app holds, so nothing was registered: \`forge auth client rotate\` gives the client that pairs with it a new secret`,
    );
  }
}

/** Sets `secret` as the app's provided secret through `forge cf secret set`, piped as its stdin, answering the line that command printed. @internal */
export async function deliverClientSecret(secret: string, delivery: ClientSecretDelivery, run: DbRunContext): Promise<string> {
  const printed: string[] = [];
  const ctx: CliContext = {
    io: {
      stdout: (line) => printed.push(line),
      stderr: (line) => run.io.log(line),
      exit: (code) => refuse(`forge cf secret set exited with ${code}`),
    },
    out: stylePlain,
    err: stylePlain,
    width: 80,
  };
  const flags = {
    config: undefined,
    secrets: undefined,
    env: delivery.appEnv,
    remote: delivery.remote && delivery.appEnv === undefined,
    adopt: false,
  };
  const input = new PassThrough();
  input.end(secret);
  await runSecretSet([delivery.secretName], flags, { cwd: delivery.appRoot, fetch: run.io.fetch, env: run.io.env, input }, ctx);
  return printed.join("\n");
}
