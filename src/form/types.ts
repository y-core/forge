import type { RequestContext } from "@remix-run/fetch-router";

import type { Refusal } from "../context/types";
import type { KeyRingResolver } from "../crypto/keyring/types";
import type { GuardResult } from "../result/types";

/** @public */
export interface CsrfTokenOptions {
  subject?: string;
  /** The instant the token is stamped with, in epoch milliseconds; defaults to `Date.now()`. */
  at?: number;
}

/** @public */
export interface CsrfVerifyOptions {
  /** The oldest token accepted, in whole milliseconds of at least 1; defaults to `CSRF_MAX_AGE_MS_DEFAULT`. */
  maxAgeMs?: number;
  subject?: string;
  /** The instant the token's age is judged at, in epoch milliseconds; defaults to `Date.now()`. */
  at?: number;
}

/** @public */
export interface FormToObjectOptions {
  drop?: ReadonlySet<string>;
}

/** @public */
export interface ParseFormDataOptions {
  /** The largest body read, in bytes: a whole number of at least 1. Defaults to 100 KiB. */
  maxBytes?: number;
}

/** The read-only `FormData` view that `parseFormData` resolves to. @public */
export interface ReadonlyFormData {
  get(name: string): FormDataEntryValue | null;
  getAll(name: string): FormDataEntryValue[];
  has(name: string): boolean;
  entries(): IterableIterator<[string, FormDataEntryValue]>;
  keys(): IterableIterator<string>;
  values(): IterableIterator<FormDataEntryValue>;
  forEach(callback: (value: FormDataEntryValue, key: string, parent: ReadonlyFormData) => void, thisArg?: unknown): void;
  [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;
}

/** Why a Turnstile verification did not pass. @public */
export type TurnstileFailure =
  | "action-mismatch"
  | "cdata-mismatch"
  | "hostname-mismatch"
  | "missing-token"
  | "network-error"
  | "parse-error"
  | "timeout"
  | "verification-failed";

/** Result of a Cloudflare Turnstile verification. @public */
export type TurnstileResult = GuardResult<TurnstileFailure>;

/** Constraints a Turnstile token must satisfy to pass `verifyTurnstile`. @public */
export interface TurnstileVerifyOptions {
  /** The action the token must carry; an empty string admits only a token that carries none. */
  expectedAction?: string;
  /** The customer data the token must carry; an empty string admits only a token that carries none. */
  expectedCData?: string;
  expectedHostname: string;
  tokenField?: string;
  remoteIp?: string;
  timeoutMs?: number;
  /** Cancellation from the caller — an abort on it rejects rather than resolving to a `Result`. */
  signal?: AbortSignal;
}

/** A CSRF token as `createCsrfToken` lays it out: the signed payload, its MAC, and the payload's fields, before any is verified. @internal */
export interface CsrfWireToken {
  readonly payload: string;
  readonly signature: Uint8Array<ArrayBuffer>;
  readonly kid: string;
  readonly path: string;
  readonly subject: string;
  readonly timestamp: string;
}

/** Why `verifyCsrfToken` refused a token. @public */
export type CsrfFailure = Exclude<CsrfRefusal, "unbound-subject" | "no-policy">;

/** Result of a CSRF token verification. @public */
export type CsrfResult = GuardResult<CsrfFailure>;

/** Why the CSRF policy refused a mutation: a token failure, or a `subject` resolver that returned nothing to bind to. @public */
export type CsrfRefusal = Extract<Refusal, { guard: "csrf"; status: 403 }>["reason"];

/** Options for the app's CSRF policy, as `MiddlewareCsrfPolicy` and `createCsrfMintStage` take them. @public */
export interface CsrfPolicyOptions<Bindings = Record<string, unknown>> {
  ring: KeyRingResolver<Bindings>;
  tokenField?: string;
  headerName?: string;
  /** `"session"` binds every token to the chain session's id, resolved by `applyMiddlewareChain`; `false` mints path-only tokens. */
  // eslint-disable-next-line typescript/no-explicit-any -- context shape varies
  subject: "session" | ((context: RequestContext<any, any>) => string | undefined) | false;
  maxBytes?: number;
  /** How long a token verifies, in milliseconds; defaults to `CSRF_MAX_AGE_MS_DEFAULT`. */
  maxAgeMs?: number;
  /** The clock tokens are stamped and aged by, in epoch milliseconds; defaults to `Date.now`. */
  now?: () => number;
}

/** Options for `createCsrfMintStage`: the app's CSRF policy, plus `verifiedInRoute` for a router built with `createRouter`. @public */
export interface CsrfMintStageOptions<Bindings = Record<string, unknown>> extends CsrfPolicyOptions<Bindings> {
  /** Arm nothing and leave `verifyCsrfToken` to the route; a forge app throws on it. */
  verifiedInRoute?: boolean;
}

/** Whether `secretKey` may verify a Turnstile token against siteverify's fixed testing answer; the strict answer throws on a testing secret. @internal */
export type RelaxTestingSecret = (secretKey: string) => boolean;
