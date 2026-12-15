import type { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import {
  createAdminElevateActions,
  createAdminUserActions,
  createEmailChangeActions,
  createEmailChangeConfirmActions,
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
import { authGuardedCtx } from "./guards";
import {
  loadAccountFactors,
  loadAccountHome,
  loadAccountActivity,
  loadAccountSessions,
  loadAccountPasskeyEnroll,
  loadAdminElevate,
  loadAdminUser,
  loadAdminUserEdit,
  loadAdminUserFactors,
  loadAdminUsers,
  loadEmailChange,
  loadEmailChangeConfirm,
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

function guardedPost<Bindings>(
  operation: "registerAuth" | "registerAccount",
  route: string,
  handler: RequestHandler,
  options: AuthWebOptions<Bindings>,
): RequestHandler {
  if (options.guards === false) return handler;
  return (context) => {
    authGuardedCtx.get(
      context,
      `${operation}: \`POST ${route}\` ran without the origin check and rate limit \`createAuthGuards\` provides — pass its contribution to \`applyMiddlewareChain\`, or set \`guards: false\` on the options if the app guards this route itself.`,
    );
    return handler(context);
  };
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
      signinSubmit: guardedPost("registerAuth", routes.signinSubmit.pattern.source, createSigninActions(options).signinSubmit, options),
      signupSubmit: guardedPost("registerAuth", routes.signupSubmit.pattern.source, createSignupActions(options).signupSubmit, options),
      ...createSignoutActions(options),
      unlockSubmit: guardedPost("registerAuth", routes.unlockSubmit.pattern.source, createUnlockActions(options).unlockSubmit, options),
    },
  });
  const verify = createVerifyActions(options);
  app.map(routes.verify, {
    actions: {
      show: authPage(loadVerify, options),
      submit: guardedPost("registerAuth", routes.verify.submit.pattern.source, verify.submit, options),
      resend: guardedPost("registerAuth", routes.verify.resend.pattern.source, verify.resend, options),
    },
  });
  app.map(routes.verify.ceremony, { actions: { ...createPasskeyStepUpActions(options) } });
  app.map(routes.enroll, {
    actions: { passkey: authPage(loadPasskeyEnroll, options), totp: authPage(loadEnrollTotp, options), ...createTotpEnrollActions(options) },
  });
  app.map(routes.enroll.ceremony, { actions: { ...createPasskeyEnrollActions(options) } });
}

/** Mounts the self-service routes — the account home, passkeys, authenticator app, recovery codes, email change with the page its mailed link opens, the session list and recent activity — on `app`. @public */
export function registerAccount<Bindings extends object>(
  app: Forge<Bindings>,
  routes: ReturnType<typeof defineAccountRoutes<string>>,
  options: AuthWebOptions<Bindings>,
): void {
  app.map(routes, {
    actions: {
      home: authPage(loadAccountHome, options),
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
      activity: authPage(loadAccountActivity, options),
      ...createPasskeyManageActions(options),
      ...createRecoveryCodeActions(options),
      ...createTotpManageActions(options),
      ...createEmailChangeActions(options),
      ...createSessionActions(options),
    },
  });
  app.map(routes.passkeyCeremony, { actions: { ...createPasskeyAccountEnrollActions(options) } });
  app.map(routes.emailChangeConfirm, {
    actions: {
      show: authPage(loadEmailChangeConfirm, options),
      submit: guardedPost(
        "registerAccount",
        routes.emailChangeConfirm.submit.pattern.source,
        createEmailChangeConfirmActions(options).submit,
        options,
      ),
    },
  });
}

/** Mounts the administrative user routes and the elevation routes, which are not admin-gated, on `app`. @public */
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
