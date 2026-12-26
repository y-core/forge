import { createFormMultilineText, createFormText } from "../../../validation/form-text";
import { v } from "../../../validation/validation";
import {
  CLIENT_ACCESS_POLICIES,
  CLIENT_NAME_MAX,
  CLIENT_ROLES_MAX,
  CLIENT_ROLE_MAX,
  CLIENT_SLUG_MAX,
  CLIENT_URIS_MAX,
  createClientNameSchema,
  createClientRolesSchema,
  createClientSlugSchema,
  createClientUrisSchema,
  isClientRole,
} from "../../clients/registration";
import type { ClientAccessPolicy } from "../../clients/types";
import { AUTH_UUID_SHAPE } from "../../config";
import { createAuthEmailField } from "../../web/schemas";
import type { AuthClientAccess } from "../types";

const ROLE_RULE = `1 to ${CLIENT_ROLE_MAX} lowercase letters, digits, dashes and underscores, starting with a letter`;

/** The wording each refused field is answered with, by its form name. @internal */
export const AUTH_ISSUER_FIELD_REFUSALS: Readonly<Record<string, string>> = {
  name: `Enter a name of at most ${CLIENT_NAME_MAX} characters.`,
  slug: `Use 1 to ${CLIENT_SLUG_MAX} lowercase letters, digits and dashes, neither starting nor ending with a dash.`,
  redirect_uris: `Enter one to ${CLIENT_URIS_MAX} https addresses, one per line, none with a # fragment or a user name.`,
  post_logout_uris: `Enter up to ${CLIENT_URIS_MAX} https addresses, one per line, none with a # fragment or a user name.`,
  email: "Enter an email address, like ada@example.com.",
  role: `Use ${ROLE_RULE}.`,
  roles: `Enter up to ${CLIENT_ROLES_MAX} roles, one per line, each ${ROLE_RULE}, none twice.`,
  access_policy: "Choose who can sign in to the app.",
  default_role: `For an app anyone with an account can sign in to, enter a default role of ${ROLE_RULE}.`,
};

/** The refusal for a field no entry names: a form someone built by hand. @internal */
export const AUTH_ISSUER_FORM_REFUSAL = "We could not read that form. Reload the page and try again.";

function lineList() {
  return v.pipe(
    createFormMultilineText(),
    v.transform((typed) =>
      typed
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    ),
  );
}

function uriList(required: boolean) {
  return v.pipe(lineList(), createClientUrisSchema(required));
}

function roleField() {
  return v.pipe(createFormText(), v.check(isClientRole));
}

interface AccessTyped {
  readonly access_policy: ClientAccessPolicy;
  readonly default_role: string;
}

function accessEntries() {
  return { access_policy: v.picklist(CLIENT_ACCESS_POLICIES), default_role: createFormText() };
}

function opensWithRole(typed: AccessTyped): boolean {
  return typed.access_policy === "invite" || isClientRole(typed.default_role);
}

/** The access a submitted access form grants; an invite-only app drops whatever role was typed. @internal */
export function readAuthIssuerAccess(typed: AccessTyped): AuthClientAccess {
  return typed.access_policy === "invite" ? { policy: "invite" } : { policy: "open", defaultRole: typed.default_role };
}

/** The address lists one app may send a browser back to, one per line, at most `CLIENT_URIS_MAX` each: at least one after sign-in, none required after sign-out. @internal */
export function createAuthIssuerUrisSchema() {
  return v.strictObject({ redirect_uris: uriList(true), post_logout_uris: uriList(false) });
}

/** Who may sign in to one app: only an account given access, or anyone with an account, admitted in the default role. @internal */
export function createAuthIssuerAccessSchema() {
  return v.pipe(
    v.strictObject(accessEntries()),
    v.forward(
      v.check((typed) => opensWithRole(typed)),
      ["default_role"],
    ),
  );
}

/** The registration form: the app's name, its slug, its two address lists and who may sign in. @internal */
export function createAuthIssuerClientSchema() {
  return v.pipe(
    v.strictObject({
      name: v.pipe(createFormText(), createClientNameSchema()),
      slug: v.pipe(createFormText(), createClientSlugSchema()),
      ...createAuthIssuerUrisSchema().entries,
      ...accessEntries(),
    }),
    v.forward(
      v.check((typed) => opensWithRole(typed)),
      ["default_role"],
    ),
  );
}

/** The roles one app knows, one per line, none accepting any role. @internal */
export function createAuthIssuerRolesSchema() {
  return v.strictObject({ roles: v.pipe(lineList(), createClientRolesSchema()) });
}

/** The status form: the state the app is moved to. @internal */
export function createAuthIssuerStatusSchema() {
  return v.strictObject({ status: v.picklist(["enabled", "disabled"]) });
}

/** The add-a-member form: the address and the role it is admitted in or invited to. @internal */
export function createAuthIssuerMemberSchema() {
  return v.strictObject({ email: createAuthEmailField(), role: roleField() });
}

/** The cancel form on a pending invitation. @internal */
export function createAuthIssuerCancelSchema() {
  return v.strictObject({ invitation_id: v.pipe(createFormText(), v.regex(AUTH_UUID_SHAPE)) });
}

/** The grant form on an account's access page: the app and the role, granted or changed in one write. @internal */
export function createAuthIssuerGrantSchema() {
  return v.strictObject({ client_id: v.pipe(createFormText(), v.regex(AUTH_UUID_SHAPE)), role: roleField() });
}

/** The revoke form on an account's access page: the app whose grant is removed. @internal */
export function createAuthIssuerRevokeSchema() {
  return v.strictObject({ client_id: v.pipe(createFormText(), v.regex(AUTH_UUID_SHAPE)) });
}
