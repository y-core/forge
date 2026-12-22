import { describe, expect, it } from "bun:test";

import { importKeyRing } from "../crypto/keyring/ring";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { FORM_MAX_BYTES_DEFAULT as homeMaxBytes } from "../form/config";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { CSRF_FIELD_DEFAULT as homeField, CSRF_HEADER_DEFAULT as homeHeader } from "../form/constants";
import { verifyCsrfToken } from "../form/csrf";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { TURNSTILE_TEST_KEYS as homeTurnstileKeys } from "../form/turnstile-keys.dev";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { issueTestCsrfToken as homeMint } from "./csrf";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT, FORM_MAX_BYTES_DEFAULT, issueTestCsrfToken, TURNSTILE_TEST_KEYS } from "./form";

const SECRET = "9c55dd3f0812c671dc6d905ab7941deebb36feefbbfe4ba28bd37ae08287a9cf";

describe("testing/form", () => {
  it("re-exports each symbol from its home", () => {
    expect(CSRF_FIELD_DEFAULT).toBe(homeField);
    expect(CSRF_HEADER_DEFAULT).toBe(homeHeader);
    expect(FORM_MAX_BYTES_DEFAULT).toBe(homeMaxBytes);
    expect(issueTestCsrfToken).toBe(homeMint);
    expect(TURNSTILE_TEST_KEYS).toBe(homeTurnstileKeys);
  });

  it("mints a token that verifyCsrfToken accepts", async () => {
    const token = await issueTestCsrfToken(SECRET, "/api/contact");
    expect(await verifyCsrfToken(await importKeyRing([SECRET]), token, "/api/contact")).toEqual({ ok: true });
  });
});
