import { signWithKeyRing, verifyWithKeyRing } from "../../crypto/keyring/sign";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../../crypto/primitives/mod";
import { err, ok } from "../../result/result";
import type { SignedUrlOptions, SignedUrlVerdict, SignedUrlVerifyOptions } from "./types";

/** Longest lifetime, in seconds, that `createSignedObjectUrl` will sign. @public */
export const MAX_SIGNED_URL_LIFETIME = 604_800;

const SIGNED_URL_PURPOSE = "signed-url";

// The route a link is valid on is signed with it, so two routes sharing a ring refuse each other's links.
// A tag keeps a scope from ever spelling the same context as a path.
function linkContext(operation: string, url: URL, scope: string | undefined): string {
  if (scope === undefined) return `path:${url.pathname}`;
  if (scope === "") throw new RangeError(`${operation}: scope must not be empty — omit it to bind the link to the URL's path`);
  return `scope:${scope}`;
}

function signingPayload(parts: { kid: string; objectKey: string; exp: number; context: string }): string {
  return `${parts.kid.length}:${parts.kid}|${parts.objectKey.length}:${parts.objectKey}|${parts.exp}|${parts.context.length}:${parts.context}`;
}

/** Creates a signed URL for GET access to an object, bound to `baseUrl`'s path or to `options.scope`. @public */
export async function createSignedObjectUrl(ring: KeyRing, baseUrl: string, objectKey: string, options?: SignedUrlOptions): Promise<string> {
  const expiresIn = options?.expiresInSeconds ?? 3600;
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_SIGNED_URL_LIFETIME) {
    throw new RangeError(`createSignedObjectUrl: expiresInSeconds must be an integer in 1…${MAX_SIGNED_URL_LIFETIME}, got ${expiresIn}`);
  }
  const url = new URL(baseUrl);
  const context = linkContext("createSignedObjectUrl", url, options?.scope);
  const kid = ring.activeKeyId;
  const exp = Math.floor(Date.now() / 1000) + expiresIn;
  const { mac } = await signWithKeyRing("createSignedObjectUrl", ring, SIGNED_URL_PURPOSE, signingPayload({ kid, objectKey, exp, context }));
  const sig = base64urlEncode(mac);
  url.searchParams.set("key", objectKey);
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("kid", kid);
  url.searchParams.set("sig", sig);
  return url.toString();
}

/** Verifies a signed object URL against its path or `options.scope`, checking expiry and key id then comparing the HMAC in constant time. @public */
export async function verifySignedObjectUrl(ring: KeyRing, url: string, options?: SignedUrlVerifyOptions): Promise<SignedUrlVerdict> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err("invalid-format");
  }
  const context = linkContext("verifySignedObjectUrl", parsed, options?.scope);

  const objectKey = parsed.searchParams.get("key");
  const expStr = parsed.searchParams.get("exp");
  const kid = parsed.searchParams.get("kid");
  const sig = parsed.searchParams.get("sig");

  if (!objectKey || !expStr || !kid || !sig) return err("invalid-format");

  if (!/^\d+$/.test(expStr)) return err("invalid-format");
  const exp = Number(expStr);

  if (Math.floor(Date.now() / 1000) > exp) return err("expired");

  const payload = signingPayload({ kid, objectKey, exp, context });
  const verdict = await verifyWithKeyRing("verifySignedObjectUrl", ring, SIGNED_URL_PURPOSE, kid, payload, base64urlDecodeCanonicalOrNull(sig));
  if (verdict === "no-key") return err("unknown-key");
  if (verdict === "forged") return err("invalid-signature");

  return ok(objectKey);
}
