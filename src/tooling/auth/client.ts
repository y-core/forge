import { CLIENT_NAME_MAX, CLIENT_URI_MAX, CLIENT_URIS_MAX, checkClientName, checkClientUris, isClientSlug } from "../../auth/clients/registration";
import { generateClientSecret, hashClientSecret } from "../../auth/clients/secret";
import type { AuthClient, AuthClientStore } from "../../auth/issuer/types";
import { ok } from "../../result/result";
import type { Result } from "../../result/types";
import { CliError } from "../cli/errors";
import type { DbRunContext } from "../db/types";
import { openAuthClientStore } from "./d1";
import { assertDeliverable, deliverClientSecret } from "./deliver";
import type { ClientRegistration, ClientReport, ClientSecretDelivery } from "./types";

/** The provided secret an app reads its client secret from, as `src/auth/relying/README.md` names it. @internal */
export const DEFAULT_CLIENT_SECRET_NAME = "AUTH_CLIENT_SECRET";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function external(message: string): never {
  throw new CliError("external", message);
}

/** Refuses a slug that is not lowercase letters, digits and inner hyphens, at most 64 characters. @internal */
export function assertClientSlug(slug: string): void {
  if (!isClientSlug(slug))
    refuse(`${JSON.stringify(slug)} is not a client slug: lowercase letters, digits and inner hyphens, at most 64 characters`);
}

/** Refuses a URI list that is empty when `required`, longer than `CLIENT_URIS_MAX`, repeats a URI, or holds one longer than `CLIENT_URI_MAX` or not absolute https without fragment or userinfo. @internal */
export function assertClientUris(flag: string, uris: readonly string[], required: boolean): void {
  const checked = checkClientUris(uris, required);
  if (checked.ok) return;
  const { reason, uri } = checked.error;
  const refusals: Record<typeof reason, string> = {
    missing: `name at least one ${flag}`,
    "too-many": `name at most ${CLIENT_URIS_MAX} ${flag}s; ${uris.length} were named`,
    "too-long": `${flag} ${uri} is longer than ${CLIENT_URI_MAX} characters`,
    "not-https": `${flag} ${uri} is not https; a dev origin is an https devbox host such as https://app.devbox.test:8443`,
    malformed: `${flag} ${uri} is not an absolute URI without a fragment or userinfo`,
    repeated: `${flag} ${uri} is named twice`,
  };
  refuse(refusals[reason]);
}

/** Refuses a display name that is empty or longer than `CLIENT_NAME_MAX` characters. @internal */
export function assertClientName(name: string): void {
  const checked = checkClientName(name);
  if (checked.ok) return;
  refuse(
    checked.error === "empty"
      ? "--name is empty; name the app as the access-denied view shows it"
      : `--name is longer than ${CLIENT_NAME_MAX} characters`,
  );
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
  };
}

/** A store failure's message with its cause's, which names what D1 refused. @internal */
export function describeStoreFailure(error: Error): string {
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

function where(run: DbRunContext): string {
  return `${run.home.database} (${run.config.target.place})`;
}

async function findClient(store: AuthClientStore, slug: string, run: DbRunContext): Promise<AuthClient> {
  const found = await store.findBySlug(slug);
  if (!found.ok) return external(`reading client ${slug} from ${where(run)} failed: ${describeStoreFailure(found.error)}`);
  return found.data ?? refuse(`${where(run)} holds no client ${slug}; register it with \`forge auth client add ${slug}\``);
}

function assertMatched(matched: Result<boolean, Error>, what: string, run: DbRunContext): void {
  if (!matched.ok) external(`${what} on ${where(run)} failed: ${describeStoreFailure(matched.error)}`);
  if (!matched.data) external(`${what} on ${where(run)} matched no row; the client went while this ran`);
}

/** Registers a client on the auth host's database and sets its fresh secret on the app, answering the client and the line the set printed. @internal */
export async function addClient(
  run: DbRunContext,
  registration: ClientRegistration,
  delivery: ClientSecretDelivery,
): Promise<{ client: ClientReport; delivered: string }> {
  assertClientSlug(registration.slug);
  assertClientName(registration.name);
  assertClientUris("--redirect-uri", registration.redirectUris, true);
  assertClientUris("--post-logout-uri", registration.postLogoutUris, false);
  await assertDeliverable(delivery, run);
  const store = await openAuthClientStore(run);
  const existing = await store.findBySlug(registration.slug);
  if (!existing.ok) external(`reading client ${registration.slug} from ${where(run)} failed: ${describeStoreFailure(existing.error)}`);
  if (existing.data !== null) {
    refuse(`${where(run)} already holds client ${registration.slug} (${existing.data.id}); \`forge auth client rotate\` gives it a new secret`);
  }
  const secret = generateClientSecret();
  const delivered = await deliverClientSecret(secret, delivery, run);
  const created = await store.create({ ...registration, secretHash: await hashClientSecret(secret) }, run.io.now().getTime());
  if (!created.ok) {
    external(
      `${registration.slug}'s secret was set on the app but registering the client on ${where(run)} failed: ${describeStoreFailure(created.error)}. Run the same add again; it sets a new secret`,
    );
  }
  return { client: reportClient(created.data), delivered };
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
  const rotated = await store.rotateSecret(client.id, await hashClientSecret(secret), run.io.now().getTime());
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
      `${slug} was rotated on ${where(run)}, but its new secret was not set on the app: ${cause}\nThe app still signs in with its previous secret, which stays valid. Once the cause is fixed, run \`forge auth client rotate ${slug} --retire-previous\`, then rotate again; the app is refused between the two`,
    );
  }
}

/** Empties the client's previous secret slot, so only the current secret is accepted. @internal */
export async function retirePreviousSecret(run: DbRunContext, slug: string): Promise<ClientReport> {
  assertClientSlug(slug);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, slug, run);
  if (client.previousSecretHash === null) refuse(`${slug} holds no previous secret; nothing to retire`);
  assertMatched(await store.retirePreviousSecret(client.id, run.io.now().getTime()), `retiring ${slug}'s previous secret`, run);
  return reportClient({ ...client, previousSecretHash: null });
}

/** Stamps the client disabled, so the auth host refuses it at `/authorize` and on the back channel. @internal */
export async function disableClient(run: DbRunContext, slug: string): Promise<ClientReport> {
  assertClientSlug(slug);
  const store = await openAuthClientStore(run);
  const client = await findClient(store, slug, run);
  if (client.disabledAt !== null) return reportClient(client);
  const at = run.io.now().getTime();
  assertMatched(await store.setDisabled(client.id, true, at), `disabling ${slug}`, run);
  return reportClient({ ...client, disabledAt: at });
}
