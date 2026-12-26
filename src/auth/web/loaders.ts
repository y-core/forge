import type { AppContext } from "../../context/types";
import { CSRF_HEADER_DEFAULT } from "../../form/constants";
import { issueCsrfToken } from "../../form/csrf";
import { csrfHeaderCtx } from "../../form/csrf-context";
import { sessionCtx } from "../../session/session";
import { AUTH_SITE_DATA_OWED_SESSION_KEY } from "./identity";
import { authConsoleFrame } from "./options";
import { renderAuthPage } from "./render";
import { AUTH_VIEW_GUARDS, resolveAuthView } from "./resolve";
import { hasSiteDataOwedCookie } from "./site-data";
import type { AuthPageFrame, AuthPageState, AuthWebOptions } from "./types";
import type { AuthViewName } from "./types";
import type { AuthViewRequest } from "./types";
import type { AuthSiteDataProps } from "./views/types";

async function owedSiteData<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<AuthSiteDataProps | undefined> {
  const owed = sessionCtx.getOptional(c)?.get(AUTH_SITE_DATA_OWED_SESSION_KEY) === true || (await hasSiteDataOwedCookie(c));
  if (!owed) return undefined;
  const path = options.paths.auth.signoutSiteData();
  return { path, csrfToken: await issueCsrfToken(c, path), csrfHeader: csrfHeaderCtx.getOptional(c) ?? CSRF_HEADER_DEFAULT };
}

async function authPage<Name extends AuthViewName, Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  request: AuthViewRequest<Name>,
  frame?: AuthPageFrame,
): Promise<Response> {
  const resolved = await resolveAuthView(c, options, request);
  if (!resolved.ok) return resolved.error;
  const { views, returnParam } = options;
  const { props, status } = resolved.data;
  const siteData = await owedSiteData(c, options);
  return renderAuthPage(c, {
    name: request.name,
    props,
    returnParam,
    ...(views === undefined ? {} : { views }),
    ...(status === undefined ? {} : { status }),
    ...(siteData === undefined ? {} : { siteData }),
    ...(frame === undefined ? {} : { frame }),
  });
}

/** The sign-in page, whose primary affordance is whichever factor the deployment made primary. @public */
export function loadSignin<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "signin", state, guarded: AUTH_VIEW_GUARDS.signin });
}

/** The sign-up page — one address field, whatever factors the deployment offers. @public */
export function loadSignup<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "signup", state, guarded: AUTH_VIEW_GUARDS.signup });
}

/** The sign-out confirmation, where a sign-out refused for its token is sent for a fresh one. @public */
export function loadSignoutConfirm<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "signoutConfirm", state, guarded: AUTH_VIEW_GUARDS.signoutConfirm });
}

/** The page an emailed-code unlock link opens, which spends nothing until its button is pressed; a link with no token or one the flow refuses answers `422`. @public */
export function loadUnlock<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "unlock", state, guarded: AUTH_VIEW_GUARDS.unlock });
}

/** The verification page, whose affordance is the code field or a ceremony, per the factor. @public */
export function loadVerify<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "verify", state, guarded: AUTH_VIEW_GUARDS.verify });
}

/** The page a visitor lands on when the factor policy says they still owe an enrollment. @public */
export function loadPasskeyEnroll<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "enrollPasskey", state, guarded: AUTH_VIEW_GUARDS.enrollPasskey });
}

/** The passkey enrollment page a settled visitor reaches from their account, outside the pending-enrollment group. @public */
export function loadAccountPasskeyEnroll<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountPasskeyEnroll", state, guarded: AUTH_VIEW_GUARDS.accountPasskeyEnroll });
}

/** The authenticator-app page a visitor owing that enrollment lands on, outside the account group the enrollment guard closes. @public */
export function loadEnrollTotp<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "enrollTotp", state, guarded: AUTH_VIEW_GUARDS.enrollTotp });
}

