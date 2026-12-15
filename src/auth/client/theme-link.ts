import { readOwnerDocument } from "../../ui/client/dom";
import { isThemePref, THEME_ATTR } from "../../ui/contracts/theme-toggle-contract";
import { AUTH_THEME_PARAM } from "../theme-link-contract";

// Any base resolves a same-origin path; the path comes back without it, and an absolute URL ignores it.
const PATH_BASE = "https://path.invalid";

/** `href` carrying the theme preference `root`'s page holds on `<html>` now, or `href` unchanged when the page holds none it recognizes. @internal */
export function withThemeParam(root: Element, href: string): string {
  const pref = readOwnerDocument(root).documentElement.getAttribute(THEME_ATTR);
  if (!isThemePref(pref) || !URL.canParse(href, PATH_BASE)) return href;
  const url = new URL(href, PATH_BASE);
  url.searchParams.set(AUTH_THEME_PARAM, pref);
  return url.origin === PATH_BASE ? `${url.pathname}${url.search}${url.hash}` : url.href;
}

/** Writes the page's current theme onto the link `root` is as it is followed, by any button, so the auth host opens in it. @internal */
export function mountThemeLink(root: HTMLElement, signal: AbortSignal): void {
  if (root.tagName !== "A") return;
  const follow = () => root.setAttribute("href", withThemeParam(root, root.getAttribute("href") ?? ""));
  root.addEventListener("click", follow, { signal });
  root.addEventListener("auxclick", follow, { signal });
}
