import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { issueCsrfToken } from "../../../form/csrf";
import { addFormActionOrigin } from "../../../security/headers";
import { sessionCtx } from "../../../session/session";
import { matchClientRedirectUri } from "../../clients/redirect";
import { NO_SESSION } from "../../web/identity";
import { authBrandTopBar, authCsrfHeader, authServices, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { renderAuthPage } from "../../web/render";
import { signOutAuthHost } from "../../web/return";
import type { AuthBrand } from "../../web/views/types";
import type { AuthIssuerOptions, AuthIssuerRoutes, AuthIssuerStores, AuthIssuerViews } from "./types";
import { renderAuthIssuerRefused } from "./views";

const CLIENT_PARAM = "client_id";
const POST_LOGOUT_PARAM = "post_logout_redirect_uri";

type SignoutTarget =
  | { readonly to: string | null }
  | { readonly refused: "malformed" | "unknown-client" | "unregistered-post-logout" | "unavailable" };

// warden-allow libs-boundaries-typed-service-input — a query reader at the boundary
function single(params: URLSearchParams, name: string): string | null | undefined {
  const values = params.getAll(name);
  if (values.length > 1) return undefined;
  return values[0] ?? null;
}

// warden-allow libs-boundaries-typed-service-input — the query parser at the boundary
async function readSignoutTarget(params: URLSearchParams, stores: () => Promise<AuthIssuerStores>): Promise<SignoutTarget> {
  const clientId = single(params, CLIENT_PARAM);
  const uri = single(params, POST_LOGOUT_PARAM);
  if (clientId === undefined || uri === undefined) return { refused: "malformed" };
  if (uri === null) return clientId === null ? { to: null } : { refused: "malformed" };
  if (clientId === null) return { refused: "malformed" };

  const found = await (await stores()).clients.findById(clientId);
  if (!found.ok) return { refused: "unavailable" };
  const client = found.data;
  if (client === null || client.disabledAt !== null) return { refused: "unknown-client" };
  return matchClientRedirectUri(uri, client.postLogoutUris).ok ? { to: uri } : { refused: "unregistered-post-logout" };
}

function refusedAnswer(
  c: AppContext<unknown>,
  refused: Extract<SignoutTarget, { refused: unknown }>["refused"],
  views: AuthIssuerViews | undefined,
  brand: AuthBrand | undefined,
): Promise<Response> | Response {
  return refused === "unavailable" ? unavailable() : renderAuthIssuerRefused(c, refused, views, brand);
}

// The page carries the app's query into its form's action, and the token is minted for the path
// alone, since the CSRF policy binds a token to the path and a query on it would refuse every post.
/** The global sign-out's confirm page and its submission, which deletes the parent session — every app's child with it — and lands on an exact registered post-logout URI or the sign-in page. @internal */
export function createIssuerSignoutActions<Bindings>(
  options: AuthIssuerOptions<Bindings>,
  routes: AuthIssuerRoutes,
): { readonly show: RequestHandler; readonly submit: RequestHandler } {
  return {
    show: async (context) => {
      const c = getAppContext<Bindings>(context);
      const target = await readSignoutTarget(c.url.searchParams, async () => options.stores(c));
      if ("refused" in target) return refusedAnswer(c, target.refused, options.views, options.auth.brand);
      if (target.to !== null) addFormActionOrigin(c, new URL(target.to).origin);
      const submitPath = routes.signout.submit.href();
      const props = {
        submitPath: `${submitPath}${c.url.search}`,
        csrfToken: await issueCsrfToken(c, submitPath),
        ...authCsrfHeader(c),
        ...authBrandTopBar(options.auth.brand),
      };
      const { views } = options.auth;
      return renderAuthPage(c, { name: "signoutConfirm", props, ...(views === undefined ? {} : { views }) });
    },

    submit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const target = await readSignoutTarget(c.url.searchParams, async () => options.stores(c));
      if ("refused" in target) return refusedAnswer(c, target.refused, options.views, options.auth.brand);
      const services = await authServices(c, options.auth);
      const cleared = await signOutAuthHost(c as AppContext<unknown>, sessionCtx.get(c, NO_SESSION), services.sessions, options.auth.signOut);
      if (!cleared.ok) return unavailable();
      return createAuthRedirect(c, target.to ?? options.auth.paths.auth.signin());
    },
  };
}
