import { sanitizeUrl } from "../../html/escape";
import type { HxResponseHeaders, HxResponseProps } from "./types";

/** Converts typed htmx response directives into an `HX-*` header map, omitting unset values and URLs `sanitizeUrl` refuses. @public */
export function createHxHeaders(p: HxResponseProps): HxResponseHeaders {
  const out: HxResponseHeaders = {};
  const add = (key: string, val: string | undefined) => {
    if (val !== undefined && val !== "") out[key] = val;
  };
  const addUrl = (key: string, url: string | undefined) => {
    if (url !== undefined && sanitizeUrl(url) === url) add(key, url);
  };
  addUrl("HX-Redirect", p.redirect);
  if (p.refresh === true) out["HX-Refresh"] = "true";
  addUrl("HX-Push-Url", p.pushUrl);
  addUrl("HX-Replace-Url", p.replaceUrl);
  add("HX-Trigger", p.trigger);
  add("HX-Retarget", p.retarget);
  add("HX-Reswap", p.reswap);
  return out;
}
