import { err, ok } from "../../result/result";
import type { GuardResult } from "../../result/types";
import { isSerializedHttpsOrigin } from "../../security/url";
import type { ClientRedirectUriReason } from "./types";

// `new URL` repairs what it reads: missing slashes, backslashes, whitespace, control characters and empty userinfo all go,
// and the string stored is the one matched, so a repaired spelling would register a URI no request sends.
const WRITTEN_HTTPS_URI = /^https:\/\/[^\s\p{Cc}\\@/?#]+(?:[/?][^\s\p{Cc}\\]*)?$/iu;

function parseRedirectUri(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

// A fragment never reaches the server and userinfo hides the real host from a reader, so RFC 6749 §3.1.2
// and RFC 9700 §4.1 leave neither a place in a URI a code is sent to.
/** Checks `uri` is, as written, an absolute https URI with no fragment, userinfo, backslash, whitespace or control character, whose origin `addFormActionOrigin` accepts. */
export function checkClientRedirectUri(uri: string): GuardResult<Exclude<ClientRedirectUriReason, "unregistered">> {
  const url = parseRedirectUri(uri);
  if (url === null || url.hash !== "" || uri.includes("#") || url.username !== "" || url.password !== "") return err("malformed");
  if (url.protocol !== "https:") return err("not-https");
  return WRITTEN_HTTPS_URI.test(uri) && isSerializedHttpsOrigin(url.origin) ? ok() : err("malformed");
}

/** Admits `presented` only when it equals one of `registered` character for character, after `checkClientRedirectUri`. */
export function matchClientRedirectUri(presented: string, registered: readonly string[]): GuardResult<ClientRedirectUriReason> {
  const shape = checkClientRedirectUri(presented);
  if (!shape.ok) return shape;
  return registered.includes(presented) ? ok() : err("unregistered");
}
