/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { ok } from "../../../result/result";
import { sessionCtx } from "../../../session/session";
import { normalizeEmail } from "../../stores/email";
import { MAX_PAGE_LIMIT } from "../../stores/rows";
import type { AuthStoreResult } from "../../types";
import { authConsoleFrame, authCsrfNames, authNow, authServices, notFound, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import type { AuthIdentity } from "../../web/types";
import type { AuthClient, AuthClientGrant } from "../types";
import { AuthIssuerMembersView, AuthIssuerUserGrantsView } from "./grant-views";
import {
  AUTH_ISSUER_PAGE_SIZE,
  deriveNextCursor,
  describeUnlistedRole,
  listEveryClient,
  readCursor,
  readIssuerSubmission,
  readRouteId,
  refusedIssuerWrite,
  stampOf,
  summarizeIssuerClient,
  viewAccountEmails,
  withAdmittedAdmin,
  withAdmittedClient,
} from "./request";
import { createAuthIssuerCancelSchema, createAuthIssuerGrantSchema, createAuthIssuerMemberSchema, createAuthIssuerRevokeSchema } from "./schemas";
import type { AuthIssuerAdminOptions, AuthIssuerAdminRoutes, AuthIssuerAdminStores, AuthIssuerFieldError, AuthIssuerMember } from "./types";

const NO_INVITATION = "That invitation is no longer pending, so nothing was changed. The person may already have access.";

const NO_CLIENT = "That app no longer exists, so nothing was changed.";

const NO_GRANT = "That account held no access to that app, so nothing was changed.";

const UNLISTED_ROLE = "That app does not list that role, so nothing was changed. Choose one it lists.";

const DEFAULT_ROLE = "member";

const INVITED_SESSION_KEY = "auth:issuer-invited";

function readInvitedTo<Bindings>(c: AppContext<Bindings>): string | null {
  const flashed = sessionCtx.getOptional(c)?.get(INVITED_SESSION_KEY);
  return typeof flashed === "string" ? flashed : null;
}

function redirectInvited<Bindings>(c: AppContext<Bindings>, client: AuthClient, page: string): Response {
  // The access page reads no invitation, so without this an administrator would see the access they gave as none.
  sessionCtx.getOptional(c)?.flash(INVITED_SESSION_KEY, client.name);
  return createAuthRedirect(c, page);
}

const INVITATIONS_CURSOR = "invited";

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

/** The handlers behind one app's member listing, its grant-or-invite form, the canceling of an invitation, and one account's access page with its two writes. @internal */
export function createAuthIssuerGrantActions<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  routes: AuthIssuerAdminRoutes,
): {
  readonly members: RequestHandler;
  readonly addMember: RequestHandler;
  readonly cancelInvitation: RequestHandler;
  readonly show: RequestHandler;
  readonly put: RequestHandler;
  readonly revoke: RequestHandler;
} {
  const { icon } = options;
  const MembersView = options.views?.members ?? AuthIssuerMembersView;
  const UserGrantsView = options.views?.userGrants ?? AuthIssuerUserGrantsView;

  function withUser(
    handle: (c: AppContext<Bindings>, user: { readonly id: string; readonly email: string }, admin: AuthIdentity) => Promise<Response>,
  ): RequestHandler {
    return withAdmittedAdmin(options, async (c, admin) => {
      const found = await (await authServices(c, options.auth)).admin.view(readRouteId(c));
      if (!found.ok) return unavailable();
      return found.data === null ? notFound() : handle(c, { id: found.data.id, email: found.data.email }, admin);
    });
  }

  async function renderMembers(c: AppContext<Bindings>, client: AuthClient, state: MembersPageState = {}): Promise<Response> {
    const after = readCursor(c);
    const invited = readCursor(c, INVITATIONS_CURSOR);
    if (after === null || invited === null) return createAuthRedirect(c, routes.clients.members.href({ id: client.id }), 302);
    const pageFrom = (cursor: string | undefined) =>
      cursor === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after: cursor };
    const stores = await options.stores(c);
    const [listed, pending] = await Promise.all([
      stores.grants.listByClient(client.id, pageFrom(after)),
      stores.invitations.listByClient(client.id, authNow(options.auth), pageFrom(invited)),
    ]);
    if (!listed.ok || !pending.ok) return unavailable();
    const accounts = [...listed.data.map((grant) => grant.userId), ...pending.data.map((invitation) => invitation.adminId)];
    const emails = await viewAccountEmails(c, options, [...new Set(accounts.filter((id) => id !== null))]);
    if (emails === null) return unavailable();
    const members: AuthIssuerMember[] = listed.data.map((grant) => ({ grant, email: emails.get(grant.userId) ?? null }));
    const view = (
      <MembersView
        client={summarizeIssuerClient(client)}
        members={members}
        nextCursor={deriveNextCursor(listed.data.map((grant) => grant.userId))}
        invitations={pending.data.map((invitation) => ({
          invitation,
          adminEmail: invitation.adminId === null ? null : (emails.get(invitation.adminId) ?? null),
        }))}
        invitationsCursor={deriveNextCursor(pending.data.map((invitation) => invitation.id))}
        email={state.email ?? ""}
        grantRole={state.role ?? DEFAULT_ROLE}
        fieldError={state.fieldError ?? null}
        invitedTo={readInvitedTo(c)}
        csrfToken={await issueCsrfToken(c, routes.clients.addMember.href({ id: client.id }))}
        cancelToken={await issueCsrfToken(c, routes.clients.cancelInvitation.href({ id: client.id }))}
        {...authCsrfNames(c)}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, {
      page: "issuerMembers",
      frame: authConsoleFrame(c, options.auth, "apps"),
      title: `Access to ${client.name}`,
      status: state.status,
    });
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
        invitedTo={readInvitedTo(c)}
        putToken={await issueCsrfToken(c, routes.grants.put.href({ id: user.id }))}
        revokeToken={await issueCsrfToken(c, routes.grants.revoke.href({ id: user.id }))}
        {...authCsrfNames(c)}
        paths={options.auth.paths.admin}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, {
      page: "issuerUserGrants",
      frame: authConsoleFrame(c, options.auth, "users"),
      title: "Access",
      status: refusal?.status,
    });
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
      const { clients, grants, invitations } = await options.stores(c);
      const stamp = stampOf(options, admin);
      const put =
        found.data === null
          ? await invitations.invite({ clientId: client.id, email }, role, stamp)
          : await grants.put({ userId: found.data.id, clientId: client.id }, role, stamp);
      if (!put.ok) return refusedIssuerWrite(c, put.error);
      const page = routes.clients.members.href({ id: client.id });
      if (put.data === "invited") return redirectInvited(c, client, page);
      if (put.data === "written") return createAuthRedirect(c, page);
      const current = await clients.findById(client.id);
      if (!current.ok) return unavailable();
      if (current.data === null) return notFound();
      return renderMembers(c, current.data, {
        email,
        role,
        fieldError: { field: "role", message: describeUnlistedRole(current.data) },
        status: 409,
      });
    }),

    cancelInvitation: withAdmittedClient(options, async (c, client, admin) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerCancelSchema());
      if (!parsed.ok) return renderMembers(c, client, { fieldError: parsed.error.fieldError, status: parsed.error.status });
      const id = parsed.data.invitation_id;
      const canceled = await (await options.stores(c)).invitations.cancel({ clientId: client.id, id }, stampOf(options, admin));
      if (!canceled.ok) return refusedIssuerWrite(c, canceled.error);
      return canceled.data
        ? createAuthRedirect(c, routes.clients.members.href({ id: client.id }))
        : renderMembers(c, client, { fieldError: { field: "invitation_id", message: NO_INVITATION }, status: 404 });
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
      if (!put.ok) return refusedIssuerWrite(c, put.error);
      const page = routes.grants.show.href({ id: user.id });
      if (put.data === "invited") return redirectInvited(c, client.data, page);
      if (put.data === "written") return createAuthRedirect(c, page);
      return renderGrants(c, user, { error: UNLISTED_ROLE, status: 409 });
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
