import type { AppContext } from "../context/types";
import { utf8Encode } from "../crypto/primitives/bytes";
import { assertSecretStrength } from "../crypto/primitives/strength";
import { timingSafeEqual } from "../crypto/primitives/timing";
import { HEADER_NAME_TOKEN } from "./cors";

/** Builds an access check admitting a request whose `name` header equals `secret(env)`, compared in constant time; a weak secret throws. @public */
export function createSharedSecretCheck<Bindings = Record<string, unknown>>(
  name: string,
  secret: (env: Bindings) => string,
): (c: AppContext<Bindings>) => boolean {
  if (!HEADER_NAME_TOKEN.test(name)) {
    throw new Error(
      `createSharedSecretCheck: ${JSON.stringify(name)} is not a header name — an RFC 9110 token has no whitespace, colon or control character.`,
    );
  }
  return (c) => {
    const expected = secret(c.env);
    assertSecretStrength("createSharedSecretCheck", utf8Encode(expected));
    const presented = c.request.headers.get(name);
    if (presented === null) return false;
    return timingSafeEqual(presented, expected);
  };
}
