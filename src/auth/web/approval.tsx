/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { get, post, route } from "@remix-run/fetch-router/routes";

import type { Forge } from "../../app/forge-app";
import { createContextVar } from "../../context/accessor";
import { getAppContext } from "../../context/types";
import type { AppContext, Middleware, RequestHandler } from "../../context/types";
import { assertUnwrappedKeyRing, createKeyRingResolver } from "../../crypto/keyring/resolver";
import { timingSafeEqual } from "../../crypto/primitives/timing";
import { issueCsrfToken } from "../../form/csrf";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { requestLog } from "../../logging/request-logger";
import { sessionCtx } from "../../session/session";
import { APPROVAL_TTL_MS } from "../config";
import { resolveAuthLimit } from "../limits";
import { readAuthSubmission } from "./actions";
import { AUTH_COPY } from "./content";
import { approvalCode, createAuthFormShape, signApprovalCode } from "./guards";
import { markApproval, NO_SESSION } from "./identity";
import { authBrandTopBar, authCsrfHeader, notFound, turnstileCheckFor, turnstileWidgetFor } from "./options";
import { APPROVAL_RETURN_PARAM, authWithQuery } from "./paths";
import { createAuthRedirect } from "./redirect";
import { renderAuthDocument } from "./render";
import { createApprovalSchema } from "./schemas";
import type { Approval, ApprovalOptions } from "./types";
import { ApprovalView } from "./views/approval";

const UNGUARDED =
  "auth/web approval: the prompt ran without its origin check and rate limit — pass `approval.contribution` to `applyMiddlewareChain`'s `contributions`.";

const MIN_APPROVAL_TTL_MS = 1_000;

const promptGuarded = createContextVar<true>("auth.approval.guarded");

const markGuarded: Middleware = (context, next) => {
  promptGuarded.set(context, true);
  return next();
};

/** The Turnstile action the prompt's challenge is bound to. @internal */
export const APPROVAL_TURNSTILE_ACTION = "approval";

const APPROVAL_REFUSED = "That approval did not go through. Try again.";

/** Builds the one administrator approval a deployment's guarded routes and its prompt page share, refusing a window too short to hold. @public */
export function defineApproval<Bindings = Record<string, unknown>>(options: ApprovalOptions<Bindings>): Approval<Bindings> {
  if (options.origin === undefined) {
    throw new Error(
      "defineApproval: no `origin` policy was passed — the prompt answers a POST, so pass one and a cross-site submission to it is refused.",
    );
  }
  if (options.rateLimit === undefined) {
    throw new Error(
      "defineApproval: no `rateLimit` was passed — the prompt is open to anyone and answers guesses at a shared code, so pass a limit; forge picks no numbers.",
    );
  }
  if (options.ring === undefined) {
    throw new Error(
      "defineApproval: no `ring` was passed — a session holds a digest of the code it was approved under, so pass the app's key ring and a changed code ends the approval.",
    );
  }
  if (options.turnstile === undefined) {
    throw new Error(
      "defineApproval: no `turnstile` was passed — the prompt answers anyone's guess at a shared code, so pass `turnstile: {}` and each guess costs a solved challenge.",
    );
  }
  if (options.icon === undefined) {
    throw new Error(
      "defineApproval: no `icon` was passed — a refused code is drawn with the alert glyph, so pass the icon `AuthWebOptions.icon` holds.",
    );
  }
  assertUnwrappedKeyRing("defineApproval", options.ring);
  const ttlMs = resolveAuthLimit("defineApproval", "ttlMs", options.ttlMs, {
    fallback: APPROVAL_TTL_MS,
    min: MIN_APPROVAL_TTL_MS,
    unit: "millisecond",
    floor: "a window no approval can be inside makes every approved route prompt forever",
  });
  const group = {
    paths: [options.path],
    shape: createAuthFormShape(),
    origin: options.origin,
    rateLimit: options.rateLimit,
    guards: [markGuarded],
  };
  return Object.freeze({
    ...options,
    ring: createKeyRingResolver(options.ring),
    ttlMs,
    contribution: Object.freeze({ guards: [group], csrfCovers: [options.path] }),
  });
}

async function renderPrompt<Bindings>(
  c: AppContext<Bindings>,
  approval: Approval<Bindings>,
  fieldError?: string,
  status?: number,
): Promise<Response> {
  const returnTo = sanitizeRedirectPath(c.url.searchParams.get(APPROVAL_RETURN_PARAM), "");
  const View = approval.view ?? ApprovalView;
  const props = {
    submitPath: returnTo === "" ? approval.path : authWithQuery(approval.path, APPROVAL_RETURN_PARAM, returnTo),
    csrfToken: await issueCsrfToken(c, approval.path),
    ...authCsrfHeader(c),
    fieldError,
    turnstile: await turnstileWidgetFor(c, approval.turnstile, APPROVAL_TURNSTILE_ACTION),
    icon: approval.icon,
    ...authBrandTopBar(approval.brand),
  };
  return renderAuthDocument(c, <View {...props} />, { page: "approval", title: AUTH_COPY.approval.heading, status });
}

async function submitPrompt<Bindings>(c: AppContext<Bindings>, approval: Approval<Bindings>): Promise<Response> {
  const expected = approvalCode(c, approval);
  if (expected === undefined) return notFound();
  const session = sessionCtx.get(c, NO_SESSION);

  const check = await turnstileCheckFor(c, approval.turnstile, APPROVAL_TURNSTILE_ACTION);
  const parsed = await readAuthSubmission(c, createApprovalSchema(), check);
  // One refusal for both: telling a failed challenge from a wrong code tells a script which one to solve.
  if (!parsed.ok || !timingSafeEqual(parsed.data.code, expected)) {
    requestLog.getOptional(c)?.warn("auth.approval.refused", { refusal: parsed.ok ? "mismatch" : "submission" });
    if (!parsed.ok && parsed.error.cause === "too-large") return renderPrompt(c, approval, parsed.error.message, parsed.error.status);
    return renderPrompt(c, approval, APPROVAL_REFUSED, 422);
  }

  markApproval(session, { presentedAt: Date.now(), digest: await signApprovalCode(await approval.ring(c), expected) });
  return createAuthRedirect(c, sanitizeRedirectPath(c.url.searchParams.get(APPROVAL_RETURN_PARAM), "/"));
}

/** Maps `approval`'s prompt page at its path; its guards are `approval.contribution`, registered by `applyMiddlewareChain`. @public */
export function registerApproval<Bindings extends object>(app: Forge<Bindings>, approval: Approval<Bindings>): void {
  const show: RequestHandler = (context) => {
    promptGuarded.get(context, UNGUARDED);
    const c = getAppContext<Bindings>(context);
    return approvalCode(c, approval) === undefined ? notFound() : renderPrompt(c, approval);
  };
  const submit: RequestHandler = (context) => {
    promptGuarded.get(context, UNGUARDED);
    return submitPrompt(getAppContext<Bindings>(context), approval);
  };
  app.map(route({ show: get(approval.path), submit: post(approval.path) }), { actions: { show, submit } });
}
