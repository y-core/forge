import { createFormDigits } from "../../validation/form-digits";
import { createFormText } from "../../validation/form-text";
import { v } from "../../validation/validation";
import { AUTH_OTP_DIGITS } from "../config";
import type { AuthFactorKind } from "../types";

// Longest address the RFC 5321 path allows, so a hostile field cannot become an unbounded read.
const EMAIL_MAX = 254;

const DELIVERABLE_DOMAIN = /@[^@]+\.[^@]+$/;

const LABEL_MAX = 64;

// Digit range RFC 4226 §5.3 permits an authenticator app to emit.
const TOTP_MIN = 6;
// Eight, which is where `createTotpAppFactor`'s own ceiling is: admitting more would take a code
// the factor will refuse and answer it as a wrong code rather than as a field that is too long.
const TOTP_MAX = 8;

const SEARCH_MAX = 200;

const RECOVERY_CODE_MAX = 64;

// Bounded, so a hostile field cannot become an unbounded read.
const APPROVAL_CODE_MAX = 512;

const UNLOCK_TOKEN_MAX = 512;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function emailField() {
  // Aborted early so `rfcEmail` and the domain guard refuse as one issue: a form names a field once.
  return v.config(v.pipe(createFormText(), v.maxLength(EMAIL_MAX), v.rfcEmail(), v.regex(DELIVERABLE_DOMAIN)), { abortPipeEarly: true });
}

/** The sign-in form: the address a primary-factor challenge is sent to. @public */
export function createAuthSigninSchema() {
  return v.strictObject({ email: emailField() });
}

/** The sign-up form, which carries the same single field as sign-in and is a separate schema so it can diverge. @public */
export function createAuthSignupSchema() {
  return v.strictObject({ email: emailField() });
}

// The width is the presented factor's own, never a constant: `createEmailOtpFactor({ digits: 8 })`
// is a supported configuration, and a page refusing every correct code of that width is the defect.
/** The verify form: the code `factor` asks for — its digits with separators stripped, or a recovery code as typed. @public */
export function createAuthVerifySchema(factor: AuthFactorKind = "email-otp", digits: number = AUTH_OTP_DIGITS) {
  if (factor === "recovery-code") return v.strictObject({ code: v.pipe(v.string(), v.trim(), v.maxLength(RECOVERY_CODE_MAX)) });
  return v.strictObject({ code: v.pipe(createFormDigits(), v.length(digits)) });
}

/** The email-change form: the address the change is requested to. @public */
export function createAuthEmailChangeSchema() {
  return v.strictObject({ email: emailField() });
}

// `createFormText` trims, so a field holding only spaces arrives as `""`. The domain models an unnamed
// credential as `null`, and folding them keeps clearing a name from writing a third state.
/** The passkey naming form, used both at enrollment and when renaming a registered credential. @public */
export function createAuthPasskeyLabelSchema() {
  return v.strictObject({
    label: v.pipe(
      createFormText(),
      v.maxLength(LABEL_MAX),
      v.transform((label): string | null => (label === "" ? null : label)),
    ),
  });
}

/** The authenticator-app enrollment form: the code proving the shown secret was stored. @public */
export function createAuthTotpEnrollSchema() {
  return v.strictObject({ code: v.pipe(createFormDigits(), v.minLength(TOTP_MIN), v.maxLength(TOTP_MAX)) });
}

/** The admin user-edit form: the role and the account status, each a closed choice rather than a checkbox. @public */
export function createAuthAdminUserSchema() {
  return v.strictObject({ role: v.picklist(["admin", "member"]), status: v.picklist(["active", "deactivated"]) });
}

/** The first-admin elevation form, whose only field is the explicit confirmation. @public */
export function createAuthAdminElevateSchema() {
  return v.strictObject({ confirm: v.literal("yes") });
}

/** The administrator approval prompt: the code the deployment was configured with, refused unread when empty or over its bound. @public */
export function createApprovalSchema() {
  return v.strictObject({ code: v.pipe(createFormText(), v.nonEmpty(), v.maxLength(APPROVAL_CODE_MAX)) });
}

/** The unlock form: the link's own token, posted back so `confirm` can burn it. @public */
export function createAuthUnlockSchema() {
  return v.strictObject({ token: v.pipe(createFormText(), v.maxLength(UNLOCK_TOKEN_MAX), v.regex(BASE64URL)) });
}

/** The admin user-list query: a search term and a page cursor, both optional — the cursor a user id when listing, an email key when searching. @public */
export function createAuthAdminSearchSchema() {
  return v.pipe(
    v.strictObject({
      q: v.optional(v.pipe(createFormText(), v.maxLength(SEARCH_MAX))),
      after: v.optional(v.pipe(createFormText(), v.maxLength(EMAIL_MAX))),
    }),
    v.forward(
      v.check((input) => input.after === undefined || (input.q ?? "") !== "" || CANONICAL_UUID.test(input.after)),
      ["after"],
    ),
  );
}

/** The session sign-out form: the public id of the session to end, which travels as a field so one token serves every row. @public */
export function createAuthSessionRevokeSchema() {
  return v.strictObject({ session: v.pipe(createFormText(), v.regex(CANONICAL_UUID)) });
}
