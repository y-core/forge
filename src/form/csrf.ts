import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import type { Refusal } from "../context/types";
import { assertUnwrappedKeyRing, createKeyRingResolver } from "../crypto/keyring/resolver";
import { signWithKeyRing, verifyWithKeyRing } from "../crypto/keyring/sign";
import type { KeyRing } from "../crypto/keyring/types";
import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../crypto/primitives/base64";
import { bytesToHex, randomBytes, utf8Decode, utf8Encode } from "../crypto/primitives/bytes";
import { isBodyLost } from "../http/request-body";
import { err, ok } from "../result/result";
import { CSRF_MAX_AGE_MS_DEFAULT } from "./config";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT } from "./constants";
import { csrfFieldCtx, csrfHeaderCtx } from "./csrf-context";
import { assertFormMaxBytes, isFormCapConflict, parseFormData } from "./parse-form-data";
import type {
  CsrfMintStageOptions,
  CsrfPolicyOptions,
  CsrfResult,
  CsrfTokenOptions,
  CsrfVerifyOptions,
  CsrfWireToken,
  ParseFormDataOptions,
} from "./types";

const CLOCK_SKEW_MS = 30_000;
const CSRF_PURPOSE = "csrf";

const CSRF_MINTER_KEY = "csrf";

/** Typed accessor for the per-request CSRF minter function `createCsrfMintStage` sets. @public */
export const csrfMinterCtx = createContextVar<(path: string) => Promise<string>>(CSRF_MINTER_KEY);

/** Creates a signed CSRF token embedding the ring's active kid, path, optional subject, timestamp, and a random nonce. @public */
export async function createCsrfToken(ring: KeyRing, path: string, options: CsrfTokenOptions = {}): Promise<string> {
  assertCsrfInstant("createCsrfToken", options.at);
  const kid = ring.activeKeyId;
  const subject = options.subject ?? "";
  if (subject.includes("|")) throw new Error("CSRF subject must not contain '|'");
  const timestamp = (options.at ?? Date.now()).toString();
  const nonce = bytesToHex(randomBytes(16));
  const payload = `${kid}|${path}|${subject}|${timestamp}|${nonce}`;
  const payloadEncoded = base64urlEncode(utf8Encode(payload));
  const { mac } = await signWithKeyRing("createCsrfToken", ring, CSRF_PURPOSE, payload);
  const sigEncoded = base64urlEncode(mac);
  return `${payloadEncoded}.${sigEncoded}`;
}

/** A token's signed payload, its signature and the payload's fields, unverified; `null` when it is not a CSRF token's wire form. @internal */
export function parseCsrfToken(token: string): CsrfWireToken | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  // Canonical spellings only, so one token has one wire form and a padded or `+`/`/` respelling is malformed.
  const signature = base64urlDecodeCanonicalOrNull(token.slice(dotIdx + 1));
  const payloadBytes = base64urlDecodeCanonicalOrNull(token.slice(0, dotIdx));
  if (signature === null || payloadBytes === null) return null;

  let payload: string;
  try {
    payload = utf8Decode(payloadBytes);
  } catch {
    return null;
  }

  // The path alone may hold a "|", so the key id is read from the front and the other fields from the back.
  const parts = payload.split("|");
  if (parts.length < 5) return null;
  const [subject, timestamp] = parts.slice(-3) as [string, string, string];
  return { payload, signature, kid: parts[0] as string, path: parts.slice(1, -3).join("|"), subject, timestamp };
}

/** @public */
export async function verifyCsrfToken(ring: KeyRing, token: string, path: string, options: CsrfVerifyOptions = {}): Promise<CsrfResult> {
  assertCsrfMaxAge("verifyCsrfToken", options.maxAgeMs);
  assertCsrfInstant("verifyCsrfToken", options.at);
  const maxAgeMs = options.maxAgeMs ?? CSRF_MAX_AGE_MS_DEFAULT;
  const at = options.at ?? Date.now();

  if (!token) return err("missing-token");

  const parsed = parseCsrfToken(token);
  if (parsed === null) return err("invalid-format");
  const { payload: payloadStr, signature: sigBytes, kid, path: tokenPath, subject: tokenSubject, timestamp: timestampStr } = parsed;
  // The signature before the claims: a forged token is reported as forged, never as an expired or misrouted one.
  const verdict = await verifyWithKeyRing("verifyCsrfToken", ring, CSRF_PURPOSE, kid, payloadStr, sigBytes);
  if (verdict === "no-key") return err("unknown-key");
  if (verdict === "forged") return err("invalid-signature");

  const timestamp = Number(timestampStr);
  if (!Number.isInteger(timestamp)) return err("expired");
  if (timestamp > at + CLOCK_SKEW_MS) return err("future-timestamp");
  if (at - timestamp > maxAgeMs) return err("expired");

  if (tokenPath !== path) return err("path-mismatch");

  if (tokenSubject !== (options.subject ?? "")) return err("subject-mismatch");

  return ok();
}

