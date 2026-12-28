import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { acceptsClientRole } from "../../clients/registration";
import { AuthStoreError } from "../../errors";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, uuidKey } from "../../stores/rows";
import type { ClientRow } from "../../stores/types";
import type { AuthStoreResult } from "../../types";
import type { AuthClient, AuthClientAccess, AuthClientEventAction, AuthClientStore, AuthClientWriteStamp } from "../types";
import { authClientEventStatement, runClientWrite } from "./events";

function readStringList(value: string): readonly string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) {
    throw new TypeError("client store: expected a list to read back as a JSON array of strings");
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

/** Whether `wanted` names the URIs or roles `held` does, in the same order. @internal */
export function isSameClientList(held: readonly string[], wanted: readonly string[]): boolean {
  return held.length === wanted.length && held.every((entry, index) => entry === wanted[index]);
}

/** Whether `wanted` is `held`'s policy and, for an open client, its default role. @internal */
export function isSameClientAccess(held: AuthClientAccess, wanted: AuthClientAccess): boolean {
  const [heldColumns, wantedColumns] = [accessColumns(held), accessColumns(wanted)];
  return heldColumns.access_policy === wantedColumns.access_policy && heldColumns.default_role === wantedColumns.default_role;
}

/** Reads an `auth_clients` row into an `AuthClient`. @internal */
export function readClient(row: ClientRow): AuthClient {
  return {
    id: convertBytesToUuid(blobBytes(row.id)),
    slug: row.slug,
    name: row.name,
    redirectUris: readStringList(row.redirect_uris),
    postLogoutUris: readStringList(row.post_logout_uris),
    secretHash: blobBytes(row.secret_hash),
    previousSecretHash: row.previous_secret_hash === null || row.previous_secret_hash === undefined ? null : blobBytes(row.previous_secret_hash),
    disabledAt: row.disabled_at,
    access: readAccess(row),
    roles: readStringList(row.roles),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Holds where the client `clientKey` names lists `role`, lists none, or does not exist. @internal */
export function clientAcceptsRole(clientKey: Uint8Array<ArrayBuffer>, role: string): SqlFragment {
  return sql`NOT EXISTS (SELECT 1 FROM auth_clients AS listing WHERE listing.id = ${clientKey} AND listing.roles <> '[]'
             AND NOT EXISTS (SELECT 1 FROM json_each(listing.roles) WHERE value = ${role}))`;
}

function heldRolesOutside(clientKey: Uint8Array<ArrayBuffer>, roles: string, at: number): SqlFragment {
  return sql`SELECT role FROM (SELECT role FROM auth_client_grants WHERE client_id = ${clientKey}
             UNION SELECT role FROM auth_client_invitations WHERE client_id = ${clientKey} AND expires_at > ${at}
             UNION SELECT default_role FROM auth_clients WHERE id = ${clientKey} AND default_role IS NOT NULL)
             WHERE role NOT IN (SELECT value FROM json_each(${roles}))`;
}

interface ClientWriteTarget {
  readonly clientId: string;
  readonly stamp: AuthClientWriteStamp;
  readonly action: AuthClientEventAction;
}

interface ClientChange {
  readonly set: SqlFragment;
  readonly differs: SqlFragment;
}

function changedClientEvent(clientKey: Uint8Array<ArrayBuffer>, adminKey: Uint8Array<ArrayBuffer> | null, target: ClientWriteTarget) {
  return authClientEventStatement({ clientKey, userKey: null, adminKey, action: target.action, at: target.stamp.at }, sql`changes() > 0`);
}

function clientUpdate(
  key: Uint8Array<ArrayBuffer>,
  adminKey: Uint8Array<ArrayBuffer> | null,
  target: ClientWriteTarget,
  { set, differs }: ClientChange,
  guard: SqlFragment,
): SqlFragment[] {
  return [
    sql`UPDATE auth_clients SET ${set}, updated_at = ${target.stamp.at} WHERE id = ${key} AND ${differs} AND ${guard}`,
    changedClientEvent(key, adminKey, target),
    sql`SELECT id FROM auth_clients WHERE id = ${key}`,
  ];
}

async function updateClient(
  db: D1Client,
  operation: string,
  target: ClientWriteTarget,
  change: ClientChange,
  sweep: (key: Uint8Array<ArrayBuffer>, guard: SqlFragment) => SqlFragment[] = () => [],
): Promise<AuthStoreResult<boolean>> {
  const key = uuidKey(target.clientId);
  if (!key) return ok(false);
  const outcome = await runClientWrite(db, operation, target.stamp, (adminKey, guard) => [
    ...clientUpdate(key, adminKey, target, change, guard),
    ...sweep(key, guard),
  ]);
  return outcome.ok ? ok((outcome.data[2]?.results.length ?? 0) > 0) : outcome;
}

/** Creates the `AuthClientStore` over a SQL database, recording each write's client event in the write's own batch. @public */
export function createAuthClientStore(db: D1Client): AuthClientStore {
  return {
    async create(input, stamp) {
      const { at } = stamp;
      const clientKey = input.id === undefined ? generateUuidv7Bytes() : uuidKey(input.id);
      const { access, roles = [] } = input;
      if (clientKey === null || (access.policy === "open" && !acceptsClientRole(roles, access.defaultRole))) {
        return err(new AuthStoreError("invalid", "clients.create"));
      }
      const row: ClientRow = {
        id: clientKey,
        slug: input.slug,
        name: input.name,
        redirect_uris: JSON.stringify(input.redirectUris),
        post_logout_uris: JSON.stringify(input.postLogoutUris),
        secret_hash: input.secretHash,
        previous_secret_hash: null,
        disabled_at: null,
        ...accessColumns(access),
        roles: JSON.stringify(roles),
        created_at: at,
        updated_at: at,
      };
      const outcome = await runClientWrite(db, "clients.create", stamp, (adminKey, guard) => [
        sql`INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, access_policy, default_role, roles, created_at, updated_at)
            SELECT ${clientKey}, ${row.slug}, ${row.name}, ${row.redirect_uris}, ${row.post_logout_uris}, ${row.secret_hash},
                   ${row.access_policy}, ${row.default_role}, ${row.roles}, ${at}, ${at} WHERE ${guard}`,
        authClientEventStatement({ clientKey, userKey: null, adminKey, action: "client-created", at }, guard),
      ]);
      return outcome.ok ? readRow("clients.create", () => readClient(row)) : outcome;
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
      const [redirectUris, postLogoutUris] = [JSON.stringify(uris.redirectUris), JSON.stringify(uris.postLogoutUris)];
      return updateClient(
        db,
        "clients.setUris",
        { clientId, stamp, action: "client-updated" },
        {
          set: sql`redirect_uris = ${redirectUris}, post_logout_uris = ${postLogoutUris}`,
          differs: sql`(redirect_uris != ${redirectUris} OR post_logout_uris != ${postLogoutUris})`,
        },
      );
    },

    async rotateSecret(clientId, secretHash, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok("not-found");
      const outcome = await runClientWrite(db, "clients.rotateSecret", stamp, (adminKey, guard) => [
        sql`UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ${secretHash}, updated_at = ${stamp.at}
            WHERE id = ${key} AND previous_secret_hash IS NULL AND ${guard}`,
        changedClientEvent(key, adminKey, { clientId, stamp, action: "secret-rotated" }),
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
      const found = await db.queryOne<{ id: unknown }>(sql`SELECT id FROM auth_clients WHERE id = ${key}`);
      return found.ok ? ok(found.data ? "previous-secret-live" : "not-found") : err(storeError("clients.rotateSecret", found.error));
    },

    retirePreviousSecret(clientId, stamp) {
      return updateClient(
        db,
        "clients.retirePreviousSecret",
        { clientId, stamp, action: "secret-retired" },
        { set: sql`previous_secret_hash = NULL`, differs: sql`previous_secret_hash IS NOT NULL` },
      );
    },

    setDisabled(clientId, disabled, stamp) {
      const operation = "clients.setDisabled";
      if (!disabled) {
        const enabling = { set: sql`disabled_at = NULL`, differs: sql`disabled_at IS NOT NULL` };
        return updateClient(db, operation, { clientId, stamp, action: "client-enabled" }, enabling);
      }
      return updateClient(
        db,
        operation,
        { clientId, stamp, action: "client-disabled" },
        { set: sql`disabled_at = ${stamp.at}`, differs: sql`disabled_at IS NULL` },
        (key, guard) => [sql`DELETE FROM auth_client_sessions WHERE client_id = ${key} AND ${guard}`],
      );
    },

    async setAccess(clientId, access, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok("not-found");
      const columns = accessColumns(access);
      const accepted = columns.default_role === null ? sql`1` : clientAcceptsRole(key, columns.default_role);
      const change = {
        set: sql`access_policy = ${columns.access_policy}, default_role = ${columns.default_role}`,
        differs: sql`(access_policy != ${columns.access_policy} OR default_role IS NOT ${columns.default_role}) AND ${accepted}`,
      };
      const outcome = await runClientWrite(db, "clients.setAccess", stamp, (adminKey, guard) => [
        ...clientUpdate(key, adminKey, { clientId, stamp, action: "client-access-changed" }, change, guard),
        sql`SELECT ${accepted} AS accepted`,
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[2]?.results.length ?? 0) === 0) return ok("not-found");
      return ok((outcome.data[3]?.results[0] as { accepted?: number } | undefined)?.accepted === 1 ? "written" : "role-unlisted");
    },

    async setRoles(clientId, roles, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok({ status: "not-found" });
      const listed = JSON.stringify(roles);
      const leftOut = roles.length === 0 ? sql`SELECT NULL AS role WHERE 0` : heldRolesOutside(key, listed, stamp.at);
      const change = { set: sql`roles = ${listed}`, differs: sql`roles != ${listed} AND NOT EXISTS (${leftOut})` };
      const outcome = await runClientWrite(db, "clients.setRoles", stamp, (adminKey, guard) => [
        ...clientUpdate(key, adminKey, { clientId, stamp, action: "client-roles-changed" }, change, guard),
        leftOut,
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[2]?.results.length ?? 0) === 0) return ok({ status: "not-found" });
      const inUse = ((outcome.data[3]?.results ?? []) as { role: string }[]).map((row) => row.role).sort();
      return ok(inUse.length === 0 ? { status: "written" } : { status: "roles-in-use", inUse });
    },
  };
}
