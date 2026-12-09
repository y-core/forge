/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { isClientSlug } from "../../clients/registration";
import { generateClientSecret, hashClientSecret } from "../../clients/secret";
import type { AuthStoreResult } from "../../types";
import { authCsrfHeader, authNow, notFound, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthDocument } from "../../web/render";
import type { AuthClient } from "../types";
import { AuthIssuerClientNewView, AuthIssuerClientSecretView, AuthIssuerClientsView, AuthIssuerClientView } from "./client-views";
import { resolveAdmittedAdmin, AUTH_ISSUER_PAGE_SIZE, deriveNextCursor, readIssuerSubmission, withAdmittedClient } from "./request";
import { AUTH_ISSUER_FORM_REFUSAL, createAuthIssuerClientSchema, createAuthIssuerStatusSchema, createAuthIssuerUrisSchema } from "./schemas";
import type { AuthIssuerAdminOptions, AuthIssuerAdminRoutes, AuthIssuerClientFields, AuthIssuerFieldError } from "./types";

const SLUG_TAKEN = "Another app already uses this slug. Choose another.";

const BLANK_CLIENT: AuthIssuerClientFields = { name: "", slug: "", redirectUris: "", postLogoutUris: "" };

function typedFields(values: Readonly<Record<string, string>>): AuthIssuerClientFields {
  return {
    name: values.name ?? "",
    slug: values.slug ?? "",
    redirectUris: values.redirect_uris ?? "",
    postLogoutUris: values.post_logout_uris ?? "",
  };
}

function listedUris(client: AuthClient): Pick<AuthIssuerClientFields, "redirectUris" | "postLogoutUris"> {
  return { redirectUris: client.redirectUris.join("\n"), postLogoutUris: client.postLogoutUris.join("\n") };
}

interface ClientPageState {
  readonly uris?: Pick<AuthIssuerClientFields, "redirectUris" | "postLogoutUris"> | undefined;
  readonly fieldError?: AuthIssuerFieldError | undefined;
  readonly status?: number | undefined;
}

