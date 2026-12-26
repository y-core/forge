/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { Navbar } from "../../../ui/chrome/navbar";
import type { NavSectionItem } from "../../../ui/chrome/types";
import { AUTH_NAV_ACCOUNT_SLOT, AUTH_NAV_SIGNOUT_SLOT, renderAuthNav } from "../../web/nav";
import type { AuthConsoleOptions, AuthConsoleSection } from "../../web/types";
import { buildAuthInvitationRemoval } from "../stores/invitations";
import type { AuthIssuerConsoleOptions } from "./types";

const SECTION_LABEL: Readonly<Record<AuthConsoleSection, string>> = {
  overview: "Overview",
  users: "Users",
  apps: "Apps",
  sessions: "Sessions",
  activity: "Activity",
};

const SECTIONS: readonly AuthConsoleSection[] = ["overview", "users", "apps", "sessions", "activity"];

/** The `AuthWebOptions.console` drawing every admin page but the first claim under one navigation bar, with each account's apps read from the issuer's tables. @public */
export function createAuthIssuerConsole<Bindings>(options: AuthIssuerConsoleOptions<Bindings>): AuthConsoleOptions<Bindings> {
  const { routes, paths, icon } = options;
  const hrefs: Readonly<Record<AuthConsoleSection, string>> = {
    overview: routes.overview.href(),
    users: paths.admin.users.list(),
    apps: routes.clients.list.href(),
    sessions: routes.sessions.href(),
    activity: routes.activity.href(),
  };
  const resolveNav = renderAuthNav({ signoutPath: paths.auth.signout(), accountHref: paths.account.home() });
  return {
    homePath: routes.overview.href(),
    accessPath: (userId) => routes.grants.show.href({ id: userId }),
    listAccess: async (c, userIds) => (await options.store(c)).listAccess(userIds),
    listSessionApps: async (c, sessionIds) => (await options.store(c)).listSessionApps(sessionIds),
    alongsideRemoval: buildAuthInvitationRemoval,
    frame: async (c, section, content) => {
      const { activeFilters, slots } = await resolveNav(c);
      const links: NavSectionItem[] = SECTIONS.map((key) => ({ label: SECTION_LABEL[key], href: hrefs[key], current: key === section }));
      return (
        <div class='min-h-dvh bg-background'>
          <Navbar
            aria-label='Administration'
            config={{ sections: [{ items: links }, { items: [{ slot: AUTH_NAV_ACCOUNT_SLOT }, { slot: AUTH_NAV_SIGNOUT_SLOT }] }] }}
            resolveHref={(href) => href}
            activeFilters={activeFilters}
            slots={slots}
            icon={icon}
          />
          <main class='px-4 py-8'>{content}</main>
        </div>
      );
    },
  };
}
