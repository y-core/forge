import type { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import {
  createAdminElevateActions,
  createAdminUserActions,
  createEmailChangeActions,
  createPasskeyAccountEnrollActions,
  createPasskeyEnrollActions,
  createPasskeyManageActions,
  createPasskeyStepUpActions,
  createRecoveryCodeActions,
  createSessionActions,
  createSigninActions,
  createSignoutActions,
  createSignupActions,
  createTotpEnrollActions,
  createTotpManageActions,
  createUnlockActions,
  createVerifyActions,
} from "./actions";
import {
  loadAccountFactors,
  loadAccountSessions,
  loadAccountPasskeyEnroll,
  loadAdminElevate,
  loadAdminUser,
  loadAdminUserEdit,
  loadAdminUserFactors,
  loadAdminUsers,
  loadEmailChange,
  loadEnrollTotp,
  loadPasskey,
  loadPasskeyEdit,
  loadPasskeyEnroll,
  loadPasskeyList,
  loadRecoveryCodes,
  loadSignin,
  loadSignoutConfirm,
  loadSignup,
  loadTotpEnroll,
  loadTotpReplace,
  loadUnlock,
  loadVerify,
} from "./loaders";
import type { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type { AuthWebOptions } from "./types";

function authPage<Bindings>(
  load: (c: AppContext<Bindings>, options: AuthWebOptions<Bindings>) => Promise<Response>,
  options: AuthWebOptions<Bindings>,
): RequestHandler {
  return (context) => load(getAppContext<Bindings>(context), options);
}

// One `app.map` per group of `AUTH_ROUTE_GROUPS`, because a controller must supply every leaf at
// its own level: the group cut and the controller cut are the same cut.
/** Mounts the sign-in, sign-up, verification and passkey-enrollment routes on `app`. @public */
export function registerAuth<Bindings extends object>(
  app: Forge<Bindings>,
  routes: ReturnType<typeof defineAuthRoutes<string>>,
  options: AuthWebOptions<Bindings>,
): void {
  app.map(routes, {
    actions: {
      signin: authPage(loadSignin, options),
      signup: authPage(loadSignup, options),
      signoutConfirm: authPage(loadSignoutConfirm, options),
      unlock: authPage(loadUnlock, options),
      ...createSigninActions(options),
      ...createSignupActions(options),
      ...createSignoutActions(options),
      ...createUnlockActions(options),
    },
  });
  app.map(routes.verify, { actions: { show: authPage(loadVerify, options), ...createVerifyActions(options) } });
  app.map(routes.verify.ceremony, { actions: { ...createPasskeyStepUpActions(options) } });
  app.map(routes.enroll, {
    actions: { passkey: authPage(loadPasskeyEnroll, options), totp: authPage(loadEnrollTotp, options), ...createTotpEnrollActions(options) },
  });
  app.map(routes.enroll.ceremony, { actions: { ...createPasskeyEnrollActions(options) } });
}

/** Mounts the signed-in self-service routes — passkeys, authenticator app, recovery codes, email change and the session list — on `app`. @public */
export function registerAccount<Bindings extends object>(
  app: Forge<Bindings>,
  routes: ReturnType<typeof defineAccountRoutes<string>>,
  options: AuthWebOptions<Bindings>,
): void {
  app.map(routes, {
    actions: {
      passkeys: authPage(loadPasskeyList, options),
      passkeyEnroll: authPage(loadAccountPasskeyEnroll, options),
      passkey: authPage(loadPasskey, options),
      passkeyEdit: authPage(loadPasskeyEdit, options),
      totp: authPage(loadTotpEnroll, options),
      totpReplace: authPage(loadTotpReplace, options),
      emailChange: authPage(loadEmailChange, options),
      factors: authPage(loadAccountFactors, options),
      recoveryCodes: authPage(loadRecoveryCodes, options),
      sessions: authPage(loadAccountSessions, options),
      ...createPasskeyManageActions(options),
      ...createRecoveryCodeActions(options),
      ...createTotpManageActions(options),
      ...createEmailChangeActions(options),
      ...createSessionActions(options),
    },
  });
  app.map(routes.passkeyCeremony, { actions: { ...createPasskeyAccountEnrollActions(options) } });
}

/** Mounts the administrative user routes and the deliberately not admin-gated elevation routes on `app`. @public */
export function registerAdmin<Bindings extends object>(
  app: Forge<Bindings>,
  routes: ReturnType<typeof defineAdminRoutes<string>>,
  options: AuthWebOptions<Bindings>,
): void {
  app.map(routes.users, {
    actions: {
      list: authPage(loadAdminUsers, options),
      show: authPage(loadAdminUser, options),
      edit: authPage(loadAdminUserEdit, options),
      factors: authPage(loadAdminUserFactors, options),
      ...createAdminUserActions(options),
    },
  });
  app.map(routes.elevate, { actions: { show: authPage(loadAdminElevate, options), ...createAdminElevateActions(options) } });
}