/** The handlers behind the app pages: the listing, registration, one app's page and the writes it offers. @internal */
export function createAuthIssuerClientActions<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  routes: AuthIssuerAdminRoutes,
): Readonly<Record<Exclude<keyof AuthIssuerAdminRoutes["clients"], "members" | "addMember">, RequestHandler>> {
  const { icon } = options.auth;

  async function renderNew(c: AppContext<Bindings>, values: AuthIssuerClientFields, fieldError: AuthIssuerFieldError | null, status = 200) {
    const csrfToken = await issueCsrfToken(c, routes.clients.create.href());
    const view = (
      <AuthIssuerClientNewView values={values} fieldError={fieldError} csrfToken={csrfToken} {...authCsrfHeader(c)} routes={routes} icon={icon} />
    );
    return renderAuthDocument(c, view, { page: "issuerClientNew", title: "Register an app", status });
  }

  async function renderClient(c: AppContext<Bindings>, client: AuthClient, state: ClientPageState = {}) {
    const id = client.id;
    const tokens = {
      uris: await issueCsrfToken(c, routes.clients.uris.href({ id })),
      rotate: await issueCsrfToken(c, routes.clients.rotate.href({ id })),
      retire: await issueCsrfToken(c, routes.clients.retire.href({ id })),
      status: await issueCsrfToken(c, routes.clients.status.href({ id })),
    };
    const view = (
      <AuthIssuerClientView
        client={client}
        uris={state.uris ?? listedUris(client)}
        fieldError={state.fieldError ?? null}
        tokens={tokens}
        {...authCsrfHeader(c)}
        routes={routes}
        icon={icon}
      />
    );
    return renderAuthDocument(c, view, { page: "issuerClient", title: client.name, status: state.status });
  }

  function renderSecret(c: AppContext<Bindings>, client: AuthClient, secret: string, rotated: boolean) {
    const view = <AuthIssuerClientSecretView client={client} secret={secret} rotated={rotated} routes={routes} icon={icon} />;
    return renderAuthDocument(c, view, { page: "issuerClientSecret", title: "Client secret" });
  }

  function withClient(handle: (c: AppContext<Bindings>, client: AuthClient, at: number) => Promise<Response>): RequestHandler {
    return withAdmittedClient(options, (c, client) => handle(c, client, authNow(options.auth)));
  }

  function admitted(handle: (c: AppContext<Bindings>) => Promise<Response>): RequestHandler {
    return async (context) => {
      const c = getAppContext<Bindings>(context);
      const admin = await resolveAdmittedAdmin(c, options);
      return admin instanceof Response ? admin : handle(c);
    };
  }

  function afterWrite(c: AppContext<Bindings>, client: AuthClient, written: AuthStoreResult<boolean>): Response {
    if (!written.ok) return unavailable();
    return written.data ? createAuthRedirect(c, routes.clients.show.href({ id: client.id })) : notFound();
  }

  return {
    list: admitted(async (c) => {
      const after = c.url.searchParams.get("after") ?? undefined;
      if (after !== undefined && !isClientSlug(after)) return createAuthRedirect(c, routes.clients.list.href(), 302);
      const listed = await (
        await options.stores(c)
      ).clients.list(after === undefined ? { limit: AUTH_ISSUER_PAGE_SIZE } : { limit: AUTH_ISSUER_PAGE_SIZE, after });
      if (!listed.ok) return unavailable();
      const nextCursor = deriveNextCursor(listed.data.map((client) => client.slug));
      const view = <AuthIssuerClientsView clients={listed.data} nextCursor={nextCursor} routes={routes} icon={icon} />;
      return renderAuthDocument(c, view, { page: "issuerClients", title: "Apps" });
    }),

    new: admitted((c) => renderNew(c, BLANK_CLIENT, null)),

    create: admitted(async (c) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerClientSchema());
      if (!parsed.ok) return renderNew(c, typedFields(parsed.error.values), parsed.error.fieldError, parsed.error.status);
      const { name, slug, redirect_uris: redirectUris, post_logout_uris: postLogoutUris } = parsed.data;
      const { clients } = await options.stores(c);
      const slugTaken = () => {
        const typed = { name, slug, redirectUris: redirectUris.join("\n"), postLogoutUris: postLogoutUris.join("\n") };
        return renderNew(c, typed, { field: "slug", message: SLUG_TAKEN }, 409);
      };
      const taken = await clients.findBySlug(slug);
      if (!taken.ok) return unavailable();
      if (taken.data !== null) return slugTaken();
      const secret = generateClientSecret();
      const created = await clients.create(
        { name, slug, redirectUris, postLogoutUris, secretHash: await hashClientSecret(secret) },
        authNow(options.auth),
      );
      if (created.ok) return renderSecret(c, created.data, secret, false);
      return created.error.code === "conflict" ? slugTaken() : unavailable();
    }),

    show: withClient((c, client) => renderClient(c, client)),

    uris: withClient(async (c, client, at) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerUrisSchema());
      if (!parsed.ok) {
        const { redirectUris, postLogoutUris } = typedFields(parsed.error.values);
        return renderClient(c, client, {
          uris: { redirectUris, postLogoutUris },
          fieldError: parsed.error.fieldError,
          status: parsed.error.status,
        });
      }
      const uris = { redirectUris: parsed.data.redirect_uris, postLogoutUris: parsed.data.post_logout_uris };
      return afterWrite(c, client, await (await options.stores(c)).clients.setUris(client.id, uris, at));
    }),

    rotate: withClient(async (c, client, at) => {
      const secret = generateClientSecret();
      const rotated = await (await options.stores(c)).clients.rotateSecret(client.id, await hashClientSecret(secret), at);
      if (!rotated.ok) return unavailable();
      if (rotated.data === "previous-secret-live") return renderClient(c, client, { status: 409 });
      return rotated.data === "changed" ? renderSecret(c, client, secret, true) : notFound();
    }),

    retire: withClient(async (c, client, at) => afterWrite(c, client, await (await options.stores(c)).clients.retirePreviousSecret(client.id, at))),

    status: withClient(async (c, client, at) => {
      const parsed = await readIssuerSubmission(c, createAuthIssuerStatusSchema());
      if (!parsed.ok) return new Response(AUTH_ISSUER_FORM_REFUSAL, { status: parsed.error.status });
      const disabled = parsed.data.status === "disabled";
      return afterWrite(c, client, await (await options.stores(c)).clients.setDisabled(client.id, disabled, at));
    }),
  };
}
