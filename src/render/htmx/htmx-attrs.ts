import { isBoundScriptUrl, isScriptConfirm } from "../../ui/contracts/bind-contract";
import type { HxAttrs, HxAttrsProps } from "./types";

function encodeMap(m: Record<string, string>): string | undefined {
  if (Object.keys(m).length === 0) return undefined;
  return JSON.stringify(m);
}

/** Converts a typed `HxAttrsProps` object into a flat `hx-*` attribute map, omitting undefined and empty values, any request URL or `confirm` htmx would evaluate as script, and any `trigger` that holds a `[`. @public */
export function createHxAttrs(p: HxAttrsProps): HxAttrs {
  const out: HxAttrs = {};
  const add = (key: string, val: string | undefined) => {
    if (val !== undefined && val !== "" && !isBoundScriptUrl(key, val)) out[key] = val;
  };
  add("hx-get", p.get);
  add("hx-post", p.post);
  add("hx-put", p.put);
  add("hx-patch", p.patch);
  add("hx-delete", p.delete);
  add("hx-target", p.target);
  add("hx-swap", p.swap);
  add("hx-select", p.select);
  add("hx-select-oob", p.selectOob);
  if (p.trigger?.includes("[") !== true) add("hx-trigger", p.trigger);
  add("hx-include", p.include);
  add("hx-indicator", p.indicator);
  add("hx-disable", p.disable);
  add("hx-sync", p.sync);
  if (p.confirm === undefined || !isScriptConfirm(p.confirm)) add("hx-confirm", p.confirm);
  add("hx-encoding", p.encoding);
  add("hx-push-url", p.pushUrl);
  add("hx-replace-url", p.replaceUrl);
  if (p.values !== undefined) {
    const encoded = encodeMap(p.values);
    if (encoded !== undefined) out["hx-vals"] = encoded;
  }
  if (p.headers !== undefined) {
    const encoded = encodeMap(p.headers);
    if (encoded !== undefined) out["hx-headers"] = encoded;
  }
  if (p.boost !== undefined) {
    out["hx-boost:inherited"] = String(p.boost);
  }
  return out;
}
