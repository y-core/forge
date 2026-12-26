/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { ok } from "../../../result/result";
import type { AuthSecurityEvent, AuthStoreResult } from "../../types";
import { authConsoleFrame, authCsrfNames, authNow, authServices, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import type { AuthNamedClientEvent, AuthUserDeletion } from "../types";
import { AuthIssuerActivityView, AuthIssuerOverviewView, AuthIssuerSessionsView } from "./fleet-views";
import {
  AUTH_ISSUER_PAGE_SIZE,
  deriveNextCursor,
  listEveryClient,
  readCursor,
  summarizeIssuerClient,
  viewAccountEmails,
  withAdmittedAdmin,
} from "./request";
import type {
  AuthIssuerActivityAccount,
  AuthIssuerActivityEntry,
  AuthIssuerActivityLog,
  AuthIssuerAdminOptions,
  AuthIssuerAdminRoutes,
  AuthIssuerSessionRow,
} from "./types";

const LATEST_SIZE = 10;

const SEQ_SHAPE = /^[1-9]\d{0,14}$/;

type UnnamedEntry = Omit<AuthIssuerActivityEntry, "account" | "admin"> & { readonly accountId: string | null; readonly adminId: string | null };

function readAccountEvent({ id, at, type, factorKind, userId, adminId }: AuthSecurityEvent): UnnamedEntry {
  return { id, at, action: type, factorKind, app: null, accountId: userId, adminId };
}

function readAppEvent({ id, at, action, clientId, clientName, userId, adminId }: AuthNamedClientEvent): UnnamedEntry {
  return { id, at, action, factorKind: null, app: { id: clientId, name: clientName }, accountId: userId, adminId };
}

function readDeletion({ seq, userId, deletedAt, adminId }: AuthUserDeletion): UnnamedEntry {
  return { id: String(seq), at: deletedAt, action: "account-deleted", factorKind: null, app: null, accountId: userId, adminId };
}

function mapListed<Row>(listed: AuthStoreResult<readonly Row[]>, read: (row: Row) => UnnamedEntry): AuthStoreResult<readonly UnnamedEntry[]> {
  return listed.ok ? ok(listed.data.map(read)) : listed;
}

interface ActivityQuery {
  readonly log: AuthIssuerActivityLog;
  readonly byAdmin: boolean;
  readonly after: string | undefined;
}

function readActivityQuery<Bindings>(c: AppContext<Bindings>): ActivityQuery | null {
  const { searchParams } = c.url;
  const log = searchParams.get("log") ?? "accounts";
  const by = searchParams.get("by");
  if ((log !== "accounts" && log !== "apps" && log !== "deletions") || (by !== null && by !== "admin")) return null;
  const after = log === "deletions" ? searchParams.get("after") : (readCursor(c) ?? null);
  if (after === null && searchParams.has("after")) return null;
  if (log === "deletions" && after !== null && !SEQ_SHAPE.test(after)) return null;
  return { log, byAdmin: by === "admin", after: after ?? undefined };
}

/** The handlers behind the pages that read across every account and app: the overview, the live sessions and the activity log. @internal */
export function createAuthIssuerFleetActions<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  routes: AuthIssuerAdminRoutes,
): Readonly<Record<"overview" | "sessions" | "activity", RequestHandler>> {
  const { icon, auth } = options;
  const { paths } = auth;
  const OverviewView = options.views?.overview ?? AuthIssuerOverviewView;
  const SessionsView = options.views?.sessions ?? AuthIssuerSessionsView;
  const ActivityView = options.views?.activity ?? AuthIssuerActivityView;

  async function nameEntries(c: AppContext<Bindings>, entries: readonly UnnamedEntry[]): Promise<readonly AuthIssuerActivityEntry[] | null> {
    const ids = [...new Set(entries.flatMap((entry) => [entry.accountId, entry.adminId]).filter((id) => id !== null))];
    const emails = await viewAccountEmails(c, options, ids);
    if (emails === null) return null;
    const accountOf = (id: string | null): AuthIssuerActivityAccount | null => (id === null ? null : { id, email: emails.get(id) ?? null });
    return entries.map(({ accountId, adminId, ...entry }) => ({ ...entry, account: accountOf(accountId), admin: accountOf(adminId) }));
  }

  async function listLog(c: AppContext<Bindings>, { log, byAdmin, after }: ActivityQuery): Promise<AuthStoreResult<readonly UnnamedEntry[]>> {
    const page = { limit: AUTH_ISSUER_PAGE_SIZE, byAdmin };
    const events = after === undefined ? page : { ...page, after };
    if (log === "accounts") return mapListed(await (await authServices(c, options.auth)).events.list(events), readAccountEvent);
    const stores = await options.stores(c);
    if (log === "apps") return mapListed(await stores.events.list(events), readAppEvent);
    return mapListed(await stores.tombstones.list(after === undefined ? page : { ...page, after: Number(after) }), readDeletion);
  }

  return {
    overview: withAdmittedAdmin(options, async (c) => {
      const [stores, services] = [await options.stores(c), await authServices(c, options.auth)];
      const page = { limit: LATEST_SIZE, byAdmin: true };
      const [overview, accountEvents, appEvents, deletions] = await Promise.all([
        stores.console.readOverview(authNow(options.auth)),
        services.events.list(page),
        stores.events.list(page),
        stores.tombstones.list(page),
      ]);
      if (!overview.ok || !accountEvents.ok || !appEvents.ok || !deletions.ok) return unavailable();
      const merged = [...accountEvents.data.map(readAccountEvent), ...appEvents.data.map(readAppEvent), ...deletions.data.map(readDeletion)];
      const latest = await nameEntries(c, merged.sort((left, right) => right.at - left.at).slice(0, LATEST_SIZE));
      if (latest === null) return unavailable();
      const view = (
        <OverviewView
          overview={overview.data}
          latest={latest}
          filtersUsers={options.auth.console !== undefined}
          paths={paths.admin}
          routes={routes}
          icon={icon}
        />
      );
      return renderAuthDocument(c, view, { page: "issuerOverview", frame: authConsoleFrame(c, options.auth, "overview"), title: "Overview" });
    }),

    sessions: withAdmittedAdmin(options, async (c, admin) => {
      const after = readCursor(c);
      const stores = await options.stores(c);
      const clients = await listEveryClient(stores);
      if (!clients.ok) return unavailable();
      const wanted = c.url.searchParams.get("app");
      const app = clients.data.find((client) => client.id === wanted);
      if (after === null || (wanted !== null && app === undefined)) return createAuthRedirect(c, routes.sessions.href(), 302);
      const listed = await stores.console.listSessions(authNow(options.auth), {
        limit: AUTH_ISSUER_PAGE_SIZE,
        ...(after === undefined ? {} : { after }),
        ...(app === undefined ? {} : { clientId: app.id }),
      });
      if (!listed.ok) return unavailable();
      const ids = listed.data.map((session) => session.id);
      const names = await stores.console.listSessionApps(ids);
      if (!names.ok) return unavailable();

      const revokes = new Map<string, AuthIssuerSessionRow["revoke"]>([[admin.userId, null]]);
      for (const { userId } of listed.data) {
        if (revokes.has(userId)) continue;
        const path = paths.admin.users.revokeSession({ id: userId });
        revokes.set(userId, { path, csrfToken: await issueCsrfToken(c, path) });
      }
      const rows = listed.data.map((session) => ({ session, apps: names.data.get(session.id) ?? [], revoke: revokes.get(session.userId) ?? null }));
      const view = (
        <SessionsView
          rows={rows}
          apps={clients.data.map(summarizeIssuerClient)}
          app={app === undefined ? null : summarizeIssuerClient(app)}
          nextCursor={deriveNextCursor(ids)}
          ownSessionsPath={paths.account.sessions()}
          {...authCsrfNames(c)}
          paths={paths.admin}
          routes={routes}
          icon={icon}
        />
      );
      return renderAuthDocument(c, view, { page: "issuerSessions", frame: authConsoleFrame(c, options.auth, "sessions"), title: "Sessions" });
    }),

    activity: withAdmittedAdmin(options, async (c) => {
      const query = readActivityQuery(c);
      if (query === null) return createAuthRedirect(c, routes.activity.href(), 302);
      const listed = await listLog(c, query);
      if (!listed.ok) return unavailable();
      const entries = await nameEntries(c, listed.data);
      if (entries === null) return unavailable();
      const view = (
        <ActivityView
          log={query.log}
          byAdmin={query.byAdmin}
          entries={entries}
          nextCursor={deriveNextCursor(entries.map((entry) => entry.id))}
          paths={paths.admin}
          routes={routes}
          icon={icon}
        />
      );
      return renderAuthDocument(c, view, { page: "issuerActivity", frame: authConsoleFrame(c, options.auth, "activity"), title: "Activity" });
    }),
  };
}
