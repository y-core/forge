import type { Middleware } from "@remix-run/fetch-router";

import { createRefusalAnswer } from "../../security/refusal";
import { authAdmitted } from "../web/guards";
import { authGrantCtx } from "./services";
import type { AuthClientRoleGuardOptions } from "./types";

// The refusal is the one `requireAdmin` gives, `guard: "admin"`: an app's administrator is itself a
// grant role (`AUTH_CENTRAL.md` §4), so a hook that answers one answers both.
/** Refuses with 403 a request whose grant on the auth host carries none of `roles`; `requireAuth` over `createAuthRelyingServices` must run first. @public */
export function requireClientRole<Bindings = Record<string, unknown>>(
  roles: readonly string[],
  options: AuthClientRoleGuardOptions<Bindings> = {},
): Middleware {
  if (roles.length === 0) throw new Error("requireClientRole: `roles` is empty, so every request would be refused — name at least one role.");
  const admitted = new Set(roles);
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);
  return (context, next) => {
    const grant = authGrantCtx.getOptional(context);
    if (grant === undefined || !authAdmitted(context)) {
      throw new Error(
        "requireClientRole: no grant on this request — `requireAuth` reading `createAuthRelyingServices` must run before it, which resolves the grant it reads.",
      );
    }
    return admitted.has(grant.role) ? next() : answer(context, { guard: "admin", status: 403 });
  };
}
