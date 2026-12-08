import { del, get, patch, post, route } from "@remix-run/fetch-router/routes";

import type { AuthRouteGroup } from "./types";

/** Every group the builders below produce — a nested group exists only where its guards or medium differ from its parent's. @public */
export const AUTH_ROUTE_GROUPS: readonly AuthRouteGroup[] = [
  { path: ["auth"], guards: [], medium: "html" },
  // Both admit an anonymous visitor and a signed-in one, and both are where a session clears an
  // owed step-up — so `clearsStepUp`, or a `require-auth` that refused one would deadlock it.
  { path: ["auth", "verify"], guards: ["resolve-auth"], medium: "html", clearsStepUp: true },
  { path: ["auth", "verify", "ceremony"], guards: ["require-auth"], medium: "json", clearsStepUp: true },
  { path: ["auth", "enroll"], guards: ["require-auth", "require-pending-enrollment"], medium: "html" },
  { path: ["auth", "enroll", "ceremony"], guards: ["require-auth", "require-pending-enrollment"], medium: "json" },
  { path: ["account"], guards: ["require-auth", "require-enrollment", "require-fresh-step-up"], medium: "html" },
  { path: ["account", "passkeyCeremony"], guards: ["require-auth", "require-enrollment", "require-fresh-step-up"], medium: "json" },
  { path: ["admin"], guards: [], medium: "html" },
  { path: ["admin", "users"], guards: ["require-auth", "require-enrollment", "require-admin", "require-fresh-step-up"], medium: "html" },
  { path: ["admin", "elevate"], guards: ["require-auth", "require-enrollment", "require-fresh-step-up", "require-approval"], medium: "html" },
];

/** Builds the unauthenticated sign-in, sign-up and enrollment routes under `basePath`. @public */
export function defineAuthRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    signin: get("/signin"),
    signinSubmit: post("/signin"),
    signup: get("/signup"),
    signupSubmit: post("/signup"),
    signoutConfirm: get("/signout"),
    signout: post("/signout"),
    signoutSiteData: post("/signout/site-data"),
    unlock: get("/unlock/:token"),
    unlockSubmit: post("/unlock"),
    verify: {
      show: get("/verify"),
      submit: post("/verify"),
      resend: post("/verify/resend"),
      ceremony: { begin: post("/verify/passkey/begin"), finish: post("/verify/passkey/finish") },
    },
    enroll: {
      passkey: get("/enroll/passkey"),
      totp: get("/enroll/totp"),
      totpEnroll: post("/enroll/totp"),
      totpBegin: post("/enroll/totp/begin"),
      ceremony: { begin: post("/enroll/passkey/register/begin"), finish: post("/enroll/passkey/register/finish") },
    },
  });
}

/** Builds the signed-in self-service routes — factor management, email change and the session list — under `basePath`. @public */
export function defineAccountRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    passkeys: get("/passkeys"),
    passkeyEnroll: get("/passkeys/new"),
    passkeyCeremony: { begin: post("/passkeys/register/begin"), finish: post("/passkeys/register/finish") },
    passkey: get("/passkeys/:id"),
    passkeyEdit: get("/passkeys/:id/edit"),
    passkeyRename: patch("/passkeys/:id"),
    passkeyRemove: del("/passkeys/:id"),
    totp: get("/totp"),
    totpEnroll: post("/totp"),
    totpBegin: post("/totp/begin"),
    totpRemove: del("/totp"),
    totpReplace: get("/totp/replace"),
    totpReplaceConfirm: post("/totp/replace"),
    totpReplaceBegin: post("/totp/replace/begin"),
    factors: get("/factors"),
    recoveryCodes: get("/recovery-codes"),
    recoveryCodesGenerate: post("/recovery-codes"),
    recoveryCodesConfirm: post("/recovery-codes/confirm"),
    emailChange: get("/email-change"),
    emailChangeSubmit: post("/email-change"),
    sessions: get("/sessions"),
    sessionRevoke: post("/sessions/revoke"),
    sessionsRevokeOthers: post("/sessions/revoke-others"),
  });
}

/** Builds the admin user-management routes and the deliberately not admin-gated elevation routes under `basePath`. @public */
export function defineAdminRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    users: {
      list: get("/users"),
      show: get("/users/:id"),
      edit: get("/users/:id/edit"),
      factors: get("/users/:id/factors"),
      resetFactors: post("/users/:id/factors/reset"),
      clearLocks: post("/users/:id/factors/unlock"),
      update: patch("/users/:id"),
      remove: del("/users/:id"),
    },
    elevate: { show: get("/elevate"), submit: post("/elevate") },
  });
}
