import { createFormMultilineText, createFormText } from "../../../validation/form-text";
import { v } from "../../../validation/validation";
import {
  CLIENT_NAME_MAX,
  CLIENT_URIS_MAX,
  createClientNameSchema,
  createClientSlugSchema,
  createClientUrisSchema,
} from "../../clients/registration";

// Each app matches a role in its own code, so it is held to one plain spelling.
const ROLE = /^[a-z][a-z0-9_-]{0,31}$/;

// Longest address the RFC 5321 path allows, so a hostile field cannot become an unbounded read.
const EMAIL_MAX = 254;

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The wording each refused field is answered with, by its form name. @internal */
export const AUTH_ISSUER_FIELD_REFUSALS: Readonly<Record<string, string>> = {
  name: `Enter a name of at most ${CLIENT_NAME_MAX} characters.`,
  slug: "Use 1 to 64 lowercase letters, digits and dashes, neither starting nor ending with a dash.",
  redirect_uris: `Enter one to ${CLIENT_URIS_MAX} https addresses, one per line, none with a # fragment or a user name.`,
  post_logout_uris: `Enter up to ${CLIENT_URIS_MAX} https addresses, one per line, none with a # fragment or a user name.`,
  email: "Enter the email address of an existing account.",
  role: "Use 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter.",
};

/** The refusal for a field no entry names: a form someone built by hand. @internal */
export const AUTH_ISSUER_FORM_REFUSAL = "We could not read that form. Reload the page and try again.";

function uriList(required: boolean) {
  return v.pipe(
    createFormMultilineText(),
    v.transform((typed) =>
      typed
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    ),
    createClientUrisSchema(required),
  );
}

function roleField() {
  return v.pipe(createFormText(), v.regex(ROLE));
}

/** The address lists one app may send a browser back to, one per line, at most `CLIENT_URIS_MAX` each: at least one after sign-in, none required after sign-out. @internal */
export function createAuthIssuerUrisSchema() {
  return v.strictObject({ redirect_uris: uriList(true), post_logout_uris: uriList(false) });
}

/** The registration form: the app's name, its slug and its two address lists. @internal */
export function createAuthIssuerClientSchema() {
  return v.strictObject({
    name: v.pipe(createFormText(), createClientNameSchema()),
    slug: v.pipe(createFormText(), createClientSlugSchema()),
    ...createAuthIssuerUrisSchema().entries,
  });
}

/** The status form: the state the app is moved to, a closed choice rather than a checkbox. @internal */
export function createAuthIssuerStatusSchema() {
  return v.strictObject({ status: v.picklist(["enabled", "disabled"]) });
}

/** The add-a-member form: the account's address and the role it is admitted in. @internal */
export function createAuthIssuerMemberSchema() {
  return v.strictObject({ email: v.pipe(createFormText(), v.minLength(1), v.maxLength(EMAIL_MAX)), role: roleField() });
}

/** The grant form on an account's access page: the app and the role, granted or changed in one write. @internal */
export function createAuthIssuerGrantSchema() {
  return v.strictObject({ client_id: v.pipe(createFormText(), v.regex(CANONICAL_UUID)), role: roleField() });
}

/** The revoke form on an account's access page: the app whose grant is removed. @internal */
export function createAuthIssuerRevokeSchema() {
  return v.strictObject({ client_id: v.pipe(createFormText(), v.regex(CANONICAL_UUID)) });
}
