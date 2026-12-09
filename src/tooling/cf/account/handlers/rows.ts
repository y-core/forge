import { classifyCfError, describeCfFailure } from "../../api/errors";
import type { CfApiClientError } from "../../api/types";
import { surfaceDetailOn, WORKER_SURFACE } from "../../target";
import type { ResourceType, SyncResult } from "../../types";
import type { HandlerContext } from "./types";
import type { FailureRowOptions, RowIdentity } from "./types";

/** The note a row carries when the config named an id that the account does not have. @internal */
export function describeStaleId(localId: string | undefined): string | undefined {
  return localId ? `local id ${localId} not found on this account` : undefined;
}

/** The rows for a lookup that failed before any per-binding work could happen. @internal */
export function createFailureRows(
  resourceType: ResourceType,
  identities: RowIdentity[],
  error: CfApiClientError,
  ctx: HandlerContext,
  options: FailureRowOptions = {},
): SyncResult[] {
  const kind = classifyCfError(error);
  const action = kind === "not-found" || (kind === "auth" && options.authUnavailable === true) ? ("unavailable" as const) : ("error" as const);
  const detail = surfaceDetailOn(options.surface ?? WORKER_SURFACE, describeCfFailure(error, ctx.scriptName, options));
  return identities.map(({ binding, remoteName }) => ({ resourceType, binding, remoteName, action, detail }));
}
