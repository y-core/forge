/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { isClientSlug } from "../../clients/registration";
import { generateClientSecret, hashClientSecret } from "../../clients/secret";
import type { AuthStoreResult } from "../../types";
import { authConsoleFrame, authCsrfNames, authNow, notFound, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import { isSameClientAccess, isSameClientList } from "../stores/clients";
import type { AuthClient, AuthClientAccess, AuthClientEvent, AuthClientWriteStamp } from "../types";
import { AuthIssuerClientNewView, AuthIssuerClientSecretView, AuthIssuerClientsView, AuthIssuerClientView } from "./client-views";
import {
  AUTH_ISSUER_PAGE_SIZE,
  deriveNextCursor,
  describeUnlistedRole,
  readCursor,
  readIssuerSubmission,
  refusedIssuerWrite,
  stampOf,
  summarizeIssuerClient,
  viewAccountEmails,
  withAdmittedAdmin,
  withAdmittedClient,
} from "./request";
import {
  createAuthIssuerAccessSchema,
  createAuthIssuerClientSchema,
  createAuthIssuerRolesSchema,
  createAuthIssuerStatusSchema,
  createAuthIssuerUrisSchema,
  readAuthIssuerAccess,
} from "./schemas";
import type {
  AuthIssuerAdminOptions,
  AuthIssuerAdminRoutes,
  AuthIssuerClientEditFields,
  AuthIssuerClientFields,
  AuthIssuerClientHistoryEntry,
  AuthIssuerCountedClient,
  AuthIssuerFieldError,
} from "./types";

const SLUG_TAKEN = "Another app already uses this slug. Choose another.";

type TypedAccess = Pick<AuthIssuerClientFields, "accessPolicy" | "defaultRole">;

const BLANK_CLIENT: AuthIssuerClientFields = { name: "", slug: "", redirectUris: "", postLogoutUris: "", accessPolicy: "invite", defaultRole: "" };

function typedFields(values: Readonly<Record<string, string>>): AuthIssuerClientFields {
  return {
    name: values.name ?? "",
    slug: values.slug ?? "",
    redirectUris: values.redirect_uris ?? "",
    postLogoutUris: values.post_logout_uris ?? "",
    accessPolicy: values.access_policy ?? "",
    defaultRole: values.default_role ?? "",
  };
}

function heldAccess(access: AuthClientAccess): TypedAccess {
  return { accessPolicy: access.policy, defaultRole: access.policy === "open" ? access.defaultRole : "" };
}

function listedUris(client: AuthClient): AuthIssuerClientEditFields {
  return { redirectUris: client.redirectUris.join("\n"), postLogoutUris: client.postLogoutUris.join("\n") };
}

interface ClientPageState {
  readonly values?: AuthIssuerClientEditFields | undefined;
  readonly access?: TypedAccess | undefined;
  readonly roles?: string | undefined;
  readonly fieldError?: AuthIssuerFieldError | undefined;
  readonly status?: number | undefined;
}

/** The handlers behind the app pages: the listing, registration, one app's page and the writes it offers. @internal */
export function createAuthIssuerClientActions<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  routes: AuthIssuerAdminRoutes,
): Readonly<Record<Exclude<keyof AuthIssuerAdminRoutes["clients"], "members" | "addMember" | "cancelInvitation">, RequestHandler>> {
  const { icon } = options;
  const ClientsView = options.views?.clients ?? AuthIssuerClientsView;
  const ClientNewView = options.views?.clientNew ?? AuthIssuerClientNewView;
  const ClientSecretView = options.views?.clientSecret ?? AuthIssuerClientSecretView;
  const ClientView = options.views?.client ?? AuthIssuerClientView;

  async function renderNew(c: AppContext<Bindings>, values: AuthIssuerClientFields, fieldError: AuthIssuerFieldError | null, status = 200) {
    const csrfToken = await issueCsrfToken(c, routes.clients.create.href());
    const view = <ClientNewView values={values} fieldError={fieldError} csrfToken={csrfToken} {...authCsrfNames(c)} routes={routes} icon={icon} />;
    return renderAuthDocument(c, view, {
      page: "issuerClientNew",
      frame: authConsoleFrame(c, options.auth, "apps"),
      title: "Register an app",
      status,
    });
  }

  async function listHistory(c: AppContext<Bindings>, events: readonly AuthClientEvent[]): Promise<readonly AuthIssuerClientHistoryEntry[] | null> {
    const ids = [...new Set(events.flatMap((event) => [event.adminId, event.userId]).filter((id) => id !== null))];
    const emails = await viewAccountEmails(c, options, ids);
    if (emails === null) return null;
    const emailOf = (id: string | null) => (id === null ? null : (emails.get(id) ?? null));
    return events.map((event) => ({ event, adminEmail: emailOf(event.adminId), userEmail: emailOf(event.userId) }));
  }

  async function countClients(c: AppContext<Bindings>, clients: readonly AuthClient[]): Promise<readonly AuthIssuerCountedClient[] | null> {
    const counted = await (
      await options.stores(c)
    ).console.countClients(
      authNow(options.auth),
      clients.map((client) => client.id),
    );
    if (!counted.ok) return null;
    return clients.map((client) => ({ ...summarizeIssuerClient(client), ...(counted.data.get(client.id) ?? { members: 0, liveSessions: 0 }) }));
  }

  async function renderClient(c: AppContext<Bindings>, client: AuthClient, state: ClientPageState = {}, after?: string) {
    const id = client.id;
    const page = after === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after };
    const listed = await (await options.stores(c)).events.listByClient(id, page);
    if (!listed.ok) return unavailable();
    const history = await listHistory(c, listed.data);
    if (history === null) return unavailable();
    const counted = (await countClients(c, [client]))?.[0];
    if (counted === undefined) return unavailable();
    const tokens = {
      uris: await issueCsrfToken(c, routes.clients.uris.href({ id })),
      rotate: await issueCsrfToken(c, routes.clients.rotate.href({ id })),
      retire: await issueCsrfToken(c, routes.clients.retire.href({ id })),
      status: await issueCsrfToken(c, routes.clients.status.href({ id })),
      access: await issueCsrfToken(c, routes.clients.access.href({ id })),
      roles: await issueCsrfToken(c, routes.clients.roles.href({ id })),
    };
    const view = (
      <ClientView
        client={counted}
        values={state.values ?? listedUris(client)}
        access={state.access ?? heldAccess(client.access)}
        roles={state.roles ?? client.roles.join("\n")}
        previousSecretLive={client.previousSecretHash !== null}
        fieldError={state.fieldError ?? null}
        tokens={tokens}
        {...authCsrfNames(c)}
        history={history}
        historyCursor={deriveNextCursor(listed.data.map((event) => event.id))}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, {
      page: "issuerClient",
      frame: authConsoleFrame(c, options.auth, "apps"),
      title: client.name,
      status: state.status,
    });
  }

  function renderSecret(c: AppContext<Bindings>, client: AuthClient, secret: string, rotated: boolean) {
    const view = <ClientSecretView client={summarizeIssuerClient(client)} secret={secret} rotated={rotated} routes={routes} icon={icon} />;
    return renderAuthDocument(c, view, { page: "issuerClientSecret", frame: authConsoleFrame(c, options.auth, "apps"), title: "Client secret" });
  }

  function withClient(handle: (c: AppContext<Bindings>, client: AuthClient, stamp: AuthClientWriteStamp) => Promise<Response>): RequestHandler {
    return withAdmittedClient(options, (c, client, admin) => handle(c, client, stampOf(options, admin)));
  }

  function redirectToClient(c: AppContext<Bindings>, client: AuthClient): Response {
    return createAuthRedirect(c, routes.clients.show.href({ id: client.id }));
  }

  function afterWrite(c: AppContext<Bindings>, client: AuthClient, written: AuthStoreResult<boolean>): Response | Promise<Response> {
    if (!written.ok) return refusedIssuerWrite(c, written.error);
    return written.data ? redirectToClient(c, client) : notFound();
  }

  return {
    list: withAdmittedAdmin(options, async (c) => {
      const after = c.url.searchParams.get("after") ?? undefined;
      if (after !== undefined && !isClientSlug(after)) return createAuthRedirect(c, routes.clients.list.href(), 302);
      const listed = await (
        await options.stores(c)
      ).clients.list(after === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after });
      if (!listed.ok) return unavailable();
      const counted = await countClients(c, listed.data);
      if (counted === null) return unavailable();
      const nextCursor = deriveNextCursor(listed.data.map((client) => client.slug));
      const view = <ClientsView clients={counted} nextCursor={nextCursor} routes={routes} icon={icon} />;
      return renderAuthDocument(c, view, { page: "issuerClients", frame: authConsoleFrame(c, options.auth, "apps"), title: "Apps" });
    }),

    new: withAdmittedAdmin(options, (c) => renderNew(c, BLANK_CLIENT, null)),

    create: withAdmittedAdmin(options, async (c, admin) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerClientSchema());
      if (!parsed.ok) return renderNew(c, typedFields(parsed.error.values), parsed.error.fieldError, parsed.error.status);
      const { name, slug, redirect_uris: redirectUris, post_logout_uris: postLogoutUris } = parsed.data;
      const access = readAuthIssuerAccess(parsed.data);
      const { clients } = await options.stores(c);
      const slugTaken = () => {
        const typed = { name, slug, redirectUris: redirectUris.join("\n"), postLogoutUris: postLogoutUris.join("\n"), ...heldAccess(access) };
        return renderNew(c, typed, { field: "slug", message: SLUG_TAKEN }, 409);
      };
      const taken = await clients.findBySlug(slug);
      if (!taken.ok) return unavailable();
      if (taken.data !== null) return slugTaken();
      const secret = generateClientSecret();
      const created = await clients.create(
        { name, slug, redirectUris, postLogoutUris, secretHash: await hashClientSecret(secret), access },
        stampOf(options, admin),
      );
      if (created.ok) return renderSecret(c, created.data, secret, false);
      return created.error.code === "conflict" ? slugTaken() : refusedIssuerWrite(c, created.error);
    }),

    show: withClient(async (c, client) => {
      const after = readCursor(c);
      if (after === null) return createAuthRedirect(c, routes.clients.show.href({ id: client.id }), 302);
      return renderClient(c, client, {}, after);
    }),

    uris: withClient(async (c, client, stamp) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerUrisSchema());
      if (!parsed.ok) {
        const { redirectUris, postLogoutUris } = typedFields(parsed.error.values);
        return renderClient(c, client, {
          values: { redirectUris, postLogoutUris },
          fieldError: parsed.error.fieldError,
          status: parsed.error.status,
        });
      }
      const uris = { redirectUris: parsed.data.redirect_uris, postLogoutUris: parsed.data.post_logout_uris };
      if (isSameClientList(client.redirectUris, uris.redirectUris) && isSameClientList(client.postLogoutUris, uris.postLogoutUris)) {
        return redirectToClient(c, client);
      }
      return afterWrite(c, client, await (await options.stores(c)).clients.setUris(client.id, uris, stamp));
    }),

    rotate: withClient(async (c, client, stamp) => {
      const secret = generateClientSecret();
      const rotated = await (await options.stores(c)).clients.rotateSecret(client.id, await hashClientSecret(secret), stamp);
      if (!rotated.ok) return refusedIssuerWrite(c, rotated.error);
      if (rotated.data === "previous-secret-live") return renderClient(c, client, { status: 409 });
      return rotated.data === "changed" ? renderSecret(c, client, secret, true) : notFound();
    }),

    retire: withClient(async (c, client, stamp) => {
      if (client.previousSecretHash === null) return redirectToClient(c, client);
      return afterWrite(c, client, await (await options.stores(c)).clients.retirePreviousSecret(client.id, stamp));
    }),

    status: withClient(async (c, client, stamp) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerStatusSchema());
      if (!parsed.ok) return new Response(parsed.error.fieldError.message, { status: parsed.error.status });
      const disabled = parsed.data.status === "disabled";
      if (disabled === (client.disabledAt !== null)) return redirectToClient(c, client);
      return afterWrite(c, client, await (await options.stores(c)).clients.setDisabled(client.id, disabled, stamp));
    }),

    access: withClient(async (c, client, stamp) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerAccessSchema());
      if (!parsed.ok) {
        const { accessPolicy, defaultRole } = typedFields(parsed.error.values);
        return renderClient(c, client, { access: { accessPolicy, defaultRole }, fieldError: parsed.error.fieldError, status: parsed.error.status });
      }
      const access = readAuthIssuerAccess(parsed.data);
      if (isSameClientAccess(client.access, access)) return redirectToClient(c, client);
      const { clients } = await options.stores(c);
      const set = await clients.setAccess(client.id, access, stamp);
      if (!set.ok) return refusedIssuerWrite(c, set.error);
      if (set.data !== "role-unlisted") return set.data === "written" ? redirectToClient(c, client) : notFound();
      const current = await clients.findById(client.id);
      if (!current.ok) return unavailable();
      if (current.data === null) return notFound();
      const fieldError = { field: "default_role", message: describeUnlistedRole(current.data) };
      return renderClient(c, current.data, { access: heldAccess(access), fieldError, status: 409 });
    }),

    roles: withClient(async (c, client, stamp) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerRolesSchema());
      if (!parsed.ok) {
        return renderClient(c, client, { roles: parsed.error.values.roles, fieldError: parsed.error.fieldError, status: parsed.error.status });
      }
      const { roles } = parsed.data;
      if (isSameClientList(client.roles, roles)) return redirectToClient(c, client);
      const set = await (await options.stores(c)).clients.setRoles(client.id, roles, stamp);
      if (!set.ok) return refusedIssuerWrite(c, set.error);
      if (set.data.status !== "roles-in-use") return set.data.status === "written" ? redirectToClient(c, client) : notFound();
      const message = `Still in use, by someone with access, a pending invitation or the default role: ${set.data.inUse.join(", ")}. Keep each one, or change who holds it first.`;
      return renderClient(c, client, { roles: roles.join("\n"), fieldError: { field: "roles", message }, status: 409 });
    }),
  };
}