/** The visitor's registered passkeys, each with its rename and remove affordances. @public */
export function loadPasskeyList<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountPasskeys", state, guarded: AUTH_VIEW_GUARDS.accountPasskeys });
}

/** One registered passkey on its own, which is what an htmx row refresh asks for. @public */
export function loadPasskey<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "accountPasskey", state, guarded: AUTH_VIEW_GUARDS.accountPasskey });
}

/** The rename page for one registered passkey. @public */
export function loadPasskeyEdit<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountPasskeyEdit", state, guarded: AUTH_VIEW_GUARDS.accountPasskeyEdit });
}

/** The authenticator-app page: the once-only secret and its confirmation, or the settled enrollment. @public */
export function loadTotpEnroll<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "accountTotp", state, guarded: AUTH_VIEW_GUARDS.accountTotp });
}

/** The page replacing a settled authenticator app: a new secret, confirmed by a code from it before the old one stops working. @public */
export function loadTotpReplace<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountTotpReplace", state, guarded: AUTH_VIEW_GUARDS.accountTotpReplace });
}

/** The email-change page: request a change, then wait for the confirmation to be clicked. @public */
export function loadEmailChange<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountEmailChange", state, guarded: AUTH_VIEW_GUARDS.accountEmailChange });
}

/** The page a mailed email-change link opens, which spends nothing until its button is pressed; a link with no token or one the flow refuses answers `422`. @public */
export function loadEmailChangeConfirm<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountEmailChangeConfirm", state, guarded: AUTH_VIEW_GUARDS.accountEmailChangeConfirm });
}

/** The account home: who is signed in, the account pages, and the link back to the app a `client` names. @public */
export function loadAccountHome<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountHome", state, guarded: AUTH_VIEW_GUARDS.accountHome });
}

/** The visitor's own factors, as the panel an htmx press swaps in. @public */
export function loadAccountFactors<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountFactors", state, guarded: AUTH_VIEW_GUARDS.accountFactors });
}

/** The recovery-code page: the codes left, and a freshly staged set when `state` carries one. @public */
export function loadRecoveryCodes<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountRecoveryCodes", state, guarded: AUTH_VIEW_GUARDS.accountRecoveryCodes });
}

/** The visitor's live sessions, each other one with its sign-out, and the sign-out of all of them. @public */
export function loadAccountSessions<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountSessions", state, guarded: AUTH_VIEW_GUARDS.accountSessions });
}

/** The visitor's recent security events, newest first. @public */
export function loadAccountActivity<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "accountActivity", state, guarded: AUTH_VIEW_GUARDS.accountActivity });
}

/** One named account's factors, as an administrator reads them — the same panel, minus the management links. @public */
export function loadAdminUserFactors<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(
    c,
    options,
    { name: "adminUserFactors", state, guarded: AUTH_VIEW_GUARDS.adminUserFactors },
    authConsoleFrame(c, options, "users"),
  );
}

/** The administrative user listing, with its search form and its forward cursor. @public */
export function loadAdminUsers<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "adminUsers", state, guarded: AUTH_VIEW_GUARDS.adminUsers }, authConsoleFrame(c, options, "users"));
}

/** One account as an administrator sees it. @public */
export function loadAdminUser<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state: AuthPageState = {}): Promise<Response> {
  return authPage(c, options, { name: "adminUser", state, guarded: AUTH_VIEW_GUARDS.adminUser }, authConsoleFrame(c, options, "users"));
}

/** One account's role, status and deletion controls. @public */
export function loadAdminUserEdit<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "adminUserEdit", state, guarded: AUTH_VIEW_GUARDS.adminUserEdit }, authConsoleFrame(c, options, "users"));
}

/** The first-admin claim: one explicit confirmation, disabled with its reason once an admin exists. @public */
export function loadAdminElevate<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  state: AuthPageState = {},
): Promise<Response> {
  return authPage(c, options, { name: "adminElevate", state, guarded: AUTH_VIEW_GUARDS.adminElevate });
}
