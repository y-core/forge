/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "@remix-run/fetch-router";

import { mergeMeta } from "../../app/meta";
import { renderShell } from "../../app/shell";
import type { PageMeta } from "../../app/types";
import { createFragmentResponse } from "../../http/response";
import { isPartial } from "../../render/htmx/htmx-headers";
import { renderToString } from "../../render/jsx/render-to-string";
import type { FC, JSXNode } from "../../render/jsx/types";
import type { AuthPageOptions, AuthViewName, AuthViewProps } from "./types";
import { AdminElevateView } from "./views/admin-elevate";
import { AdminUserEditView } from "./views/admin-user-edit";
import { AdminUsersView } from "./views/admin-users";
import { EmailChangeView } from "./views/email-change";
import { AuthFactorsView } from "./views/factors";
import { PasskeyEditView } from "./views/passkey-edit";
import { PasskeyEnrolView } from "./views/passkey-enrol";
import { PasskeyListView } from "./views/passkey-list";
import { RecoveryCodesView } from "./views/recovery-codes";
import { SessionListView } from "./views/session-list";
import { SigninView } from "./views/signin";
import { SignoutConfirmView } from "./views/signout";
import { SignupView } from "./views/signup";
import { AuthSiteData } from "./views/site-data";
import { TotpEnrolView } from "./views/totp-enrol";
import { VerifyView } from "./views/verify";

// Keyed by name rather than passed alongside one, so a page cannot be rendered by another page's
// view: the table is what makes `name: "adminUser", view: AdminUsersView` unsayable.
/** Forge's own markup for each page name. @public */
export const AUTH_VIEWS: { readonly [Name in AuthViewName]: FC<AuthViewProps[Name]> } = {
  signin: SigninView,
  signup: SignupView,
  signoutConfirm: SignoutConfirmView,
  verify: VerifyView,
  enrolPasskey: PasskeyEnrolView,
  enrolTotp: TotpEnrolView,
  accountPasskeys: PasskeyListView,
  accountPasskeyEnrol: PasskeyEnrolView,
  accountPasskey: PasskeyListView,
  accountPasskeyEdit: PasskeyEditView,
  accountTotp: TotpEnrolView,
  accountTotpReplace: TotpEnrolView,
  accountEmailChange: EmailChangeView,
  accountFactors: AuthFactorsView,
  accountRecoveryCodes: RecoveryCodesView,
  accountSessions: SessionListView,
  adminUsers: AdminUsersView,
  adminUser: AdminUserEditView,
  adminUserEdit: AdminUserEditView,
  adminUserFactors: AuthFactorsView,
  adminElevate: AdminElevateView,
};

/** The document title forge's default shell gives each page. */
const AUTH_PAGE_TITLES: Readonly<Record<AuthViewName, string>> = {
  signin: "Sign in",
  signup: "Create an account",
  signoutConfirm: "Sign out",
  verify: "Verify",
  enrolPasskey: "Add a passkey",
  enrolTotp: "Add an authenticator app",
  accountPasskeys: "Passkeys",
  accountPasskeyEnrol: "Add a passkey",
  accountPasskey: "Passkeys",
  accountPasskeyEdit: "Rename passkey",
  accountTotp: "Authenticator app",
  accountTotpReplace: "Replace your authenticator app",
  accountEmailChange: "Change email",
  accountFactors: "Factors",
  accountRecoveryCodes: "Recovery codes",
  accountSessions: "Sessions",
  adminUsers: "Users",
  adminUser: "User",
  adminUserEdit: "Edit user",
  adminUserFactors: "Factors",
  adminElevate: "Elevate",
};

// No auth page may sit in a shared cache or come back off the back button after a sign-out; merged
// rather than forced, so a caller stating its own caching keeps it.
/** The page's headers with `Cache-Control: no-store` supplied where the caller named none. */
function withNoStore(headers: Record<string, string> | undefined): Record<string, string> {
  if (headers === undefined) return { "cache-control": "no-store" };
  const named = Object.keys(headers).some((key) => key.toLowerCase() === "cache-control");
  return named ? headers : { ...headers, "cache-control": "no-store" };
}

/** Renders one auth page as a full document or an htmx fragment, honouring a consumer's view override. @public */
export async function renderAuthPage<Name extends AuthViewName>(
  // oxlint-disable-next-line typescript/no-explicit-any -- bindings and params are irrelevant to the medium decision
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
    title: AUTH_PAGE_TITLES[options.name],
    meta: options.meta,
    status: options.status,
    headers: options.headers,
  });
}

/** Renders `content` as a full `noindex`, `no-store` document in the auth mount, or as an htmx fragment. @internal */
export async function renderAuthDocument(
  // oxlint-disable-next-line typescript/no-explicit-any -- bindings and params are irrelevant to the medium decision
  c: RequestContext<any, any>,
  content: JSXNode,
  page: {
    readonly page: string;
    readonly title: string;
    readonly meta?: Partial<PageMeta> | undefined;
    readonly status?: number | undefined;
    readonly headers?: Record<string, string> | undefined;
  },
): Promise<Response> {
  const status = page.status ?? 200;
  const headers = withNoStore(page.headers);

  if (isPartial(c)) {
    return createFragmentResponse(await renderToString(content), status, headers);
  }

  // Every auth page is `noindex`: a sign-in, an account page and an admin page each say who a
  // deployment's users are, and none of them is a page a search result should land on.
  const own: PageMeta = { title: page.title, robots: "noindex" };
  const slot = { mount: "auth", page: page.page, meta: page.meta === undefined ? own : mergeMeta(own, page.meta) };
  return renderShell(c, content, slot, { status, headers });
}
