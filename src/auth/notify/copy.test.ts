import { describe, expect, it } from "bun:test";

import type { AuthMessage, AuthNotifiedEventType } from "../types";
import { createAuthTimeFormatter, renderAuthMailCopy } from "./copy";

const sentAt = Date.parse("2026-12-10T06:30:00Z");
const utc = createAuthTimeFormatter("UTC");
const SIGN_OFF = "If this was not you, contact your administrator.";

const NOTIFIED: readonly Exclude<AuthNotifiedEventType, "factor-guesses">[] = [
  "factor-added",
  "factor-removed",
  "factor-replaced",
  "factor-locked",
  "locks-cleared",
  "recovery-codes-issued",
  "recovery-code-used",
  "email-changed",
  "admin-granted",
  "admin-revoked",
  "factors-reset",
  "account-deactivated",
  "account-reactivated",
];

describe("createAuthTimeFormatter", () => {
  it("writes a time in the zone it was built for", () => {
    expect(utc(sentAt)).toBe("2026-12-10 06:30 UTC");
    expect(createAuthTimeFormatter("Africa/Johannesburg")(sentAt)).toBe("2026-12-10 08:30 Africa/Johannesburg");
  });

  it("throws on an unknown zone when built", () => {
    expect(() => createAuthTimeFormatter("Mars/Olympus")).toThrow(RangeError);
  });
});

describe("renderAuthMailCopy", () => {
  it("writes the code and its expiry for `otp`", () => {
    expect(renderAuthMailCopy({ to: "a@example.com", kind: "otp", code: "123456", expiresAt: sentAt }, utc)).toEqual({
      subject: "Your sign-in code",
      text: `Your sign-in code is 123456\n\nIt expires at 2026-12-10 06:30 UTC.\n\n${SIGN_OFF}`,
    });
  });

  it("writes the link and its expiry for `email-change` and `otp-unlock`", () => {
    expect(renderAuthMailCopy({ to: "a@example.com", kind: "email-change", url: "https://app.test/c", expiresAt: sentAt }, utc)).toEqual({
      subject: "Confirm your new email address",
      text: `Open this link to confirm your new email address:\n\nhttps://app.test/c\n\nIt expires at 2026-12-10 06:30 UTC.\n\n${SIGN_OFF}`,
    });
    expect(renderAuthMailCopy({ to: "a@example.com", kind: "otp-unlock", url: "https://app.test/u", expiresAt: sentAt }, utc)).toEqual({
      subject: "Unlock sign-in codes",
      text:
        "Sign-in codes for your account are locked after too many wrong codes. Open this link to unlock them:\n\nhttps://app.test/u\n\n" +
        `The link unlocks the codes and does not sign anyone in. It expires at 2026-12-10 06:30 UTC.\n\n${SIGN_OFF}`,
    });
  });

  it("gives every notified event type its own subject and body, with the method and time", () => {
    const copies = NOTIFIED.map((type) => {
      const message: AuthMessage = { to: "a@example.com", kind: "security-event", notice: { type, factorKind: "passkey", at: sentAt } };
      const copy = renderAuthMailCopy(message, utc);
      const [body, ...rest] = copy.text.split("\n");
      expect(rest).toEqual(["Method: passkey", "When: 2026-12-10 06:30 UTC", "", SIGN_OFF]);
      return `${copy.subject}|${body}`;
    });
    expect(new Set(copies).size).toBe(NOTIFIED.length);
  });

  it("counts the wrong codes in a `factor-guesses` notice, and omits the method when there is none", () => {
    expect(
      renderAuthMailCopy(
        { to: "a@example.com", kind: "security-event", notice: { type: "factor-guesses", factorKind: "totp-app", at: sentAt, guesses: 4 } },
        utc,
      ),
    ).toEqual({
      subject: "Wrong codes were entered",
      text: [
        "Wrong codes were entered for a sign-in method on your account.",
        "Method: authenticator app",
        "4 wrong codes were entered since you last used it.",
        "When: 2026-12-10 06:30 UTC",
        "",
        SIGN_OFF,
      ].join("\n"),
    });
    expect(
      renderAuthMailCopy({ to: "a@example.com", kind: "security-event", notice: { type: "email-changed", factorKind: null, at: sentAt } }, utc)
        .text,
    ).toBe(["The email address on your account was changed.", "When: 2026-12-10 06:30 UTC", "", SIGN_OFF].join("\n"));
  });
});
