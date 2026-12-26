import { createFormDigits } from "../../validation/form-digits";
import { createFormText } from "../../validation/form-text";
import { v } from "../../validation/validation";
import { AUTH_OTP_DIGITS, AUTH_TOTP_DIGITS, AUTH_UUID_SHAPE } from "../config";
import type { AdminUserFilter, AuthFactorKind } from "../types";

// Longest address the RFC 5321 path allows, so a hostile field cannot become an unbounded read.
const EMAIL_MAX = 254;

const DELIVERABLE_DOMAIN = /@[^@]+\.[^@]+$/;

const LABEL_MAX = 64;

const SEARCH_MAX = 200;

/** The admin user list's filters, in the order the page offers them. @internal */
export const ADMIN_USER_FILTERS = ["admins", "deactivated", "locked", "unverified"] as const satisfies readonly AdminUserFilter[];

const RECOVERY_CODE_MAX = 64;

// Bounded, so a hostile field cannot become an unbounded read.
const APPROVAL_CODE_MAX = 512;

const UNLOCK_TOKEN_MAX = 512;

const EMAIL_CHANGE_TOKEN_MAX = 4096;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** One email address, accepted only where an account could be opened at it. @internal */
export function createAuthEmailField() {
  return v.config(v.pipe(createFormText(), v.maxLength(EMAIL_MAX), v.rfcEmail(), v.regex(DELIVERABLE_DOMAIN)), { abortPipeEarly: true });
}

/** The sign-in form: the address a primary-factor challenge is sent to. @public */
export function createAuthSigninSchema() {
  return v.strictObject({ email: createAuthEmailField() });
}

/** The sign-up form: the address a new account's challenge is sent to. @public */
export function createAuthSignupSchema() {
  return v.strictObject({ email: createAuthEmailField() });
}

/** The verify form: the code `factor` asks for — its digits with separators stripped, or a recovery code as typed. @public */
export function createAuthVerifySchema(factor: AuthFactorKind = "email-otp", digits: number = AUTH_OTP_DIGITS) {
  if (factor === "recovery-code") return v.strictObject({ code: v.pipe(v.string(), v.trim(), v.maxLength(RECOVERY_CODE_MAX)) });
  return v.strictObject({ code: v.pipe(createFormDigits(), v.length(digits)) });
}

/** The recovery-code confirmation: a code of the set the page showed, naming that set, and the box the user selects once it is saved, absent when left cleared. @public */
export function createAuthRecoveryCodesConfirmSchema() {
  return v.strictObject({ code: v.pipe(v.string(), v.trim(), v.maxLength(RECOVERY_CODE_MAX)), saved: v.optional(v.literal("yes")) });
}

/** The email-change form: the address the change is requested to. @public */
export function createAuthEmailChangeSchema() {
  return v.strictObject({ email: createAuthEmailField() });
}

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

/** The authenticator-app enrollment form: the code of the factor's own `digits` proving the shown secret was stored. @public */
export function createAuthTotpEnrollSchema(digits: number = AUTH_TOTP_DIGITS) {
  return v.strictObject({ code: v.pipe(createFormDigits(), v.length(digits)) });
}

/** The admin user-edit form: either the role or the account status, each with the value the form expects to replace. @public */
export function createAuthAdminUserSchema() {
  const role = v.picklist(["admin", "member"]);
  const status = v.picklist(["active", "deactivated"]);
  return v.union([v.strictObject({ role, expectedRole: role }), v.strictObject({ status, expectedStatus: status })]);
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

/** The email-change confirmation form: the link's own token, posted back so `confirm` can burn it. @public */
export function createAuthEmailChangeConfirmSchema() {
  return v.strictObject({ token: v.pipe(createFormText(), v.maxLength(EMAIL_CHANGE_TOKEN_MAX), v.regex(BASE64URL)) });
}

/** The admin user-list query: a search term, a filter and a page cursor, each optional — the cursor a user id when listing, an email key when searching. @public */
export function createAuthAdminSearchSchema() {
  return v.pipe(
    v.strictObject({
      q: v.optional(v.pipe(createFormText(), v.maxLength(SEARCH_MAX))),
      filter: v.optional(v.picklist(ADMIN_USER_FILTERS)),
      after: v.optional(v.pipe(createFormText(), v.maxLength(EMAIL_MAX))),
    }),
    v.forward(
      v.check((input) => input.after === undefined || (input.q ?? "") !== "" || AUTH_UUID_SHAPE.test(input.after)),
      ["after"],
    ),
  );
}

/** The recent-activity query: an optional page cursor, the id of the last event on the page before. @internal */
export function createAuthActivityPageSchema() {
  return v.strictObject({ after: v.optional(v.pipe(createFormText(), v.regex(AUTH_UUID_SHAPE))) });
}

/** The session sign-out form: the public id of the session to end, which travels as a field so one token serves every row. @public */
export function createAuthSessionRevokeSchema() {
  return v.strictObject({ session: v.pipe(createFormText(), v.regex(AUTH_UUID_SHAPE)) });
}
