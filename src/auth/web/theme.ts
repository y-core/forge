import { setPendingHeader } from "../../context/pending-headers";
import type { AppContext } from "../../context/types";
import { COOKIE_ATTRIBUTES_DEFAULT, createUnsignedCookie, decodePayload, readWire } from "../../http/cookie";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { DEFAULT_THEME_PREF, isThemePref } from "../../ui/contracts/theme-toggle-contract";
import type { ThemePref } from "../../ui/contracts/types";
import { AUTH_THEME_PARAM } from "../theme-link-contract";
import type { AuthWebOptions } from "./types";

const THEME_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

const DEFAULT_RETURN_PARAM = "next";

// Unsigned: a forged value can only repaint the page it lands on, and `__Host-` keeps a subdomain from planting one.
const themeCookie = createUnsignedCookie("__Host-theme", { ...COOKIE_ATTRIBUTES_DEFAULT, maxAge: THEME_COOKIE_MAX_AGE_SECONDS });

function readThemeCookie(header: string | null): ThemePref | null {
  // Not the cookie's own async `parse`: a shell's `theme` answers synchronously.
  const wire = readWire(header, themeCookie.name);
  const stored = wire === null ? null : decodePayload(wire);
  return isThemePref(stored) ? stored : null;
}

// warden-allow libs-boundaries-typed-service-input — the query parser at the boundary
function readParam(params: URLSearchParams): ThemePref | null {
  const asked = params.get(AUTH_THEME_PARAM);
  return isThemePref(asked) ? asked : null;
}

function readReturnTheme(c: AppContext<unknown>, returnParam: string): ThemePref | null {
  const returnTo = sanitizeRedirectPath(c.url.searchParams.get(returnParam), "");
  return returnTo === "" ? null : readParam(new URL(returnTo, c.url.origin).searchParams);
}

/** The theme this request carries as a hint — its own `theme` parameter, else the one inside the URL its `returnParam` returns to — or null. @internal */
export function readThemeHint(c: AppContext<unknown>, returnParam: string = DEFAULT_RETURN_PARAM): ThemePref | null {
  return readParam(c.url.searchParams) ?? readReturnTheme(c, returnParam);
}

function resolveTheme(c: AppContext<unknown>, returnParam: string): ThemePref {
  return readThemeHint(c, returnParam) ?? readThemeCookie(c.request.headers.get("cookie")) ?? DEFAULT_THEME_PREF;
}

/** This request's theme on the auth host: its hint, else the `__Host-theme` cookie an earlier hint set, else `system`; a `ShellDocument.theme`. @public */
export function resolveThemeHint<Bindings>(c: AppContext<Bindings>): ThemePref {
  return resolveTheme(c as AppContext<unknown>, DEFAULT_RETURN_PARAM);
}

/** `resolveThemeHint` for an auth host whose `AuthWebOptions` name another `returnParam`, read for the return-to's theme. @public */
export function createThemeHintResolver<Bindings>(web: Pick<AuthWebOptions<Bindings>, "returnParam">): (c: AppContext<Bindings>) => ThemePref {
  const returnParam = web.returnParam ?? DEFAULT_RETURN_PARAM;
  return (c) => resolveTheme(c as AppContext<unknown>, returnParam);
}

/** Queues `__Host-theme` holding this request's hint, read under `returnParam`, so every later auth-host page keeps it; a request with no hint queues nothing. @internal */
export async function rememberThemeHint(c: AppContext<unknown>, returnParam: string = DEFAULT_RETURN_PARAM): Promise<void> {
  const hint = readThemeHint(c, returnParam);
  if (hint !== null) setPendingHeader(c, "set-cookie", await themeCookie.serialize(hint), { append: true });
}
