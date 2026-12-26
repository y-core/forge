import { get, patch, post, route } from "@remix-run/fetch-router/routes";

import type { AuthRouteGroup } from "./types";

/** Every group the builders below produce. @public */
export const AUTH_ROUTE_GROUPS: readonly AuthRouteGroup[] = [
  { path: ["auth"], guards: ["resolve-auth"], medium: "html" },
  { path: ["auth", "verify"], guards: ["resolve-auth"], medium: "html", clearsStepUp: true },
  { path: ["auth", "verify", "ceremony"], guards: ["require-auth"], medium: "json", clearsStepUp: true },
  { path: ["auth", "enroll"], guards: ["require-auth", "require-pending-enrollment"], medium: "html" },
  { path: ["auth", "enroll", "ceremony"], guards: ["require-auth", "require-pending-enrollment"], medium: "json" },
  { path: ["account"], guards: ["require-auth", "require-enrollment", "require-fresh-step-up"], medium: "html" },
  { path: ["account", "passkeyCeremony"], guards: ["require-auth", "require-enrollment", "require-fresh-step-up"], medium: "json" },
  { path: ["account", "emailChangeConfirm"], guards: [], medium: "html" },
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
    unlock: get("/unlock"),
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

/** Builds the self-service routes — the account home, factor management, email change and the page its mailed link opens, and the session list — under `basePath`. @public */
export function defineAccountRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    home: get("/"),
    passkeys: get("/passkeys"),
    passkeyEnroll: get("/passkeys/new"),
    passkeyCeremony: { begin: post("/passkeys/register/begin"), finish: post("/passkeys/register/finish") },
    passkey: get("/passkeys/:id"),
    passkeyEdit: get("/passkeys/:id/edit"),
    passkeyRename: patch("/passkeys/:id"),
    passkeyRemove: post("/passkeys/:id/remove"),
    totp: get("/totp"),
    totpEnroll: post("/totp"),
    totpBegin: post("/totp/begin"),
    totpRemove: post("/totp/remove"),
    totpReplace: get("/totp/replace"),
    totpReplaceConfirm: post("/totp/replace"),
    totpReplaceBegin: post("/totp/replace/begin"),
    factors: get("/factors"),
    recoveryCodes: get("/recovery-codes"),
    recoveryCodesGenerate: post("/recovery-codes"),
    recoveryCodesConfirm: post("/recovery-codes/confirm"),
    emailChange: get("/email-change"),
    emailChangeSubmit: post("/email-change"),
    emailChangeConfirm: { show: get("/email-change/confirm"), submit: post("/email-change/confirm") },
    sessions: get("/sessions"),
    sessionRevoke: post("/sessions/revoke"),
    sessionsRevokeOthers: post("/sessions/revoke-others"),
    activity: get("/activity"),
  });
}

/** Builds the admin user-management routes and the elevation routes, which are not admin-gated, under `basePath`. @public */
export function defineAdminRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    users: {
      list: get("/users"),
      show: get("/users/:id"),
      edit: get("/users/:id/edit"),
      factors: get("/users/:id/factors"),
      resetFactors: post("/users/:id/factors/reset"),
      clearLocks: post("/users/:id/factors/unlock"),
      update: post("/users/:id"),
      revokeSession: post("/users/:id/sessions/revoke"),
      revokeSessions: post("/users/:id/sessions/revoke-all"),
      remove: post("/users/:id/remove"),
    },
    elevate: { show: get("/elevate"), submit: post("/elevate") },
  });
}
