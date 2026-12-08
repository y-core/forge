/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { ok } from "../../../result/result";
import { normalizeEmail } from "../../stores/email";
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from "../../stores/rows";
import type { AuthStoreResult } from "../../types";
import { authCsrfHeader, authNow, authServices } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import { notFound, unavailable } from "../../web/resolve";
import type { AuthClient, AuthClientGrant } from "../types";
import { AuthIssuerMembersView, AuthIssuerUserGrantsView } from "./grant-views";
import { admittedAdmin, AUTH_ISSUER_PAGE_SIZE, nextCursorOf, readCursor, readIssuerSubmission, routeId, withAdmittedClient } from "./request";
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

// `listByUser` answers at most `DEFAULT_PAGE_LIMIT` grants, so a full answer may have stopped short: each app it did not reach is looked up.
async function findGrantsFor(
  stores: AuthIssuerAdminStores,
  userId: string,
  clients: readonly AuthClient[],
): Promise<readonly (AuthClientGrant | null)[] | null> {
  const listed = await stores.grants.listByUser(userId);
  if (!listed.ok) return null;
  const held = new Map(listed.data.map((grant) => [grant.clientId, grant]));
  if (listed.data.length < DEFAULT_PAGE_LIMIT) return clients.map((client) => held.get(client.id) ?? null);
  const found = await Promise.all(
    clients.map(async (client) => {
      const listedGrant = held.get(client.id);
      return listedGrant === undefined ? stores.grants.find({ userId, clientId: client.id }) : ok(listedGrant);
    }),
  );
  return found.every((outcome) => outcome.ok) ? found.map((outcome) => (outcome.ok ? outcome.data : null)) : null;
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

  function withUser(handle: (c: AppContext<Bindings>, user: { readonly id: string; readonly email: string }) => Promise<Response>): RequestHandler {
    return async (context) => {
      const c = getAppContext<Bindings>(context);
      const admin = await admittedAdmin(c, options);
      if (admin instanceof Response) return admin;
      const found = await (await authServices(c, options.auth)).admin.view(routeId(c));
      if (!found.ok) return unavailable();
      return found.data === null ? notFound() : handle(c, { id: found.data.id, email: found.data.email });
    };
  }

  async function renderMembers(c: AppContext<Bindings>, client: AuthClient, state: MembersPageState = {}): Promise<Response> {
    const after = readCursor(c);
    if (after === null) return createAuthRedirect(c, routes.clients.members.href({ id: client.id }), 302);
    const page = after === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after };
    const listed = await (await options.stores(c)).grants.listByClient(client.id, page);
    if (!listed.ok) return unavailable();
    const services = await authServices(c, options.auth);
    const viewed = await Promise.all(listed.data.map((grant) => services.admin.view(grant.userId)));
    const members: AuthIssuerMember[] = [];
    for (const [index, grant] of listed.data.entries()) {
      const user = viewed[index];
      if (user === undefined || !user.ok) return unavailable();
      members.push({ grant, email: user.data?.email ?? null });
    }
    const view = (
      <AuthIssuerMembersView
        client={client}
        members={members}
        nextCursor={nextCursorOf(listed.data.map((grant) => grant.userId))}
        email={state.email ?? ""}
        grantRole={state.role ?? DEFAULT_ROLE}
        fieldError={state.fieldError ?? null}
        csrfToken={await issueCsrfToken(c, routes.clients.addMember.href({ id: client.id }))}
        {...authCsrfHeader(c)}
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
    const grants = await findGrantsFor(stores, user.id, clients.data);
    if (grants === null) return unavailable();
    const rows = clients.data.map((client, index) => ({ client, grant: grants[index] ?? null }));
    const view = (
      <AuthIssuerUserGrantsView
        user={user}
        rows={rows}
        error={refusal?.error ?? null}
        putToken={await issueCsrfToken(c, routes.grants.put.href({ id: user.id }))}
        revokeToken={await issueCsrfToken(c, routes.grants.revoke.href({ id: user.id }))}
        {...authCsrfHeader(c)}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, { page: "issuerUserGrants", title: "Access", status: refusal?.status });
  }

  return {
    members: withAdmittedClient(options, (c, client) => renderMembers(c, client)),

    addMember: withAdmittedClient(options, async (c, client) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerMemberSchema());
      if (!parsed.ok) {
        const { values, fieldError, status } = parsed.error;
        return renderMembers(c, client, { email: values.email, role: values.role, fieldError, status });
      }
      const { email, role } = parsed.data;
      const found = await (await authServices(c, options.auth)).users.findByEmailKey(normalizeEmail(email));
      if (!found.ok) return unavailable();
      if (found.data === null) return renderMembers(c, client, { email, role, fieldError: { field: "email", message: NO_ACCOUNT }, status: 404 });
      const put = await (await options.stores(c)).grants.put({ userId: found.data.id, clientId: client.id }, role, authNow(options.auth));
      return put.ok ? createAuthRedirect(c, routes.clients.members.href({ id: client.id })) : unavailable();
    }),

    show: withUser((c, user) => renderGrants(c, user)),

    put: withUser(async (c, user) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerGrantSchema());
      if (!parsed.ok) return renderGrants(c, user, { error: parsed.error.fieldError.message, status: parsed.error.status });
      const stores = await options.stores(c);
      const client = await stores.clients.findById(parsed.data.client_id);
      if (!client.ok) return unavailable();
      if (client.data === null) return renderGrants(c, user, { error: NO_CLIENT, status: 404 });
      const put = await stores.grants.put({ userId: user.id, clientId: client.data.id }, parsed.data.role, authNow(options.auth));
      return put.ok ? createAuthRedirect(c, routes.grants.show.href({ id: user.id })) : unavailable();
    }),

    revoke: withUser(async (c, user) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerRevokeSchema());
      if (!parsed.ok) return renderGrants(c, user, { error: parsed.error.fieldError.message, status: parsed.error.status });
      const revoked = await (await options.stores(c)).grants.revoke({ userId: user.id, clientId: parsed.data.client_id });
      if (!revoked.ok) return unavailable();
      return revoked.data
        ? createAuthRedirect(c, routes.grants.show.href({ id: user.id }))
        : renderGrants(c, user, { error: NO_GRANT, status: 404 });
    }),
  };
}
