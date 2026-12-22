/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { csrfMinterCtx, issueCsrfToken } from "../../form/csrf";
import { csrfFieldCtx } from "../../form/csrf-context";
import type { JSXNode } from "../../render/jsx/types";
import type { NavState } from "../../ui/chrome/types";
import { Button } from "../../ui/core/button";
import { Menu } from "../../ui/core/menu";
import { AUTH_THEME_LINK_SCOPE } from "../theme-link-contract";
import { authCtx } from "./identity";
import type { AuthNavContext, AuthNavOptions } from "./types";
import { AuthSignout } from "./views/signout";

/** The tokens a navbar item lists in `filters` to say who it is for. @public */
export const AUTH_NAV_FILTERS = { anonymous: "anonymous", signedIn: "signedIn", admin: "admin" } as const;

/** The key a `NavSlot` names to take the sign-out control. @public */
export const AUTH_NAV_SIGNOUT_SLOT = "signout";

/** The key a `NavSlot` names to take the link to the viewer's account page. @public */
export const AUTH_NAV_ACCOUNT_SLOT = "account";

function navFilters(context: AuthNavContext): string[] {
  const identity = authCtx.getOptional(context);
  if (identity === undefined) return [AUTH_NAV_FILTERS.anonymous];
  return identity.isAdmin ? [AUTH_NAV_FILTERS.signedIn, AUTH_NAV_FILTERS.admin] : [AUTH_NAV_FILTERS.signedIn];
}

function signoutLink(href: string, inMenu: boolean, props: AuthNavOptions["signout"]): JSXNode {
  return (
    <Button
      asChild
      tone={props?.tone ?? "neutral"}
      appearance={props?.appearance ?? "ghost"}
      size={props?.size ?? "sm"}
      class={props?.class ?? "w-full justify-start"}>
      <a href={href} role={(props?.menuitem ?? inMenu) ? "menuitem" : undefined} data-ref='signout'>
        {props?.label ?? "Sign out"}
      </a>
    </Button>
  );
}

function accountLink(href: string, inMenu: boolean, props: AuthNavOptions["account"]): JSXNode {
  const newTab = props?.newTab === true;
  const target = newTab ? "_blank" : undefined;
  const rel = newTab ? "noopener" : undefined;
  if (inMenu) {
    return (
      <Menu.LinkItem href={href} target={target} rel={rel} data-ref='account' data-scope={AUTH_THEME_LINK_SCOPE}>
        Account
      </Menu.LinkItem>
    );
  }
  return (
    <Button asChild tone='neutral' appearance='ghost' size='sm' class='w-full justify-start'>
      <a href={href} target={target} rel={rel} data-ref='account' data-scope={AUTH_THEME_LINK_SCOPE}>
        Account
      </a>
    </Button>
  );
}

// The identity and not the session decides: a session is on every request, so minting off it would
// sign a token on every anonymous page render too.
/** The `activeFilters` and `slots` a `Navbar` needs to show this request's viewer their own destinations. @public */
export function renderAuthNav(options: AuthNavOptions): (context: AuthNavContext) => Promise<NavState> {
  const slotKey = options.slot ?? AUTH_NAV_SIGNOUT_SLOT;
  const { accountHref } = options;
  if (accountHref !== undefined && slotKey === AUTH_NAV_ACCOUNT_SLOT) {
    throw new Error("renderAuthNav: `slot` names the account slot, so the sign-out would replace the account link — name another slot.");
  }
  const account: NavState["slots"] =
    accountHref === undefined
      ? {}
      : { [AUTH_NAV_ACCOUNT_SLOT]: ({ inMenu }: { inMenu: boolean }) => accountLink(accountHref, inMenu, options.account) };

  return async (context: AuthNavContext): Promise<NavState> => {
    const activeFilters = navFilters(context);
    if (authCtx.getOptional(context) === undefined) return { activeFilters, slots: {} };

    if (csrfMinterCtx.getOptional(context) === undefined) {
      return { activeFilters, slots: { ...account, [slotKey]: ({ inMenu }) => signoutLink(options.signoutPath, inMenu, options.signout) } };
    }

    const csrfToken = await issueCsrfToken(context, options.signoutPath);
    const csrfField = csrfFieldCtx.getOptional(context);
    return {
      activeFilters,
      slots: {
        ...account,
        [slotKey]: ({ inMenu }) => (
          <AuthSignout
            action={options.signoutPath}
            appearance='ghost'
            class='w-full justify-start'
            csrfToken={csrfToken}
            csrfField={csrfField}
            menuitem={inMenu}
            size='sm'
            {...options.signout}
          />
        ),
      },
    };
  };
}
