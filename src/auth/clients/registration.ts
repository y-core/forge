import { base64urlDecodeCanonicalOrNull } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import type { GuardResult } from "../../result/types";
import { v } from "../../validation/validation";
import { AUTH_UUID_SHAPE } from "../config";
import { checkClientRedirectUri } from "./redirect";
import { CLIENT_SECRET_BYTES } from "./secret";
import type {
  ClientAccessInput,
  ClientAccessPolicy,
  ClientAccessReason,
  ClientNameReason,
  ClientRegistrationInput,
  ClientRegistrationRefusal,
  ClientRolesRefusal,
  ClientUrisRefusal,
} from "./types";

/** The longest slug a client registers. */
export const CLIENT_SLUG_MAX = 64;

// A slug names the app in a URL, a log line and a CLI argument, so it is held to what all three carry unescaped.
const CLIENT_SLUG_SHAPE = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,${CLIENT_SLUG_MAX - 2}}[a-z0-9])?$`);

/** The length of a client id, the UUID the auth host issued it. */
export const CLIENT_ID_LENGTH = 36;

/** The longest display name a client registers. */
export const CLIENT_NAME_MAX = 100;

/** The most redirect URIs, and separately post-logout URIs, a client registers. */
export const CLIENT_URIS_MAX = 10;

/** RFC 9110 §4.1 recommends at least 8000 octets; a registered URI is shorter by far, and fits what browsers carry. */
export const CLIENT_URI_MAX = 2048;

/** The longest role a grant or a client's default role holds. */
export const CLIENT_ROLE_MAX = 32;

/** The most roles a client lists. */
export const CLIENT_ROLES_MAX = 20;

// Each app matches a role in its own code, so it is held to one plain spelling.
const CLIENT_ROLE_SHAPE = new RegExp(`^[a-z][a-z0-9_-]{0,${CLIENT_ROLE_MAX - 1}}$`);

/** Each policy a client admits sign-ins under. @internal */
export const CLIENT_ACCESS_POLICIES: readonly ClientAccessPolicy[] = ["invite", "open"];

/** Whether `slug` is 1 to `CLIENT_SLUG_MAX` lowercase letters, digits and hyphens, opening and closing on a letter or digit. */
export function isClientSlug(slug: string): boolean {
  return CLIENT_SLUG_SHAPE.test(slug);
}

/** Whether `role` is 1 to `CLIENT_ROLE_MAX` lowercase letters, digits, dashes and underscores, opening on a letter. */
export function isClientRole(role: string): boolean {
  return CLIENT_ROLE_SHAPE.test(role);
}

/** Whether a client listing `roles` admits `role`: one it lists, or any while it lists none. @internal */
export function acceptsClientRole(roles: readonly string[], role: string): boolean {
  return roles.length === 0 || roles.includes(role);
}

/** Whether `policy` names one of `CLIENT_ACCESS_POLICIES`. @internal */
export function isClientAccessPolicy(policy: string): policy is ClientAccessPolicy {
  return CLIENT_ACCESS_POLICIES.some((known) => known === policy);
}

/** Checks `name` holds more than whitespace and at most `CLIENT_NAME_MAX` characters. */
export function checkClientName(name: string): GuardResult<ClientNameReason> {
  if (name.trim() === "") return err("empty");
  return name.length <= CLIENT_NAME_MAX ? ok() : err("too-long");
}

/** Checks a URI list is non-empty when `required`, at most `CLIENT_URIS_MAX` long, unrepeated, and each URI at most `CLIENT_URI_MAX` characters and passing `checkClientRedirectUri`. */
export function checkClientUris(uris: readonly string[], required: boolean): GuardResult<ClientUrisRefusal> {
  if (required && uris.length === 0) return err({ reason: "missing", uri: null });
  if (uris.length > CLIENT_URIS_MAX) return err({ reason: "too-many", uri: null });
  for (const [index, uri] of uris.entries()) {
    if (uri.length > CLIENT_URI_MAX) return err({ reason: "too-long", uri });
    const shape = checkClientRedirectUri(uri);
    if (!shape.ok) return err({ reason: shape.error, uri });
    if (uris.indexOf(uri) !== index) return err({ reason: "repeated", uri });
  }
  return ok();
}

/** Checks a role list is at most `CLIENT_ROLES_MAX` long, unrepeated, and each role passes `isClientRole`. */
export function checkClientRoles(roles: readonly string[]): GuardResult<ClientRolesRefusal> {
  if (roles.length > CLIENT_ROLES_MAX) return err({ reason: "too-many", role: null });
  for (const [index, role] of roles.entries()) {
    if (!isClientRole(role)) return err({ reason: "malformed", role });
    if (roles.indexOf(role) !== index) return err({ reason: "repeated", role });
  }
  return ok();
}

/** Checks the policy is one of `CLIENT_ACCESS_POLICIES`, a default role is named with `open` and only with it, and the role passes `isClientRole` and is one a client listing `roles` admits. @internal */
export function checkClientAccess(access: ClientAccessInput, roles: readonly string[] = []): GuardResult<ClientAccessReason> {
  const { policy, defaultRole } = access;
  if (!isClientAccessPolicy(policy)) return err("unknown-policy");
  if (policy === "invite" && defaultRole !== undefined) return err("role-without-open");
  if (policy === "open" && defaultRole === undefined) return err("open-without-role");
  if (defaultRole === undefined) return ok();
  if (!isClientRole(defaultRole)) return err("malformed-role");
  return acceptsClientRole(roles, defaultRole) ? ok() : err("unlisted-role");
}

/** Checks each field of a registration in turn, answering the first refused: slug, name, both URI lists, roles, access, then any id and secret given. @internal */
export function checkClientRegistration(registration: ClientRegistrationInput): GuardResult<ClientRegistrationRefusal> {
  if (!isClientSlug(registration.slug)) return err({ field: "slug" });
  const name = checkClientName(registration.name);
  if (!name.ok) return err({ field: "name", reason: name.error });
  const redirectUris = checkClientUris(registration.redirectUris, true);
  if (!redirectUris.ok) return err({ field: "redirectUris", ...redirectUris.error });
  const postLogoutUris = checkClientUris(registration.postLogoutUris, false);
  if (!postLogoutUris.ok) return err({ field: "postLogoutUris", ...postLogoutUris.error });
  const { roles = [] } = registration;
  const listed = checkClientRoles(roles);
  if (!listed.ok) return err({ field: "roles", ...listed.error });
  const access = checkClientAccess(registration, roles);
  if (!access.ok) return err({ field: "access", reason: access.error });
  const { id, secret } = registration;
  if (id !== undefined && !AUTH_UUID_SHAPE.test(id)) return err({ field: "id" });
  if (secret === undefined) return ok();
  return base64urlDecodeCanonicalOrNull(secret)?.byteLength === CLIENT_SECRET_BYTES ? ok() : err({ field: "secret" });
}

/** A string of 1 to `max` characters. @internal */
export function createBoundedTextSchema(max: number) {
  return v.pipe(v.string(), v.minLength(1), v.maxLength(max));
}

/** A client slug, held to `isClientSlug`. */
export function createClientSlugSchema() {
  return v.pipe(v.string(), v.check(isClientSlug));
}

/** A client display name, held to `checkClientName`. */
export function createClientNameSchema() {
  return v.pipe(
    v.string(),
    v.check((name) => checkClientName(name).ok),
  );
}

/** The list of roles a client knows, held to `checkClientRoles`. */
export function createClientRolesSchema() {
  return v.pipe(
    v.array(v.string()),
    v.check((roles) => checkClientRoles(roles).ok),
  );
}

/** A client's redirect or post-logout URI list, held to `checkClientUris`. */
export function createClientUrisSchema(required: boolean) {
  return v.pipe(
    v.array(v.string()),
    v.check((uris) => checkClientUris(uris, required).ok),
  );
}
