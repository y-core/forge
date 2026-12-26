/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "@remix-run/fetch-router";

import { mergeMeta } from "../../app/meta";
import { renderShell } from "../../app/shell";
import type { PageMeta } from "../../app/types";
import type { AppContext } from "../../context/types";
import { createFragmentResponse } from "../../http/response";
import { isPartial } from "../../render/htmx/htmx-headers";
import { renderToString } from "../../render/jsx/render-to-string";
import type { FC, JSXNode } from "../../render/jsx/types";
import { AUTH_COPY } from "./content";
import { rememberThemeHint } from "./theme";
import type { AuthPageFrame, AuthPageOptions, AuthViewName, AuthViewProps } from "./types";
import { AccountHomeView } from "./views/account-home";
import { AdminElevateView } from "./views/admin-elevate";
import { AdminUserEditView } from "./views/admin-user-edit";
import { AdminUsersView } from "./views/admin-users";
import { EmailChangeConfirmView, EmailChangeView } from "./views/email-change";
import { AuthFactorsView } from "./views/factors";
import { PasskeyEditView } from "./views/passkey-edit";
import { PasskeyEnrollView } from "./views/passkey-enroll";
import { PasskeyListView } from "./views/passkey-list";
import { RecoveryCodesView } from "./views/recovery-codes";
import { SecurityEventListView } from "./views/security-events";
import { SessionListView } from "./views/session-list";
import { SigninView } from "./views/signin";
import { SignoutConfirmView } from "./views/signout";
import { SignupView } from "./views/signup";
import { AuthSiteData } from "./views/site-data";
import { TotpEnrollView } from "./views/totp-enroll";
import { UnlockView } from "./views/unlock";
import { VerifyView } from "./views/verify";

/** Forge's own markup for each page name. @public */
export const AUTH_VIEWS: { readonly [Name in AuthViewName]: FC<AuthViewProps[Name]> } = {
  signin: SigninView,
  signup: SignupView,
  signoutConfirm: SignoutConfirmView,
  unlock: UnlockView,
  verify: VerifyView,
  enrollPasskey: PasskeyEnrollView,
  enrollTotp: TotpEnrollView,
  accountHome: AccountHomeView,
  accountPasskeys: PasskeyListView,
  accountPasskeyEnroll: PasskeyEnrollView,
  accountPasskey: PasskeyListView,
  accountPasskeyEdit: PasskeyEditView,
  accountTotp: TotpEnrollView,
  accountTotpReplace: TotpEnrollView,
  accountEmailChange: EmailChangeView,
  accountEmailChangeConfirm: EmailChangeConfirmView,
  accountFactors: AuthFactorsView,
  accountRecoveryCodes: RecoveryCodesView,
  accountSessions: SessionListView,
  accountActivity: SecurityEventListView,
  adminUsers: AdminUsersView,
  adminUser: AdminUserEditView,
  adminUserEdit: AdminUserEditView,
  adminUserFactors: AuthFactorsView,
  adminElevate: AdminElevateView,
};

const AUTH_PAGE_TITLES: { readonly [Name in AuthViewName]: string | ((props: AuthViewProps[Name]) => string) } = {
  signin: (props) => AUTH_COPY.signin.heading(props.appName),
  signup: (props) => AUTH_COPY.signup.heading(props.appName),
  signoutConfirm: AUTH_COPY.signout.heading,
  unlock: AUTH_COPY.unlock.heading,
  verify: AUTH_COPY.verify.heading,
  enrollPasskey: AUTH_COPY.passkeyEnroll.heading,
  enrollTotp: (props) => AUTH_COPY.totp.heading(props.state),
  accountHome: AUTH_COPY.accountHome.heading,
  accountPasskeys: AUTH_COPY.passkeyList.heading,
  accountPasskeyEnroll: AUTH_COPY.passkeyEnroll.heading,
  accountPasskey: AUTH_COPY.passkeyList.heading,
  accountPasskeyEdit: AUTH_COPY.passkeyEdit.heading,
  accountTotp: (props) => AUTH_COPY.totp.heading(props.state),
  accountTotpReplace: (props) => AUTH_COPY.totp.heading(props.state),
  accountEmailChange: AUTH_COPY.emailChange.heading,
  accountEmailChangeConfirm: (props) => AUTH_COPY.emailChangeConfirm.heading(props.state),
  accountFactors: AUTH_COPY.factors.heading,
  accountRecoveryCodes: AUTH_COPY.recoveryCodes.heading,
  accountSessions: AUTH_COPY.sessions.heading,
  accountActivity: AUTH_COPY.activity.heading,
  adminUsers: AUTH_COPY.admin.usersHeading,
  adminUser: (props) => props.user.email,
  adminUserEdit: (props) => props.user.email,
  adminUserFactors: AUTH_COPY.factors.heading,
  adminElevate: AUTH_COPY.admin.elevateHeading,
};

function authPageTitle<Name extends AuthViewName>(name: Name, props: AuthViewProps[Name]): string {
  const title: string | ((props: AuthViewProps[Name]) => string) = AUTH_PAGE_TITLES[name];
  return typeof title === "string" ? title : title(props);
}

function withNoStore(headers: Record<string, string> | undefined): Record<string, string> {
  if (headers === undefined) return { "cache-control": "no-store" };
  const named = Object.keys(headers).some((key) => key.toLowerCase() === "cache-control");
  return named ? headers : { ...headers, "cache-control": "no-store" };
}

/** Renders one auth page as a full document or an htmx fragment, honoring a consumer's view override. @public */
export async function renderAuthPage<Name extends AuthViewName>(
  // eslint-disable-next-line typescript/no-explicit-any -- bindings and params are irrelevant to the medium decision
  c: RequestContext<any, any>,
  options: AuthPageOptions<Name>,
): Promise<Response> {
  const View = options.views?.[options.name] ?? options.view ?? AUTH_VIEWS[options.name];
  const view = <View {...options.props} />;
  const { siteData } = options;
  const content =
    siteData === undefined ? (
      view
    ) : (
      <>
        {view}
        <AuthSiteData {...siteData} />
      </>
    );
  return renderAuthDocument(c, content, {
    page: options.name,
    title: authPageTitle(options.name, options.props),
    meta: options.meta,
    status: options.status,
    headers: options.headers,
    returnParam: options.returnParam,
    frame: options.frame,
  });
}

/** Renders `content` as a full `noindex`, `no-store` document in the auth mount, or as an htmx fragment. @internal */
export async function renderAuthDocument(
  // eslint-disable-next-line typescript/no-explicit-any -- bindings and params are irrelevant to the medium decision
  c: RequestContext<any, any>,
  content: JSXNode,
  page: {
    readonly page: string;
    readonly title: string;
    readonly meta?: Partial<PageMeta> | undefined;
    readonly status?: number | undefined;
    readonly headers?: Record<string, string> | undefined;
    readonly returnParam?: string | undefined;
    readonly frame?: AuthPageFrame | undefined;
  },
): Promise<Response> {
  const status = page.status ?? 200;
  const headers = withNoStore(page.headers);
  await rememberThemeHint(c as AppContext<unknown>, page.returnParam);

  if (isPartial(c)) {
    return createFragmentResponse(await renderToString(content), status, headers);
  }

  const own: PageMeta = { title: page.title, robots: "noindex" };
  const slot = { mount: "auth", page: page.page, meta: page.meta === undefined ? own : mergeMeta(own, page.meta) };
  return renderShell(c, page.frame === undefined ? content : await page.frame(content), slot, { status, headers });
}
