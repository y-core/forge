import type { Result } from "../../../result/types";
import type { v } from "../../../validation/validation";
import type { CF_OPERATIONS } from "./operations";

export interface CfApiError {
  code: number;
  message: string;
}

export type CfD1Database = v.InferOutput<typeof CF_OPERATIONS.createD1Database.result>;

/** The Workers Builds settings of one Worker. @internal */
export type CfWorkerBuildSettings = v.InferOutput<typeof CF_OPERATIONS.getWorkerBuildSettings.result>;

/** One deployment of a Worker, with the versions it splits traffic across. @internal */
export type CfWorkerDeployment = v.InferOutput<typeof CF_OPERATIONS.listWorkerDeployments.result>[number];

/** One Worker script on the account: its name, and the tag the Workers Builds endpoints address it by. @internal */
export type CfWorkerScript = v.InferOutput<typeof CF_OPERATIONS.listWorkerScripts.result>[number];

export type CfWorkerBinding = v.InferOutput<typeof CF_OPERATIONS.getWorkerSettings.result>["bindings"][number];

export type CfApiClientErrorKind = "network" | "api" | "parse" | "paging" | "schema";

export class CfApiClientError extends Error {
  readonly kind: CfApiClientErrorKind;
  readonly statusCode?: number | undefined;
  readonly cfErrors?: CfApiError[] | undefined;
  /** The refusing reply's `Retry-After` header, as sent. */
  readonly retryAfter?: string | undefined;

  constructor(kind: CfApiClientErrorKind, message: string, opts?: { statusCode?: number; cfErrors?: CfApiError[]; retryAfter?: string }) {
    super(message);
    this.name = "CfApiClientError";
    this.kind = kind;
    this.statusCode = opts?.statusCode;
    this.cfErrors = opts?.cfErrors;
    this.retryAfter = opts?.retryAfter;
  }
}

export type CfPaging = "page" | "cursor";

export interface CfOperation<T> {
  name: string;
  result: v.GenericSchema<unknown, T>;
  /** Safe to resend after an unknown outcome, so the client retries it on a 429, a 5xx or a transport failure. */
  idempotent?: boolean;
  /** The JSON body's media type, `application/json` when absent; a `FormData` body sends none of its own. */
  contentType?: "application/merge-patch+json";
}

export interface CfListOperation<T> extends CfOperation<T[]> {
  paging: CfPaging;
  /** The page size asked for, 100 when absent, for an endpoint that caps it lower. */
  perPage?: number;
}

export interface CfClient {
  get<T>(path: string, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  list<T>(path: string, operation: CfListOperation<T>): Promise<Result<T[], CfApiClientError>>;
  post<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  put<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  patch<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  delete<T>(path: string, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
}

/** Why a Cloudflare call failed, at the granularity a result row cares about. */
export type CfFailureKind = "not-found" | "auth" | "network" | "other";

/** An API-token permission, as an auth failure names it. */
export interface CfTokenPermission {
  name: string;
  /** Which access level each kind of run needs, and any restriction on the token that carries it. */
  grants: string;
}

export interface DescribeCfFailureOptions {
  /** Never interpolate the upstream message, which can echo a secret out of the rejected request body. */
  redactMessage?: boolean;
  /** The permission an auth failure names; `WORKER_PERMISSION` when absent. */
  permission?: CfTokenPermission;
  /** The account-level API the failed read addressed; absent for a read of the Worker script, whose name a not-found then carries. */
  surface?: string;
}
