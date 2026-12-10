import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { AuthStoreError } from "../../errors";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, unknownOwner, uuidKey } from "../../stores/rows";
import type { ClientRow } from "../../stores/types";
import type { AuthClient, AuthClientAccess, AuthClientEventAction, AuthClientStore, AuthClientWriteStamp } from "../types";
import { authClientEventStatement, stampAdminKey } from "./events";

function readUriList(value: string): readonly string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((uri) => typeof uri === "string")) {
    throw new TypeError("client store: expected a URI list to read back as a JSON array of strings");
  }
  return parsed as string[];
}

function readAccess(row: ClientRow): AuthClientAccess {
  if (row.access_policy === "invite") return { policy: "invite" };
  if (row.access_policy === "open" && row.default_role !== null) return { policy: "open", defaultRole: row.default_role };
  throw new TypeError("client store: expected an invite client, or an open client holding a default role");
}

function accessColumns(access: AuthClientAccess): Pick<ClientRow, "access_policy" | "default_role"> {
  return { access_policy: access.policy, default_role: access.policy === "open" ? access.defaultRole : null };
}

/** Whether `wanted` names the URIs `held` does, in the same order. @internal */
export function isSameUriList(held: readonly string[], wanted: readonly string[]): boolean {
  return held.length === wanted.length && held.every((uri, index) => uri === wanted[index]);
}

/** Whether `wanted` is `held`'s policy and, for an open client, its default role. @internal */
export function isSameClientAccess(held: AuthClientAccess, wanted: AuthClientAccess): boolean {
  const [heldColumns, wantedColumns] = [accessColumns(held), accessColumns(wanted)];
  return heldColumns.access_policy === wantedColumns.access_policy && heldColumns.default_role === wantedColumns.default_role;
}

