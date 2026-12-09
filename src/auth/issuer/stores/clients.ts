import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, uuidKey } from "../../stores/rows";
import type { ClientRow } from "../../stores/types";
import type { AuthClient, AuthClientStore } from "../types";

function readUriList(value: string): readonly string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((uri) => typeof uri === "string")) {
    throw new TypeError("client store: expected a URI list to read back as a JSON array of strings");
  }
  return parsed as string[];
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function updateClient(db: D1Client, operation: string, clientId: string, change: SqlFragment) {
  const key = uuidKey(clientId);
  if (!key) return ok(false);
  const outcome = await db.execute(sql`UPDATE auth_clients SET ${change} WHERE id = ${key}`);
  return outcome.ok ? ok(outcome.data.rowsWritten > 0) : err(storeError(operation, outcome.error));
}

/** Creates the `AuthClientStore` over a SQL database. @public */
export function createAuthClientStore(db: D1Client): AuthClientStore {
  return {
    async create(input, at) {
      const row: ClientRow = {
        id: generateUuidv7Bytes(),
        slug: input.slug,
        name: input.name,
        redirect_uris: JSON.stringify(input.redirectUris),
        post_logout_uris: JSON.stringify(input.postLogoutUris),
        secret_hash: input.secretHash,
        previous_secret_hash: null,
        disabled_at: null,
        created_at: at,
        updated_at: at,
      };
      const outcome = await db.execute(
        sql`INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, created_at, updated_at)
            VALUES (${row.id}, ${row.slug}, ${row.name}, ${row.redirect_uris}, ${row.post_logout_uris}, ${row.secret_hash}, ${at}, ${at})`,
      );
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

    setUris(clientId, uris, at) {
      return updateClient(
        db,
        "clients.setUris",
        clientId,
        sql`redirect_uris = ${JSON.stringify(uris.redirectUris)}, post_logout_uris = ${JSON.stringify(uris.postLogoutUris)}, updated_at = ${at}`,
      );
    },

    async rotateSecret(clientId, secretHash, at) {
      const key = uuidKey(clientId);
      if (!key) return ok("not-found");
      const outcome = await db.execute(
        sql`UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ${secretHash}, updated_at = ${at}
            WHERE id = ${key} AND previous_secret_hash IS NULL`,
      );
      if (!outcome.ok) return err(storeError("clients.rotateSecret", outcome.error));
      if (outcome.data.rowsWritten > 0) return ok("changed");
      const found = await db.queryOne<{ id: unknown }>(sql`SELECT id FROM auth_clients WHERE id = ${key}`);
      return found.ok ? ok(found.data ? "previous-secret-live" : "not-found") : err(storeError("clients.rotateSecret", found.error));
    },

    retirePreviousSecret(clientId, at) {
      return updateClient(db, "clients.retirePreviousSecret", clientId, sql`previous_secret_hash = NULL, updated_at = ${at}`);
    },

    async setDisabled(clientId, disabled, at) {
      if (!disabled) return updateClient(db, "clients.setDisabled", clientId, sql`disabled_at = NULL, updated_at = ${at}`);
      const key = uuidKey(clientId);
      if (!key) return ok(false);
      const outcome = await db.batch([
        sql`UPDATE auth_clients SET disabled_at = ${at}, updated_at = ${at} WHERE id = ${key}`,
        sql`DELETE FROM auth_client_sessions WHERE client_id = ${key}`,
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError("clients.setDisabled", outcome.error));
    },
  };
}
