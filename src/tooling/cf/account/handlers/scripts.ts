import type { Result } from "../../../../result/types";
import { createCfClient } from "../../api/client";
import { workerScripts } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfApiClientError, CfWorkerScript } from "../../api/types";
import type { CfAuth } from "../../types";
import type { HandlerContext, WorkerScriptListing } from "./types";

/** Lists the account's Worker scripts once, answering every later call from that request, failure included. @internal */
export function createWorkerScriptListing(auth: CfAuth, fetchFn: typeof globalThis.fetch): WorkerScriptListing {
  let listed: Promise<Result<readonly CfWorkerScript[], CfApiClientError>> | undefined;
  return () => (listed ??= createCfClient(auth, fetchFn).get(workerScripts(auth.accountId), CF_OPERATIONS.listWorkerScripts));
}

/** The account's Worker scripts, through the run's shared listing when it has one, else by a request of its own. @internal */
export function listWorkerScripts(ctx: HandlerContext): Promise<Result<readonly CfWorkerScript[], CfApiClientError>> {
  return (ctx.workerScripts ?? createWorkerScriptListing(ctx.auth, ctx.fetch))();
}
