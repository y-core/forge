import { importKeyRing } from "../crypto/keyring/ring";
import { createCsrfToken, parseCsrfToken, targetUrl } from "../form/csrf";
import type { CsrfTokenOptions } from "../form/types";

const ANY_ORIGIN = "http://localhost";

/** Builds a key ring from `hexSecret` and mints a real, path-bound CSRF token in one call. @public */
export async function issueTestCsrfToken(hexSecret: string, path: string, options?: CsrfTokenOptions): Promise<string> {
  return createCsrfToken(await importKeyRing([hexSecret]), targetUrl(path, new URL(ANY_ORIGIN)).pathname, options ?? {});
}

/** The session subject a CSRF token was minted for, `""` for a path-only one, read without verifying it; throws on a string that is not a token. @public */
export function readCsrfSubject(token: string): string {
  const parsed = parseCsrfToken(token);
  if (parsed === null) throw new Error("readCsrfSubject: not a CSRF token");
  return parsed.subject;
}
