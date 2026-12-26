import { derivePkceChallenge, generatePkceVerifier } from "../auth/clients/pkce";
import {
  CLIENT_NAME_MAX,
  CLIENT_ROLES_MAX,
  CLIENT_ROLE_MAX,
  CLIENT_SLUG_MAX,
  CLIENT_URI_MAX,
  CLIENT_URIS_MAX,
  checkClientRegistration,
} from "../auth/clients/registration";
import { CLIENT_SECRET_BYTES, generateClientSecret, hashClientSecret } from "../auth/clients/secret";
import type {
  ClientAccessInput,
  ClientAccessReason,
  ClientRegistrationRefusal,
  ClientRolesReason,
  ClientRolesRefusal,
  ClientUrisReason,
  ClientUrisRefusal,
} from "../auth/clients/types";
import { createAuthClientStore } from "../auth/issuer/stores/clients";
import { createD1Client } from "../storage/db/client";
import type { D1Database } from "../storage/db/types";
import type { TestAuthClient, TestAuthClientInput, TestPkcePair } from "./types";

const ROLE_RULE = `1 to ${CLIENT_ROLE_MAX} lowercase letters, digits, dashes and underscores, starting with a letter`;

function describeUrisRefusal(field: string, uris: readonly string[], refusal: ClientUrisRefusal): string {
  const { uri } = refusal;
  const refusals: Record<ClientUrisReason, string> = {
    missing: `${field} names no URI; name at least one`,
    "too-many": `${field} names ${uris.length} URIs; name at most ${CLIENT_URIS_MAX}`,
    "too-long": `${field} URI ${uri} is longer than ${CLIENT_URI_MAX} characters`,
    "not-https": `${field} URI ${uri} is not https`,
    malformed: `${field} URI ${uri} is not written as https://host/path with no fragment, userinfo, space or backslash, or its host holds a character such as * or ;`,
    repeated: `${field} URI ${uri} is named twice`,
  };
  return refusals[refusal.reason];
}

function describeRolesRefusal(roles: readonly string[], refusal: ClientRolesRefusal): string {
  const role = JSON.stringify(refusal.role);
  const refusals: Record<ClientRolesReason, string> = {
    "too-many": `roles names ${roles.length} roles; name at most ${CLIENT_ROLES_MAX}`,
    malformed: `roles names ${role}, which is not a role: ${ROLE_RULE}`,
    repeated: `roles names ${role} twice`,
  };
  return refusals[refusal.reason];
}

function describeAccessRefusal(access: ClientAccessInput, reason: ClientAccessReason): string {
  const refusals: Record<ClientAccessReason, string> = {
    "unknown-policy": `access.policy ${JSON.stringify(access.policy)} is neither open nor invite`,
    "role-without-open": "access.defaultRole is granted only by an open client",
    "open-without-role": "access.policy open needs a defaultRole",
    "malformed-role": `access.defaultRole ${JSON.stringify(access.defaultRole)} is not a role: ${ROLE_RULE}`,
    "unlisted-role": `access.defaultRole ${JSON.stringify(access.defaultRole)} is not one of roles`,
  };
  return refusals[reason];
}

function describeRegistrationRefusal(input: TestAuthClientInput, access: ClientAccessInput, refusal: ClientRegistrationRefusal): string {
  switch (refusal.field) {
    case "slug":
      return `slug ${JSON.stringify(input.slug)} is not a client slug: lowercase letters, digits and inner hyphens, at most ${CLIENT_SLUG_MAX} characters`;
    case "name":
      return refusal.reason === "empty" ? "name is empty" : `name is longer than ${CLIENT_NAME_MAX} characters`;
    case "redirectUris":
    case "postLogoutUris":
      return describeUrisRefusal(refusal.field, input[refusal.field], refusal);
    case "roles":
      return describeRolesRefusal(input.roles ?? [], refusal);
    case "access":
      return describeAccessRefusal(access, refusal.reason);
    case "id":
      return `id ${JSON.stringify(input.id)} is not a UUID`;
    case "secret":
      return `secret is not the unpadded base64url of ${CLIENT_SECRET_BYTES} bytes`;
  }
}

function assertRegistrable(input: TestAuthClientInput, secret: string): void {
  const { access } = input;
  const accessInput = { policy: access.policy, defaultRole: "defaultRole" in access ? access.defaultRole : undefined };
  const checked = checkClientRegistration({ ...input, ...accessInput, secret });
  if (!checked.ok) throw new Error(`registerTestAuthClient: ${describeRegistrationRefusal(input, accessInput, checked.error)}`);
}

/** Registers a client on the auth host's `db` stamped now by no administrator, refusing what `forge auth client add --tests` refuses, and answers its id and plaintext secret. @public */
export async function registerTestAuthClient(db: D1Database, input: TestAuthClientInput): Promise<TestAuthClient> {
  const { secret = generateClientSecret(), ...client } = input;
  assertRegistrable(input, secret);
  const created = await createAuthClientStore(createD1Client(db)).create(
    { ...client, secretHash: await hashClientSecret(secret) },
    { at: Date.now(), adminId: null },
  );
  if (!created.ok) throw created.error;
  return { id: created.data.id, secret };
}

/** A fresh RFC 7636 verifier and its `S256` challenge, as the relying kit sends them to `/authorize` and the token endpoint. @public */
export async function createPkcePair(): Promise<TestPkcePair> {
  const verifier = generatePkceVerifier();
  return { verifier, challenge: await derivePkceChallenge(verifier) };
}