/** Mints a CSRF token bound to the pathname `path` resolves to, using the minter the app's CSRF policy set; an empty `path` throws. @public */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for csrf minting
export async function issueCsrfToken(context: RequestContext<any, any>, path: string): Promise<string> {
  if (!path) {
    throw new Error("issueCsrfToken: a non-empty action path is required to mint a CSRF token");
  }
  const mint = csrfMinterCtx.get(
    context,
    "issueCsrfToken: no CSRF minter on context — cover this route with the chain's `csrf` policy (its `paths`, outside its `exclude`), or mount createCsrfMintStage on it; a request refused by a guard group's `shape`, `origin` or `rateLimit` is answered before the mint",
  );
  return mint(path);
}

function assertCsrfInstant(operation: string, at: number | undefined): void {
  // `NaN` answers false to every comparison, so an age judged at it never expires.
  if (at !== undefined && !Number.isInteger(at)) throw new Error(`${operation}: at is ${at}, which is not a whole number of epoch milliseconds.`);
}

/** Throws unless `maxAgeMs` is a whole number of at least one millisecond, naming `operation` as the function the consumer called. @internal */
export function assertCsrfMaxAge(operation: string, maxAgeMs: number | undefined): void {
  if (maxAgeMs === undefined) return;
  if (!Number.isInteger(maxAgeMs)) throw new Error(`${operation}: maxAgeMs is ${maxAgeMs}, which is not a whole number.`);
  if (maxAgeMs < 1) {
    throw new Error(`${operation}: maxAgeMs is ${maxAgeMs}, below the 1-millisecond floor — a token that never verifies refuses every mutation.`);
  }
}

/** Throws when a CSRF policy's `ring` is `createKeyRingResolver`'s wrapper, naming `operation` as the function the consumer called. @internal */
export function assertCsrfRing<Bindings>(operation: string, ring: CsrfPolicyOptions<Bindings>["ring"] | undefined): void {
  if (ring !== undefined) assertUnwrappedKeyRing(operation, ring);
}

interface CsrfRequest {
  publish(): void;
  verify(): Promise<CsrfPolicyRefusal | null>;
}

type CsrfPolicyRefusal = Extract<Refusal, { guard: "csrf" }>;

interface CsrfArming {
  readonly mintedMethod: string;
  readonly verify: (() => Promise<CsrfPolicyRefusal | null>) | null;
}

const csrfArmedCtx = createContextVar<CsrfArming>("csrfArmed");

const csrfVerifyAheadCtx = createContextVar<boolean>("csrfVerifyAhead");

/** Set by a middleware chain built with no `csrf` policy, so the router's final stage refuses a mutation no mint stage recorded. @internal */
export const csrfPolicyRequiredCtx = createContextVar<true>("csrfPolicyRequired");

const CSRF_NO_VERIFY_AHEAD =
  "createCsrfMintStage: nothing verifies this mutation's CSRF token after this stage — mount it with `app.use` on a forge app, whose router verifies the token, or on a router built with `createRouter` pass `verifiedInRoute: true` and call `verifyCsrfToken` in the route.";
const CSRF_MOUNTED_AFTER_VERIFY =
  "createCsrfMintStage: mounted in a route's `middleware`, which runs after the app's CSRF verify, so this mutation's token would go unverified — mount it with `app.use`, or use applyMiddlewareChain's `csrf` policy.";
const CSRF_VERIFIED_IN_ROUTE_IN_APP =
  "createCsrfMintStage: `verifiedInRoute` is for a router built with `createRouter`; a forge app's router verifies the token itself — drop `verifiedInRoute`.";

