import type { AppContext } from "../../../context/types";
import { createLogger } from "../../../logging/logger";
import type { Logger } from "../../../logging/types";
import { isSerializedHttpsOrigin } from "../../../security/url";
import { matchClientRedirectUri } from "../../clients/redirect";
import type { AuthorizeRequest } from "../../clients/types";
import type { AuthJourneyClient, AuthJourneyOptions } from "../../web/types";
import type { AuthReturnLink } from "../../web/views/types";
import type { AuthClient } from "../types";
import { readAuthorizeQuery } from "./authorize";
import type { AuthIssuerJourneyOptions, AuthIssuerRoutes, AuthIssuerStores } from "./types";

function ownAuthorizeRequest(origin: string, routes: AuthIssuerRoutes, next: string): AuthorizeRequest | null {
  if (!URL.canParse(next, origin)) return null;
  const target = new URL(next, origin);
  if (target.origin !== origin || target.pathname !== routes.authorize.href()) return null;
  return readAuthorizeQuery(target.searchParams);
}

/** The link back to `client`: the origin of its first registered redirect URI, or null when that is not an https origin. @internal */
export function deriveAuthClientReturn(client: AuthClient): AuthReturnLink | null {
  const first = client.redirectUris[0];
  if (first === undefined || !URL.canParse(first)) return null;
  const { origin } = new URL(first);
  return isSerializedHttpsOrigin(origin) ? { name: client.name, href: origin } : null;
}

const fallbackLogger = createLogger("auth/issuer");

async function findJourneyClient<Bindings>(
  c: AppContext<Bindings>,
  log: Logger,
  stores: AuthIssuerStores,
  clientId: string,
): Promise<AuthClient | null> {
  const found = await stores.clients.findById(clientId);
  if (!found.ok) {
    log.error("auth issuer journey client read failed", { code: found.error.code, operation: found.error.operation });
    c.executionCtx.waitUntil(log.flush());
    return null;
  }
  if (found.data === null || found.data.disabledAt !== null) return null;
  return found.data;
}

/** The `AuthWebOptions.journey` that names a registered client when the return-to is this issuer's own `/authorize` with its exact redirect URI. @public */
export function createAuthIssuerJourney<Bindings>(options: AuthIssuerJourneyOptions<Bindings>): AuthJourneyOptions<Bindings> {
  const logger = options.logger ?? (() => fallbackLogger);
  return {
    resolveClient: async (c: AppContext<Bindings>, next: string): Promise<AuthJourneyClient | null> => {
      const request = ownAuthorizeRequest(c.url.origin, options.routes, next);
      if (request === null) return null;
      const client = await findJourneyClient(c, logger(c), await options.stores(c), request.clientId);
      if (client === null || !matchClientRedirectUri(request.redirectUri, client.redirectUris).ok) return null;
      return { name: client.name, origin: new URL(request.redirectUri).origin };
    },
    resolveReturn: async (c: AppContext<Bindings>, clientId: string): Promise<AuthReturnLink | null> => {
      const client = await findJourneyClient(c, logger(c), await options.stores(c), clientId);
      return client === null ? null : deriveAuthClientReturn(client);
    },
  };
}
