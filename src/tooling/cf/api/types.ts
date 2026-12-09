import type { Result } from "../../../result/types";
import type { v } from "../../../validation/validation";
import type { CF_OPERATIONS } from "./operations";

/** One entry of a Cloudflare reply's `errors` array: its numeric code and message. @internal */
export interface CfApiError {
  code: number;
  message: string;
}

/** A D1 database as Cloudflare returns it on create. @internal */
export type CfD1Database = v.InferOutput<typeof CF_OPERATIONS.createD1Database.result>;

/** The Workers Builds settings of one Worker. @internal */
export type CfWorkerBuildSettings = v.InferOutput<typeof CF_OPERATIONS.getWorkerBuildSettings.result>;

/** One deployment of a Worker, with the versions it splits traffic across. @internal */
export type CfWorkerDeployment = v.InferOutput<typeof CF_OPERATIONS.listWorkerDeployments.result>[number];

/** One Worker script on the account: its name, and the tag the Workers Builds endpoints address it by. @internal */
export type CfWorkerScript = v.InferOutput<typeof CF_OPERATIONS.listWorkerScripts.result>[number];

/** One binding in a Worker's deployed settings. @internal */
export type CfWorkerBinding = v.InferOutput<typeof CF_OPERATIONS.getWorkerSettings.result>["bindings"][number];

/** Where a Cloudflare call failed: in transport, at the API, in parsing, in paging, or against the result schema. @public */
export type CfApiClientErrorKind = "network" | "api" | "parse" | "paging" | "schema";

/** A failed Cloudflare call, carrying its HTTP status, the API's error entries and any `Retry-After`. @public */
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

/** How a list endpoint pages: by page number or by cursor. @internal */
export type CfPaging = "page" | "cursor";

/** A named Cloudflare call with the schema its result is validated against. @internal */
export interface CfOperation<T> {
  name: string;
  result: v.GenericSchema<unknown, T>;
  /** Safe to resend after an unknown outcome, so the client retries it on a 429, a 5xx or a transport failure. */
  idempotent?: boolean;
  /** The JSON body's media type, `application/json` when absent; a `FormData` body sends none of its own. */
  contentType?: "application/merge-patch+json";
}

/** A Cloudflare list call, with how it pages and the page size it asks for. @internal */
export interface CfListOperation<T> extends CfOperation<T[]> {
  paging: CfPaging;
  /** The page size asked for, 100 when absent, for an endpoint that caps it lower. */
  perPage?: number;
}

/** A Cloudflare API client whose every verb validates the reply and returns a `Result`. @internal */
export interface CfClient {
  get<T>(path: string, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  list<T>(path: string, operation: CfListOperation<T>): Promise<Result<T[], CfApiClientError>>;
  post<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  put<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  patch<T>(path: string, body: unknown, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
  delete<T>(path: string, operation: CfOperation<T>): Promise<Result<T, CfApiClientError>>;
}

/** Why a Cloudflare call failed, at the granularity a result row cares about. @public */
export type CfFailureKind = "not-found" | "auth" | "network" | "other";

/** An API-token permission, as an auth failure names it. @internal */
export interface CfTokenPermission {
  name: string;
  /** Which access level each kind of run needs, and any restriction on the token that carries it. */
  grants: string;
}

/** How a Cloudflare failure is described: redacted or not, and which permission and API surface it names. @internal */
export interface DescribeCfFailureOptions {
  /** A schema refusal's own message is kept even so. */
  redactMessage?: boolean;
  /** The permission an auth failure names; `WORKER_PERMISSION` when absent. */
  permission?: CfTokenPermission;
  /** The account-level API the failed read addressed; absent for a read of the Worker script, whose name a not-found then carries. */
  surface?: string;
}
