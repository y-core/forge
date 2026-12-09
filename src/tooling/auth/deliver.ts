import { dirname, resolve } from "node:path";
import { PassThrough } from "node:stream";

import { locateWorkerConfig } from "../cf/dev/deploy";
import { loadSecretDeclaration } from "../cf/secrets/declaration";
import { runSecretSet } from "../cf/secrets/set";
import { CliError } from "../cli/errors";
import type { CliContext } from "../cli/types";
import type { DbRunContext } from "../db/types";
import { stylePlain } from "../term/color";
import type { ClientSecretDelivery } from "./types";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

/** Refuses, before the auth host's database is touched, a delivery that `forge cf secret set` would refuse after it. @internal */
export async function assertDeliverable(delivery: ClientSecretDelivery, run: DbRunContext): Promise<void> {
  const { appRoot, secretName, remote } = delivery;
  if (remote && run.io.env.IS_SANDBOX === "1") {
    refuse(`a deployed Worker's ${secretName} is set from the host, never from a workspace (IS_SANDBOX=1); here only a local client is registered`);
  }
  const located = locateWorkerConfig(appRoot, undefined);
  if ("message" in located) refuse(`--app ${appRoot}: ${[located.message, ...located.detail].join("; ")}`);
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