// Narrower than RFC 9110's safe set (`isSafeHttpMethod`): an app can route OPTIONS or TRACE to a handler of its own, so only GET,
// HEAD and a CORS preflight, which a browser sends without a token, skip the verify; any other OPTIONS is held to one.
const CSRF_EXEMPT_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const isCorsPreflight = (method: string, headers: Headers): boolean =>
  method === "OPTIONS" && headers.has("Origin") && headers.has("Access-Control-Request-Method");
const isCsrfExempt = (method: string, headers: Headers): boolean => {
  const upper = method.toUpperCase();
  return CSRF_EXEMPT_METHODS.has(upper) || isCorsPreflight(upper, headers);
};

/** The URL an action `path` names on `base`, whose pathname is what a CSRF token for it is bound to. @internal */
export function targetUrl(path: string, base: URL): URL {
  // Resolved as a reference, "//a" would name a host rather than the path a request to "//a" carries.
  return path.startsWith("/") ? new URL(`${base.origin}${path}`) : new URL(path, base);
}

function csrfRequests<Bindings>(
  options: CsrfPolicyOptions<Bindings>,
  isUnbound: (target: URL) => boolean,
  // eslint-disable-next-line typescript/no-explicit-any -- context shape varies
): (context: RequestContext<any, any>) => CsrfRequest {
  const { tokenField = CSRF_FIELD_DEFAULT, headerName = CSRF_HEADER_DEFAULT, now = () => Date.now() } = options;
  const parseOptions: ParseFormDataOptions = options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {};

  assertUnwrappedKeyRing("createCsrfMintStage", options.ring);
  const resolveRing = createKeyRingResolver(options.ring);

  if (options.subject === "session") {
    throw new Error(
      'createCsrfMintStage: subject "session" is resolved by applyMiddlewareChain\'s `csrf` policy; mounted by hand, pass a resolver reading the session.',
    );
  }
  const resolveSubject = options.subject === false ? null : options.subject;

  let unboundWarned = false;
  const warnUnbound = () => {
    if (unboundWarned) return;
    unboundWarned = true;
    console.warn(
      "[csrf] the `subject` resolver returned undefined or an empty string, so no token can be bound to a session. Register the session middleware, and register it BEFORE the CSRF mint stage (the chain's `csrf` policy does) — a resolver reading the session sees nothing when it runs first. Pass `subject: false` to opt out deliberately.",
    );
  };

  return (context) => {
    const subjectOf = (): string | undefined => {
      const resolved = resolveSubject ? resolveSubject(context) : undefined;
      // A path-only token carries the empty subject, so an empty answer would accept the token any visitor can mint.
      const subject = resolved === "" ? undefined : resolved;
      if (resolveSubject && subject === undefined) warnUnbound();
      return subject;
    };

    return {
      publish() {
        csrfMinterCtx.set(context, async (path: string) => {
          const ring = await resolveRing(context);
          const target = targetUrl(path, context.url);
          const subject = isUnbound(target) ? undefined : subjectOf();
          // The pathname the post back carries, so a path written unencoded or with a query still matches it.
          return createCsrfToken(ring, target.pathname, { ...(subject !== undefined ? { subject } : {}), at: now() });
        });
        csrfFieldCtx.set(context, tokenField);
        csrfHeaderCtx.set(context, headerName);
      },
      async verify() {
        const unbound = isUnbound(context.url);
        const subject = unbound ? undefined : subjectOf();
        if (!unbound && resolveSubject && subject === undefined) {
          return { guard: "csrf", status: 403, reason: "unbound-subject" };
        }

        const headerToken = context.request.headers.get(headerName);
        let token: string | undefined = headerToken ?? undefined;

        if (!token && context.request.body !== null) {
          try {
            const formData = await parseFormData(context, parseOptions);
            token = formData.get(tokenField)?.toString() ?? undefined;
          } catch (error) {
            if (isFormCapConflict(error) || isBodyLost(error)) throw error;
            if ((error as { status?: number }).status === 413) return { guard: "csrf", status: 413, reason: "too-large" };
            return { guard: "csrf", status: 400, reason: "unreadable-body" };
          }
        }

        const ring = await resolveRing(context);
        const result = await verifyCsrfToken(ring, token ?? "", context.url.pathname, {
          ...(subject !== undefined ? { subject } : {}),
          ...(options.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
          at: now(),
        });
        return result.ok ? null : { guard: "csrf", status: 403, reason: result.error };
      },
    };
  };
}

/** Publishes the minter, field and header, and on a mutation arms this policy's verification for `csrfVerifyStage` to run; a token whose target `isUnbound` answers true is path-only. @public */
export function createCsrfMintStage<Bindings = Record<string, unknown>>(
  options: CsrfMintStageOptions<Bindings>,
  isUnbound: (target: URL) => boolean = () => false,
): Middleware {
  assertCsrfMaxAge("createCsrfMintStage", options.maxAgeMs);
  assertFormMaxBytes("createCsrfMintStage", options.maxBytes);
  const verifiedInRoute = options.verifiedInRoute === true;
  const requestFor = csrfRequests(options, isUnbound);
  return (context, next) => {
    const request = requestFor(context);
    request.publish();
    if (isCsrfExempt(context.method, context.request.headers)) {
      csrfArmedCtx.set(context, { mintedMethod: context.method, verify: null });
      return next();
    }
    const ahead = csrfVerifyAheadCtx.getOptional(context);
    if (verifiedInRoute) {
      if (ahead !== undefined) throw new Error(CSRF_VERIFIED_IN_ROUTE_IN_APP);
      return next();
    }
    if (ahead !== true) throw new Error(ahead === false ? CSRF_MOUNTED_AFTER_VERIFY : CSRF_NO_VERIFY_AHEAD);
    csrfArmedCtx.set(context, { mintedMethod: context.method, verify: () => request.verify() });
    return next();
  };
}

function exemptionChangedError(mintedMethod: string, method: string): Error {
  return new Error(
    `Forge: context.method changed after the CSRF mint stage, from "${mintedMethod}" to "${method}", which changes whether the request needs a CSRF token — rewrite the method before the chain's \`csrf\` policy, or in the Worker's fetch export.`,
  );
}

/** Runs the verification a `createCsrfMintStage` armed on this request, at most once, answering a refusal with `answer`, and throws when the method changed whether a token is owed since the mint; a no-op when no mint stage ran. @internal */
export function csrfVerifyStage(
  // eslint-disable-next-line typescript/no-explicit-any -- context shape varies
  answer: (context: RequestContext<any, any>, refusal: Refusal) => Response | Promise<Response>,
): Middleware {
  return async (context, next) => {
    const armed = csrfArmedCtx.getOptional(context);
    if (armed === undefined) return next();
    const headers = context.request.headers;
    if (isCsrfExempt(armed.mintedMethod, headers) !== isCsrfExempt(context.method, headers)) {
      throw exemptionChangedError(armed.mintedMethod, context.method);
    }
    if (armed.verify === null) return next();
    csrfArmedCtx.set(context, { mintedMethod: armed.mintedMethod, verify: null });
    let refusal: Refusal | null;
    try {
      refusal = await armed.verify();
    } catch (error) {
      // Thrown past a request logger that sees no aborted signal, a departed client would be recorded as a failure.
      if (!isBodyLost(error) || context.request.signal.aborted) throw error;
      return new Response(null, { status: 499 });
    }
    return refusal === null ? next() : answer(context, refusal);
  };
}

/** The forge app router's CSRF window: `open` lets a later `createCsrfMintStage` arm a mutation, and `verify` closes it and runs what was armed. @internal */
export function createCsrfFinalVerify(
  // eslint-disable-next-line typescript/no-explicit-any -- context shape varies
  answer: (context: RequestContext<any, any>, refusal: Refusal) => Response | Promise<Response>,
): { readonly open: Middleware; readonly verify: Middleware } {
  const verifyArmed = csrfVerifyStage(answer);
  return {
    open: (context, next) => {
      csrfVerifyAheadCtx.set(context, true);
      return next();
    },
    verify: (context, next) => {
      csrfVerifyAheadCtx.set(context, false);
      const unrecorded = csrfArmedCtx.getOptional(context) === undefined && csrfPolicyRequiredCtx.getOptional(context) === true;
      if (unrecorded && !isCsrfExempt(context.method, context.request.headers)) {
        return answer(context, { guard: "csrf", status: 403, reason: "no-policy" });
      }
      return verifyArmed(context, next);
    },
  };
}
