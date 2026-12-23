import {
  CLIENT_NAME_MAX,
  CLIENT_ROLE_MAX,
  CLIENT_URI_MAX,
  CLIENT_URIS_MAX,
  checkClientAccess,
  checkClientName,
  checkClientRegistration,
  checkClientUris,
  isClientRole,
  isClientSlug,
} from "../../auth/clients/registration";
import { CLIENT_SECRET_BYTES, generateClientSecret, hashClientSecret } from "../../auth/clients/secret";
import type {
  ClientAccessInput,
  ClientAccessReason,
  ClientNameReason,
  ClientRegistrationRefusal,
  ClientUrisReason,
  ClientUrisRefusal,
} from "../../auth/clients/types";
import { createAuthClientStore, isSameClientAccess, isSameUriList } from "../../auth/issuer/stores/clients";
import { createAuthClientGrantStore } from "../../auth/issuer/stores/grants";
import type { AuthClient, AuthClientAccess, AuthClientStore, AuthClientUris } from "../../auth/issuer/types";
import { normalizeEmail } from "../../auth/stores/email";
import { createUserStore } from "../../auth/stores/users";
import type { AuthStoreResult } from "../../auth/types";
import { ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { SecretsTarget } from "../cf/secrets/types";
import { CliError } from "../cli/errors";
import { describeDbLocation } from "../db/context";
import type { DbRunContext } from "../db/types";
import { openAuthClientStore, openAuthHostDb } from "./d1";
import { assertAppSecretUnset, assertDeliverable, deliverClientSecret } from "./deliver";
import type { ClientGrant, ClientRegistration, ClientReport, ClientSecretDelivery, ClientUpdate } from "./types";

/** The provided secret an app reads its client secret from, as `src/auth/relying/README.md` names it. @internal */
export const DEFAULT_CLIENT_SECRET_NAME = "AUTH_CLIENT_SECRET";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function external(message: string): never {
  throw new CliError("external", message);
}

function refuseClientSlug(slug: string): never {
  return refuse(`${JSON.stringify(slug)} is not a client slug: lowercase letters, digits and inner hyphens, at most 64 characters`);
}

function refuseClientUris(flag: string, uris: readonly string[], refusal: ClientUrisRefusal): never {
  const { uri } = refusal;
  const refusals: Record<ClientUrisReason, string> = {
    missing: `name at least one ${flag}`,
    "too-many": `name at most ${CLIENT_URIS_MAX} ${flag}s; ${uris.length} were named`,
    "too-long": `${flag} ${uri} is longer than ${CLIENT_URI_MAX} characters`,
    "not-https": `${flag} ${uri} is not https; a dev origin is an https devbox host such as https://app.devbox.test:8443`,
    malformed: `${flag} ${uri} is not written as https://host/path with no fragment, userinfo, space or backslash, or its host holds a character such as * or ;`,
    repeated: `${flag} ${uri} is named twice`,
  };
  return refuse(refusals[refusal.reason]);
}

function refuseClientName(reason: ClientNameReason): never {
  return refuse(
    reason === "empty" ? "--name is empty; name the app as the access-denied view shows it" : `--name is longer than ${CLIENT_NAME_MAX} characters`,
  );
}

function refuseClientAccess(access: ClientAccessInput, reason: ClientAccessReason): never {
  const refusals: Record<ClientAccessReason, string> = {
    "unknown-policy": `--policy ${JSON.stringify(access.policy)} is neither open nor invite`,
    "role-without-open": "--default-role is granted only by an open client; drop it, or pass --policy open",
    "open-without-role": "--policy open needs --default-role, the role an account is granted the first time it signs in",
    "malformed-role": `--default-role ${JSON.stringify(access.defaultRole)} is not a role: 1 to ${CLIENT_ROLE_MAX} lowercase letters, digits, dashes and underscores, starting with a letter`,
  };
  return refuse(refusals[reason]);
}

/** Refuses a slug that is not lowercase letters, digits and inner hyphens, at most 64 characters. @internal */
export function assertClientSlug(slug: string): void {
  if (!isClientSlug(slug)) refuseClientSlug(slug);
}

/** Refuses a URI list that is empty when `required` or breaks a client URI limit. @internal */
export function assertClientUris(flag: string, uris: readonly string[], required: boolean): void {
  const checked = checkClientUris(uris, required);
  if (!checked.ok) refuseClientUris(flag, uris, checked.error);
}

/** Refuses a display name that is empty or longer than `CLIENT_NAME_MAX` characters. @internal */
export function assertClientName(name: string): void {
  const checked = checkClientName(name);
  if (!checked.ok) refuseClientName(checked.error);
}

/** Refuses an access policy and default role `checkClientAccess` refuses. @internal */
export function assertClientAccess(policy: string, defaultRole: string | undefined): void {
  const checked = checkClientAccess({ policy, defaultRole });
  if (!checked.ok) refuseClientAccess({ policy, defaultRole }, checked.error);
}

function readClientAccess(access: { policy: string; defaultRole: string | undefined }): AuthClientAccess {
  return access.policy === "open" && access.defaultRole !== undefined ? { policy: "open", defaultRole: access.defaultRole } : { policy: "invite" };
}

/** The client as `forge auth client` reports it, holding no secret and no hash of one. @internal */
export function reportClient(client: AuthClient): ClientReport {
  return {
    id: client.id,
    slug: client.slug,
    name: client.name,
    redirectUris: client.redirectUris,
    postLogoutUris: client.postLogoutUris,
    disabled: client.disabledAt !== null,
    previousSecretValid: client.previousSecretHash !== null,
    access: client.access,
  };
}

/** A store failure's message with its cause's, which names what D1 refused. @internal */
export function describeStoreFailure(error: Error): string {
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

async function findClient(store: AuthClientStore, slug: string, run: DbRunContext): Promise<AuthClient> {
  const found = await store.findBySlug(slug);
  if (!found.ok) return external(`reading client ${slug} from ${describeDbLocation(run)} failed: ${describeStoreFailure(found.error)}`);
  return found.data ?? refuse(`${describeDbLocation(run)} holds no client ${slug}; register it with \`forge auth client add ${slug}\``);
}

function assertMatched(matched: Result<boolean, Error>, what: string, run: DbRunContext): void {
  if (!matched.ok) external(`${what} on ${describeDbLocation(run)} failed: ${describeStoreFailure(matched.error)}`);
  if (!matched.data) external(`${what} on ${describeDbLocation(run)} matched no row; the client went while this ran`);
}

const CLIENT_URI_FLAGS = { redirectUris: "--redirect-uri", postLogoutUris: "--post-logout-uri" } as const;

function refuseRegistration(registration: ClientRegistration, refusal: ClientRegistrationRefusal): never {
  switch (refusal.field) {
    case "slug":
      return refuseClientSlug(registration.slug);
    case "name":
      return refuseClientName(refusal.reason);
    case "redirectUris":
    case "postLogoutUris":
      return refuseClientUris(CLIENT_URI_FLAGS[refusal.field], registration[refusal.field], refusal);
    case "access":
      return refuseClientAccess(registration, refusal.reason);
    case "id":
      return refuse(`--id ${JSON.stringify(registration.id)} is not a UUID such as 0190a5c2-7b1e-7c3d-8e4f-5a6b7c8d9e0f`);
    case "secret":
      return refuse(`the client secret piped in is not the unpadded base64url of ${CLIENT_SECRET_BYTES} bytes`);
  }
}

function assertRegistrable(registration: ClientRegistration, secret?: string): void {
  const checked = checkClientRegistration({ ...registration, secret });
  if (!checked.ok) refuseRegistration(registration, checked.error);
}

async function assertSlugFree(store: AuthClientStore, slug: string, run: DbRunContext): Promise<void> {
  const existing = await store.findBySlug(slug);
  if (!existing.ok) external(`reading client ${slug} from ${describeDbLocation(run)} failed: ${describeStoreFailure(existing.error)}`);
  if (existing.data !== null) {
    refuse(`${describeDbLocation(run)} already holds client ${slug} (${existing.data.id}); \`forge auth client rotate\` gives it a new secret`);
  }
}

function registerClient(
  store: AuthClientStore,
  registration: ClientRegistration,
  secretHash: Uint8Array<ArrayBuffer>,
  run: DbRunContext,
): Promise<AuthStoreResult<AuthClient>> {
  const { id, slug, name, redirectUris, postLogoutUris } = registration;
  return store.create(
    { ...(id === undefined ? {} : { id }), slug, name, redirectUris, postLogoutUris, secretHash, access: readClientAccess(registration) },
    { at: run.io.now().getTime(), adminId: null },
  );
}

function retryAdd(target: SecretsTarget | undefined, secretName: string): string {
  if (target === undefined) return "Run the same add again; it sets a new secret";
  return `The same add refuses while ${target.scriptName} holds ${secretName}: delete it there in the Cloudflare dashboard, then run the add again`;
}

/** Registers a client on the auth host's database and sets its fresh secret on the app, answering the client and the line the set printed. @internal */
export async function addClient(
  run: DbRunContext,
  registration: ClientRegistration,
  delivery: ClientSecretDelivery,
): Promise<{ client: ClientReport; delivered: string }> {
  assertRegistrable(registration);
  const target = await assertDeliverable(delivery, run);
  if (target !== undefined) await assertAppSecretUnset(target, delivery.secretName, run);
  const store = await openAuthClientStore(run);
  await assertSlugFree(store, registration.slug, run);
  const secret = generateClientSecret();
  const delivered = await deliverClientSecret(secret, delivery, run);
  const created = await registerClient(store, registration, await hashClientSecret(secret), run);
  if (!created.ok) {
    external(
      `${registration.slug}'s secret was set on the app but registering the client on ${describeDbLocation(run)} failed: ${describeStoreFailure(created.error)}. ${retryAdd(target, delivery.secretName)}`,
    );
  }
  return { client: reportClient(created.data), delivered };
}

/** Registers a client on the tests state under the id and secret given, delivering the secret nowhere. @internal */
export async function addTestsClient(run: DbRunContext, registration: ClientRegistration, secret: string): Promise<ClientReport> {
  assertRegistrable(registration, secret);
  const store = await openAuthClientStore(run);
  await assertSlugFree(store, registration.slug, run);
  const created = await registerClient(store, registration, await hashClientSecret(secret), run);
  if (!created.ok) external(`registering ${registration.slug} on ${describeDbLocation(run)} failed: ${describeStoreFailure(created.error)}`);
  return reportClient(created.data);
}

/** Admits an account, by email, to a client, by slug, in a role, or changes the role it holds. @internal */
export async function grantClientRole(run: DbRunContext, grant: ClientGrant): Promise<ClientGrant> {
  const { slug, email, role } = grant;
  assertClientSlug(slug);
  if (!isClientRole(role)) {
    refuse(
      `--role ${JSON.stringify(role)} is not a role: 1 to ${CLIENT_ROLE_MAX} lowercase letters, digits, dashes and underscores, starting with a letter`,
    );
  }
  const db = await openAuthHostDb(run);
  const client = await findClient(createAuthClientStore(db), slug, run);
  const found = await createUserStore(db).findByEmailKey(normalizeEmail(email));
  if (!found.ok) external(`reading ${email} from ${describeDbLocation(run)} failed: ${describeStoreFailure(found.error)}`);
  const user = found.data ?? refuse(`${describeDbLocation(run)} holds no account for ${email}; create it with \`forge auth user add\``);
  const put = await createAuthClientGrantStore(db).put({ userId: user.id, clientId: client.id }, role, {
    at: run.io.now().getTime(),
    adminId: null,
  });
  if (!put.ok) external(`granting ${email} ${role} on ${slug} on ${describeDbLocation(run)} failed: ${describeStoreFailure(put.error)}`);
  return { slug, email, role };
}

function assertUpdatable(update: ClientUpdate): void {
  const { slug, uris, policy, defaultRole } = update;
  assertClientSlug(slug);
  if (uris === undefined && policy === undefined) {
    refuse(`name --redirect-uri or --policy; \`forge auth client update ${slug}\` changes nothing without one`);
  }
  if (defaultRole !== undefined && policy === undefined) refuse("--default-role is granted only by an open client; pass it with --policy open");
  if (uris !== undefined) {
    assertClientUris("--redirect-uri", uris.redirectUris, true);
    assertClientUris("--post-logout-uri", uris.postLogoutUris, false);
  }
  if (policy !== undefined) assertClientAccess(policy, defaultRole);
}

async function setUpdatedAccess(
  store: AuthClientStore,
  client: AuthClient,
  access: AuthClientAccess,
  urisSet: boolean,
  run: DbRunContext,
): Promise<void> {
  const set = await store.setAccess(client.id, access, { at: run.io.now().getTime(), adminId: null });
  if (!urisSet) return assertMatched(set, `setting ${client.slug}'s access`, run);
  if (set.ok && set.data) return;
  const cause = set.ok ? "it matched no row, so the client went while this ran" : describeStoreFailure(set.error);
  external(`${client.slug}'s URIs were replaced on ${describeDbLocation(run)}, but setting its access failed: ${cause}. Run the same update again`);
}

function holdsUris(client: AuthClient, uris: AuthClientUris): boolean {
  return isSameUriList(client.redirectUris, uris.redirectUris) && isSameUriList(client.postLogoutUris, uris.postLogoutUris);
}

/** Replaces a client's URI lists, its access, or both, keeping its id and secret and writing neither part the client already holds. @internal */
export async function updateClient(run: DbRunContext, update: ClientUpdate): Promise<ClientReport> {
  assertUpdatable(update);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, update.slug, run);
  const { uris, policy } = update;
  const urisSet = uris !== undefined && !holdsUris(client, uris);
  if (urisSet)
    assertMatched(await store.setUris(client.id, uris, { at: run.io.now().getTime(), adminId: null }), `replacing ${update.slug}'s URIs`, run);
  const access = policy === undefined ? client.access : readClientAccess({ policy, defaultRole: update.defaultRole });
  if (!isSameClientAccess(client.access, access)) await setUpdatedAccess(store, client, access, urisSet, run);
  return reportClient({ ...client, ...(uris === undefined ? {} : uris), access });
}

/** Moves the client's current secret to the previous slot, stores a fresh one and sets it on the app; refused while a previous secret is still accepted. @internal */
export async function rotateClient(
  run: DbRunContext,
  slug: string,
  delivery: ClientSecretDelivery,
): Promise<{ client: ClientReport; delivered: string }> {
  assertClientSlug(slug);
  await assertDeliverable(delivery, run);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, slug, run);
  const secret = generateClientSecret();
  const rotated = await store.rotateSecret(client.id, await hashClientSecret(secret), { at: run.io.now().getTime(), adminId: null });
  if (rotated.ok && rotated.data === "previous-secret-live") {
    refuse(
      `${slug} still accepts its previous secret, and a rotation would discard it. Once every deployment of the app holds the current secret, run \`forge auth client rotate ${slug} --retire-previous\`, then rotate`,
    );
  }
  assertMatched(rotated.ok ? ok(rotated.data === "changed") : rotated, `rotating ${slug}'s secret`, run);
  try {
    const delivered = await deliverClientSecret(secret, delivery, run);
    return { client: reportClient({ ...client, previousSecretHash: client.secretHash }), delivered };
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return external(
      `${slug} was rotated on ${describeDbLocation(run)}, but its new secret was not set on the app: ${cause}\nThe app still signs in with its previous secret, which stays valid. Once the cause is fixed, run \`forge auth client rotate ${slug} --retire-previous\`, then rotate again; the app is refused between the two`,
    );
  }
}

/** Empties the client's previous secret slot. @internal */
export async function retirePreviousSecret(run: DbRunContext, slug: string): Promise<ClientReport> {
  assertClientSlug(slug);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, slug, run);
  if (client.previousSecretHash === null) refuse(`${slug} holds no previous secret; nothing to retire`);
  assertMatched(
    await store.retirePreviousSecret(client.id, { at: run.io.now().getTime(), adminId: null }),
    `retiring ${slug}'s previous secret`,
    run,
  );
  return reportClient({ ...client, previousSecretHash: null });
}

/** @internal */
export async function disableClient(run: DbRunContext, slug: string): Promise<ClientReport> {
  assertClientSlug(slug);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, slug, run);
  if (client.disabledAt !== null) return reportClient(client);
  const at = run.io.now().getTime();
  assertMatched(await store.setDisabled(client.id, true, { at, adminId: null }), `disabling ${slug}`, run);
  return reportClient({ ...client, disabledAt: at });
}