function readClient(row: ClientRow): AuthClient {
  return {
    id: convertBytesToUuid(blobBytes(row.id)),
    slug: row.slug,
    name: row.name,
    redirectUris: readUriList(row.redirect_uris),
    postLogoutUris: readUriList(row.post_logout_uris),
    secretHash: blobBytes(row.secret_hash),
    previousSecretHash: row.previous_secret_hash === null || row.previous_secret_hash === undefined ? null : blobBytes(row.previous_secret_hash),
    disabledAt: row.disabled_at,
    access: readAccess(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface ClientWriteTarget {
  readonly clientId: string;
  readonly stamp: AuthClientWriteStamp;
  readonly action: AuthClientEventAction;
}

function changedClientEvent(clientKey: Uint8Array<ArrayBuffer>, adminKey: Uint8Array<ArrayBuffer> | null, target: ClientWriteTarget) {
  return authClientEventStatement({ clientKey, userKey: null, adminKey, action: target.action, at: target.stamp.at }, sql`changes() > 0`);
}

async function updateClient(db: D1Client, operation: string, target: ClientWriteTarget, change: SqlFragment) {
  const key = uuidKey(target.clientId);
  const adminKey = stampAdminKey(target.stamp);
  if (!key || adminKey === undefined) return ok(false);
  const outcome = await db.batch([sql`UPDATE auth_clients SET ${change} WHERE id = ${key}`, changedClientEvent(key, adminKey, target)]);
  return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError(operation, outcome.error));
}

/** Creates the `AuthClientStore` over a SQL database, recording each write's client event in the write's own batch. @public */
export function createAuthClientStore(db: D1Client): AuthClientStore {
  return {
    async create(input, stamp) {
      const adminKey = stampAdminKey(stamp);
      if (adminKey === undefined) return err(unknownOwner("clients.create"));
      const { at } = stamp;
      const clientKey = input.id === undefined ? generateUuidv7Bytes() : uuidKey(input.id);
      if (clientKey === null) return err(new AuthStoreError("invalid", "clients.create"));
      const row: ClientRow = {
        id: clientKey,
        slug: input.slug,
        name: input.name,
        redirect_uris: JSON.stringify(input.redirectUris),
        post_logout_uris: JSON.stringify(input.postLogoutUris),
        secret_hash: input.secretHash,
        previous_secret_hash: null,
        disabled_at: null,
        ...accessColumns(input.access),
        created_at: at,
        updated_at: at,
      };
      const outcome = await db.batch([
        sql`INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, access_policy, default_role, created_at, updated_at)
            VALUES (${clientKey}, ${row.slug}, ${row.name}, ${row.redirect_uris}, ${row.post_logout_uris}, ${row.secret_hash},
                    ${row.access_policy}, ${row.default_role}, ${at}, ${at})`,
        authClientEventStatement({ clientKey, userKey: null, adminKey, action: "client-created", at }),
      ]);
      return outcome.ok ? readRow("clients.create", () => readClient(row)) : err(storeError("clients.create", outcome.error));
    },

    async findById(clientId) {
      const key = uuidKey(clientId);
      if (!key) return ok(null);
      const outcome = await db.queryOne<ClientRow>(sql`SELECT * FROM auth_clients WHERE id = ${key}`);
      return outcome.ok ? readMaybe("clients.findById", outcome.data, readClient) : err(storeError("clients.findById", outcome.error));
    },

    async findBySlug(slug) {
      const outcome = await db.queryOne<ClientRow>(sql`SELECT * FROM auth_clients WHERE slug = ${slug}`);
      return outcome.ok ? readMaybe("clients.findBySlug", outcome.data, readClient) : err(storeError("clients.findBySlug", outcome.error));
    },

    async list(page = {}) {
      const after = page.after === undefined ? sql`` : sql` WHERE slug > ${page.after}`;
      const outcome = await db.query<ClientRow>(sql`SELECT * FROM auth_clients${after} ORDER BY slug LIMIT ${pageLimit(page.limit)}`);
      return outcome.ok ? readRow("clients.list", () => outcome.data.map(readClient)) : err(storeError("clients.list", outcome.error));
    },

    setUris(clientId, uris, stamp) {
      return updateClient(
        db,
        "clients.setUris",
        { clientId, stamp, action: "client-updated" },
        sql`redirect_uris = ${JSON.stringify(uris.redirectUris)}, post_logout_uris = ${JSON.stringify(uris.postLogoutUris)}, updated_at = ${stamp.at}`,
      );
    },

    async rotateSecret(clientId, secretHash, stamp) {
      const key = uuidKey(clientId);
      const adminKey = stampAdminKey(stamp);
      if (!key || adminKey === undefined) return ok("not-found");
      const outcome = await db.batch([
        sql`UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ${secretHash}, updated_at = ${stamp.at}
            WHERE id = ${key} AND previous_secret_hash IS NULL`,
        changedClientEvent(key, adminKey, { clientId, stamp, action: "secret-rotated" }),
      ]);
      if (!outcome.ok) return err(storeError("clients.rotateSecret", outcome.error));
      if ((outcome.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
      const found = await db.queryOne<{ id: unknown }>(sql`SELECT id FROM auth_clients WHERE id = ${key}`);
      return found.ok ? ok(found.data ? "previous-secret-live" : "not-found") : err(storeError("clients.rotateSecret", found.error));
    },

    retirePreviousSecret(clientId, stamp) {
      return updateClient(
        db,
        "clients.retirePreviousSecret",
        { clientId, stamp, action: "secret-retired" },
        sql`previous_secret_hash = NULL, updated_at = ${stamp.at}`,
      );
    },

    async setDisabled(clientId, disabled, stamp) {
      const { at } = stamp;
      if (!disabled) {
        return updateClient(db, "clients.setDisabled", { clientId, stamp, action: "client-enabled" }, sql`disabled_at = NULL, updated_at = ${at}`);
      }
      const key = uuidKey(clientId);
      const adminKey = stampAdminKey(stamp);
      if (!key || adminKey === undefined) return ok(false);
      const outcome = await db.batch([
        sql`UPDATE auth_clients SET disabled_at = ${at}, updated_at = ${at} WHERE id = ${key}`,
        changedClientEvent(key, adminKey, { clientId, stamp, action: "client-disabled" }),
        sql`DELETE FROM auth_client_sessions WHERE client_id = ${key}`,
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError("clients.setDisabled", outcome.error));
    },

    setAccess(clientId, access, stamp) {
      const columns = accessColumns(access);
      return updateClient(
        db,
        "clients.setAccess",
        { clientId, stamp, action: "client-access-changed" },
        sql`access_policy = ${columns.access_policy}, default_role = ${columns.default_role}, updated_at = ${stamp.at}`,
      );
    },
  };
}
