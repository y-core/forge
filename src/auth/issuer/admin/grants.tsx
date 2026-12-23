/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { ok } from "../../../result/result";
import { normalizeEmail } from "../../stores/email";
import { MAX_PAGE_LIMIT } from "../../stores/rows";
import type { AuthStoreResult } from "../../types";
import { authCsrfNames, authServices, notFound, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import type { AuthIdentity } from "../../web/types";
import type { AuthClient, AuthClientGrant } from "../types";
import { AuthIssuerMembersView, AuthIssuerUserGrantsView } from "./grant-views";
import {
  resolveAdmittedAdmin,
  AUTH_ISSUER_PAGE_SIZE,
  deriveNextCursor,
  readCursor,
  readIssuerSubmission,
  readRouteId,
  refusedIssuerWrite,
  stampOf,
  summarizeIssuerClient,
  viewAccountEmails,
  withAdmittedClient,
} from "./request";
import { createAuthIssuerGrantSchema, createAuthIssuerMemberSchema, createAuthIssuerRevokeSchema } from "./schemas";
import type { AuthIssuerAdminOptions, AuthIssuerAdminRoutes, AuthIssuerAdminStores, AuthIssuerFieldError, AuthIssuerMember } from "./types";

const NO_ACCOUNT = "No account uses that address. The person signs up first, then you grant access.";

const NO_CLIENT = "That app no longer exists, so nothing was changed.";

const NO_GRANT = "That account held no access to that app, so nothing was changed.";

const DEFAULT_ROLE = "member";

async function listEveryClient(stores: AuthIssuerAdminStores): Promise<AuthStoreResult<readonly AuthClient[]>> {
  const every: AuthClient[] = [];
  for (;;) {
    const after = every.at(-1)?.slug;
    const listed = await stores.clients.list(after === undefined ? { limit: MAX_PAGE_LIMIT } : { limit: MAX_PAGE_LIMIT, after });
    if (!listed.ok) return listed;
    every.push(...listed.data);
    if (listed.data.length < MAX_PAGE_LIMIT) return ok(every);
  }
}

async function listEveryGrant(stores: AuthIssuerAdminStores, userId: string): Promise<AuthStoreResult<readonly AuthClientGrant[]>> {
  const every: AuthClientGrant[] = [];
  for (;;) {
    const after = every.at(-1)?.clientId;
    const listed = await stores.grants.listByUser(userId, after === undefined ? { limit: MAX_PAGE_LIMIT } : { limit: MAX_PAGE_LIMIT, after });
    if (!listed.ok) return listed;
    every.push(...listed.data);
    if (listed.data.length < MAX_PAGE_LIMIT) return ok(every);
  }
}

interface MembersPageState {
  readonly email?: string | undefined;
  readonly role?: string | undefined;
  readonly fieldError?: AuthIssuerFieldError | undefined;
  readonly status?: number | undefined;
}

/** The handlers behind one app's member listing, its grant-by-address form, and one account's access page with its two writes. @internal */
export function createAuthIssuerGrantActions<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  routes: AuthIssuerAdminRoutes,
): {
  readonly members: RequestHandler;
  readonly addMember: RequestHandler;
  readonly show: RequestHandler;
  readonly put: RequestHandler;
  readonly revoke: RequestHandler;
} {
  const { icon } = options.auth;
  const MembersView = options.views?.members ?? AuthIssuerMembersView;
  const UserGrantsView = options.views?.userGrants ?? AuthIssuerUserGrantsView;

  function withUser(
    handle: (c: AppContext<Bindings>, user: { readonly id: string; readonly email: string }, admin: AuthIdentity) => Promise<Response>,
  ): RequestHandler {
    return async (context) => {
      const c = getAppContext<Bindings>(context);
      const admin = await resolveAdmittedAdmin(c, options);
      if (admin instanceof Response) return admin;
      const found = await (await authServices(c, options.auth)).admin.view(readRouteId(c));
      if (!found.ok) return unavailable();
      return found.data === null ? notFound() : handle(c, { id: found.data.id, email: found.data.email }, admin);
    };
  }

  async function renderMembers(c: AppContext<Bindings>, client: AuthClient, state: MembersPageState = {}): Promise<Response> {
    const after = readCursor(c);
    if (after === null) return createAuthRedirect(c, routes.clients.members.href({ id: client.id }), 302);
    const page = after === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after };
    const listed = await (await options.stores(c)).grants.listByClient(client.id, page);
    if (!listed.ok) return unavailable();
    const emails = await viewAccountEmails(
      c,
      options,
      listed.data.map((grant) => grant.userId),
    );
    if (emails === null) return unavailable();
    const members: AuthIssuerMember[] = listed.data.map((grant) => ({ grant, email: emails.get(grant.userId) ?? null }));
    const view = (
      <MembersView
        client={summarizeIssuerClient(client)}
        members={members}
        nextCursor={deriveNextCursor(listed.data.map((grant) => grant.userId))}
        email={state.email ?? ""}
        grantRole={state.role ?? DEFAULT_ROLE}
        fieldError={state.fieldError ?? null}
        csrfToken={await issueCsrfToken(c, routes.clients.addMember.href({ id: client.id }))}
        {...authCsrfNames(c)}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, { page: "issuerMembers", title: `Access to ${client.name}`, status: state.status });
  }

  async function renderGrants(
    c: AppContext<Bindings>,
    user: { readonly id: string; readonly email: string },
    refusal: { readonly error: string; readonly status: number } | null = null,
  ): Promise<Response> {
    const stores = await options.stores(c);
    const clients = await listEveryClient(stores);
    if (!clients.ok) return unavailable();
    const grants = await listEveryGrant(stores, user.id);
    if (!grants.ok) return unavailable();
    const held = new Map(grants.data.map((grant) => [grant.clientId, grant]));
    const rows = clients.data.map((client) => ({ client: summarizeIssuerClient(client), grant: held.get(client.id) ?? null }));
    const view = (
      <UserGrantsView
        user={user}
        rows={rows}
        error={refusal?.error ?? null}
        putToken={await issueCsrfToken(c, routes.grants.put.href({ id: user.id }))}
        revokeToken={await issueCsrfToken(c, routes.grants.revoke.href({ id: user.id }))}
        {...authCsrfNames(c)}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, { page: "issuerUserGrants", title: "Access", status: refusal?.status });
  }

  return {
    members: withAdmittedClient(options, (c, client) => renderMembers(c, client)),

    addMember: withAdmittedClient(options, async (c, client, admin) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerMemberSchema());
      if (!parsed.ok) {
        const { values, fieldError, status } = parsed.error;
        return renderMembers(c, client, { email: values.email, role: values.role, fieldError, status });
      }
      const { email, role } = parsed.data;
      const found = await (await authServices(c, options.auth)).users.findByEmailKey(normalizeEmail(email));
      if (!found.ok) return unavailable();
      if (found.data === null) return renderMembers(c, client, { email, role, fieldError: { field: "email", message: NO_ACCOUNT }, status: 404 });
      const put = await (await options.stores(c)).grants.put({ userId: found.data.id, clientId: client.id }, role, stampOf(options, admin));
      return put.ok ? createAuthRedirect(c, routes.clients.members.href({ id: client.id })) : refusedIssuerWrite(c, put.error);
    }),

    show: withUser((c, user) => renderGrants(c, user)),

    put: withUser(async (c, user, admin) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerGrantSchema());
      if (!parsed.ok) return renderGrants(c, user, { error: parsed.error.fieldError.message, status: parsed.error.status });
      const stores = await options.stores(c);
      const client = await stores.clients.findById(parsed.data.client_id);
      if (!client.ok) return unavailable();
      if (client.data === null) return renderGrants(c, user, { error: NO_CLIENT, status: 404 });
      const put = await stores.grants.put({ userId: user.id, clientId: client.data.id }, parsed.data.role, stampOf(options, admin));
      return put.ok ? createAuthRedirect(c, routes.grants.show.href({ id: user.id })) : refusedIssuerWrite(c, put.error);
    }),

    revoke: withUser(async (c, user, admin) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerRevokeSchema());
      if (!parsed.ok) return renderGrants(c, user, { error: parsed.error.fieldError.message, status: parsed.error.status });
      const revoked = await (await options.stores(c)).grants.revoke({ userId: user.id, clientId: parsed.data.client_id }, stampOf(options, admin));
      if (!revoked.ok) return refusedIssuerWrite(c, revoked.error);
      return revoked.data
        ? createAuthRedirect(c, routes.grants.show.href({ id: user.id }))
        : renderGrants(c, user, { error: NO_GRANT, status: 404 });
    }),
  };
}
