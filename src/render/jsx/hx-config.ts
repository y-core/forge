import { isScriptConfirm } from "../../ui/contracts/bind-contract";

// htmx 4's own HCON pair pattern (`HCON.parse` in `htmx.org/dist/htmx.js`), so a value is read here exactly as htmx reads it.
const HCON_PAIR = /(?:"([^"]+)"|'([^']+)'|([^\s,:]+))(?:\s*:\s*(?:"([^"]*)"|'([^']*)'|<((?:[^/]|\/(?!>))+)\/>|([^\s,]+)))?(?=\s|,|$)/g;

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(stringsIn);
}

function parsedOrRaw(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function hconStrings(value: string): string[] {
  if (value.startsWith("{")) return stringsIn(parsedOrRaw(value));
  return [...value.matchAll(HCON_PAIR)].flatMap((pair) => stringsIn(parsedOrRaw((pair[4] ?? pair[5] ?? pair[6] ?? pair[7] ?? "true").trim())));
}

/** Whether an `hx-boost` or `hx-config` value carries a string htmx would run as script once it merges the value into a request. @internal */
export function isScriptBoost(value: string): boolean {
  return [value, value.replace(/[{}]/g, "")].flatMap(hconStrings).some(isScriptConfirm);
}
