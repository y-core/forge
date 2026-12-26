// Generated from src/testing/auth-client.ts by `bun run gen:bundles` — do not edit.

// src/crypto/primitives/base64.ts
function bytesFromBinary(binary) {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function base64Encode(data) {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64urlEncode(data) {
  return base64Encode(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function base64urlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = padded.length % 4;
  return bytesFromBinary(atob(remainder ? padded + "=".repeat(4 - remainder) : padded));
}
function base64urlDecodeOrNull(str) {
  try {
    return base64urlDecode(str);
  } catch {
    return null;
  }
}
function base64urlDecodeCanonicalOrNull(str) {
  const bytes = base64urlDecodeOrNull(str);
  if (bytes === null) return null;
  return base64urlEncode(bytes) === str ? bytes : null;
}

// src/crypto/primitives/bytes.ts
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder();
function utf8Encode(s) {
  return textEncoder.encode(s);
}
function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

// src/crypto/primitives/digest.ts
async function sha256(data) {
  const bytes = typeof data === "string" ? utf8Encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

// src/result/result.ts
function ok(data) {
  return { ok: true, data };
}
function err(error) {
  return { ok: false, error };
}

// src/auth/clients/pkce.ts
var PKCE_VERIFIER_BYTES = 32;
function generatePkceVerifier() {
  return base64urlEncode(randomBytes(PKCE_VERIFIER_BYTES));
}
async function derivePkceChallenge(verifier) {
  return base64urlEncode(await sha256(verifier));
}

// src/validation/validation.ts
import * as v from "valibot";

// src/auth/config.ts
var AUTH_UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// src/validation/safe-check.ts
var vouchedMessages = /* @__PURE__ */ new WeakMap();
function createVouchedCheck(requirement, message) {
  const messages = vouchedMessages.get(requirement) ?? /* @__PURE__ */ new Set();
  messages.add(message);
  vouchedMessages.set(requirement, messages);
  return v.check(requirement, message);
}

// src/security/url.ts
var LOOPBACK_ALLOWANCE = "http://localhost and http://127.0.0.1 are allowed for local development";
var BaseUrlConfigSchema = v.pipe(
  v.string(),
  v.url(),
  createVouchedCheck((urlStr) => {
    try {
      return isHttpsOrLoopback(new URL(urlStr));
    } catch {
      return false;
    }
  }, `must use https: (${LOOPBACK_ALLOWANCE})`),
  v.transform((urlStr) => {
    const parsed = parseUrl(urlStr);
    return { ...parsed, allowedOrigins: deriveAllowedOrigins(parsed) };
  })
);
function deriveAllowedOrigins(parsed, options = {}) {
  const origins = [];
  const add = (origin) => {
    if (!origins.includes(origin)) origins.push(origin);
  };
  add(parsed.origin);
  if (options.includeWww && !parsed.hostname.startsWith("www.")) {
    add(parsed.origin.replace("://", "://www."));
  }
  return origins;
}
function isHttpsOrLoopback(url) {
  return url.protocol === "https:" || url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}
var SERIALIZED_HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/;
function isSerializedHttpsOrigin(source) {
  if (source.includes("*") || !URL.canParse(source)) return false;
  const url = new URL(source);
  return url.protocol === "https:" && url.origin === source && SERIALIZED_HOST.test(url.hostname);
}
function parseUrl(input) {
  const url = new URL(input);
  return { origin: url.origin, hostname: url.hostname, protocol: url.protocol };
}

// src/auth/clients/redirect.ts
var WRITTEN_HTTPS_URI = /^https:\/\/[^\s\p{Cc}\\@/?#]+(?:[/?][^\s\p{Cc}\\]*)?$/iu;
function parseRedirectUri(uri) {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}
function checkClientRedirectUri(uri) {
  const url = parseRedirectUri(uri);
  if (url === null || url.hash !== "" || uri.includes("#") || url.username !== "" || url.password !== "") return err("malformed");
  if (url.protocol !== "https:") return err("not-https");
  return WRITTEN_HTTPS_URI.test(uri) && isSerializedHttpsOrigin(url.origin) ? ok() : err("malformed");
}

// src/auth/clients/secret.ts
var CLIENT_SECRET_BYTES = 32;
function generateClientSecret() {
  return base64urlEncode(randomBytes(CLIENT_SECRET_BYTES));
}
function hashClientSecret(secret) {
  return sha256(secret);
}

// src/auth/clients/registration.ts
var CLIENT_SLUG_MAX = 64;
var CLIENT_SLUG_SHAPE = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,${CLIENT_SLUG_MAX - 2}}[a-z0-9])?$`);
var CLIENT_NAME_MAX = 100;
var CLIENT_URIS_MAX = 10;
var CLIENT_URI_MAX = 2048;
var CLIENT_ROLE_MAX = 32;
var CLIENT_ROLES_MAX = 20;
var CLIENT_ROLE_SHAPE = new RegExp(`^[a-z][a-z0-9_-]{0,${CLIENT_ROLE_MAX - 1}}$`);
var CLIENT_ACCESS_POLICIES = ["invite", "open"];
function isClientSlug(slug) {
  return CLIENT_SLUG_SHAPE.test(slug);
}
function isClientRole(role) {
  return CLIENT_ROLE_SHAPE.test(role);
}
function acceptsClientRole(roles, role) {
  return roles.length === 0 || roles.includes(role);
}
function isClientAccessPolicy(policy) {
  return CLIENT_ACCESS_POLICIES.some((known) => known === policy);
}
function checkClientName(name) {
  if (name.trim() === "") return err("empty");
  return name.length <= CLIENT_NAME_MAX ? ok() : err("too-long");
}
function checkClientUris(uris, required) {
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
function checkClientRoles(roles) {
  if (roles.length > CLIENT_ROLES_MAX) return err({ reason: "too-many", role: null });
  for (const [index, role] of roles.entries()) {
    if (!isClientRole(role)) return err({ reason: "malformed", role });
    if (roles.indexOf(role) !== index) return err({ reason: "repeated", role });
  }
  return ok();
}
function checkClientAccess(access, roles = []) {
  const { policy, defaultRole } = access;
  if (!isClientAccessPolicy(policy)) return err("unknown-policy");
  if (policy === "invite" && defaultRole !== void 0) return err("role-without-open");
  if (policy === "open" && defaultRole === void 0) return err("open-without-role");
  if (defaultRole === void 0) return ok();
  if (!isClientRole(defaultRole)) return err("malformed-role");
  return acceptsClientRole(roles, defaultRole) ? ok() : err("unlisted-role");
}
function checkClientRegistration(registration) {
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
  if (id !== void 0 && !AUTH_UUID_SHAPE.test(id)) return err({ field: "id" });
  if (secret === void 0) return ok();
  return base64urlDecodeCanonicalOrNull(secret)?.byteLength === CLIENT_SECRET_BYTES ? ok() : err({ field: "secret" });
}

// src/storage/db/sql.ts
var SQL_PLACEHOLDER = "?";
var sqlFragmentBrand = /* @__PURE__ */ Symbol("forge.storage.db.SqlFragment");
var minted = /* @__PURE__ */ new WeakSet();
function mintFragment(text, params) {
  const fragment = Object.defineProperty({ text, params: Object.freeze([...params]) }, sqlFragmentBrand, { value: true });
  minted.add(Object.freeze(fragment));
  return fragment;
}
function sql(strings, ...values) {
  let text = strings[0] ?? "";
  const params = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const next = strings[i + 1] ?? "";
    if (isSqlFragment(value)) {
      text += value.text + next;
      params.push(...value.params);
    } else {
      text += SQL_PLACEHOLDER + next;
      params.push(value);
    }
  }
  return mintFragment(text, params);
}
var ROWS_WRITTEN_GUARD = "SELECT CASE WHEN changes() = 0 THEN abs(-9223372036854775808) END";
var TRAILING_TERMINATOR = /[\s;]/;
function stripTrailingTerminators(text) {
  let end = text.length;
  while (end > 0 && TRAILING_TERMINATOR.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}
function isSqlFragment(x) {
  return typeof x === "object" && x !== null && minted.has(x);
}

// src/storage/db/uuid.ts
var VERSION_7 = 28672;
var VARIANT_CLEAR_MASK = 63;
var VARIANT_BITS = 128;
var COUNTER_MAX = 4095;
var COUNTER_SEED_MASK = 1023;
var MAX_UNIX_TS_MS = 281474976710655;
var BYTE_LENGTH = 16;
var HYPHEN_BEFORE_OCTET = /* @__PURE__ */ new Set([4, 6, 8, 10]);
var CANONICAL_UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
function randomCounterSeed() {
  const seed = crypto.getRandomValues(new Uint8Array(2));
  return new DataView(seed.buffer).getUint16(0) & COUNTER_SEED_MASK;
}
function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value);
}
function convertBytesToUuid(value) {
  const bytes = asBytes(value);
  if (bytes.byteLength !== BYTE_LENGTH) {
    throw new Error(`convertBytesToUuid: expected ${BYTE_LENGTH} bytes, received ${bytes.byteLength}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let out = "";
  for (let octet = 0; octet < BYTE_LENGTH; octet++) {
    if (HYPHEN_BEFORE_OCTET.has(octet)) out += "-";
    out += view.getUint8(octet).toString(16).padStart(2, "0");
  }
  return out;
}
function convertUuidToBytes(id) {
  if (!CANONICAL_UUID_RE.test(id)) {
    throw new Error(`convertUuidToBytes: expected a canonical 36-character UUID, received ${JSON.stringify(id)}`);
  }
  const hex = id.replace(/-/g, "");
  const bytes = new Uint8Array(BYTE_LENGTH);
  for (let octet = 0; octet < BYTE_LENGTH; octet++) {
    bytes[octet] = Number.parseInt(hex.slice(octet * 2, octet * 2 + 2), 16);
  }
  return bytes;
}
function createUuidv7Bytes(options) {
  const now = options?.now ?? Date.now;
  let lastMs = -1;
  let counter = 0;
  return () => {
    const wall = Math.floor(now());
    if (!Number.isFinite(wall) || wall < 0) {
      throw new Error(`generateUuidv7: clock returned an invalid Unix millisecond value: ${wall}`);
    }
    let timestamp;
    if (wall > lastMs) {
      timestamp = wall;
      counter = randomCounterSeed();
    } else {
      timestamp = lastMs;
      counter += 1;
      if (counter > COUNTER_MAX) {
        timestamp = lastMs + 1;
        counter = randomCounterSeed();
      }
    }
    if (timestamp > MAX_UNIX_TS_MS) {
      throw new Error(`generateUuidv7: timestamp ${timestamp} exceeds the 48-bit unix_ts_ms field`);
    }
    lastMs = timestamp;
    const bytes = new Uint8Array(BYTE_LENGTH);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, Math.floor(timestamp / 4294967296));
    view.setUint32(2, timestamp >>> 0);
    view.setUint16(6, VERSION_7 | counter);
    crypto.getRandomValues(bytes.subarray(8));
    view.setUint8(8, view.getUint8(8) & VARIANT_CLEAR_MASK | VARIANT_BITS);
    return bytes;
  };
}
var defaultGenerator = createUuidv7Bytes();
function generateUuidv7Bytes() {
  return defaultGenerator();
}

// src/auth/errors.ts
var AuthStoreError = class extends Error {
  code;
  operation;
  constraint;
  constructor(code, operation, options) {
    super(`auth store ${code} during "${operation}"`, options?.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "AuthStoreError";
    this.code = code;
    this.operation = operation;
    this.constraint = options?.constraint;
  }
};

// src/storage/db/failure.ts
var D1Failure = class extends Error {
  name = "D1Failure";
  kind;
  constraint;
  attempts;
  constructor(kind, message, options = {}) {
    super(message, { cause: options.cause });
    this.kind = kind;
    this.constraint = options.constraint;
    this.attempts = options.attempts ?? 1;
  }
};
var CONSTRAINTS = [
  // D1 ends each name at the colon before `SQLITE_CONSTRAINT`, so the colon has to end the capture.
  ["unique", /UNIQUE constraint failed:\s*([^\s:)]+)/i],
  ["not-null", /NOT NULL constraint failed:\s*([^\s:)]+)/i],
  ["check", /CHECK constraint failed:\s*(.+?)(?::\s*SQLITE_\w+|$)/i],
  ["foreign-key", /FOREIGN KEY constraint failed/i]
];
var KINDS = [
  ["timeout", /exceeded timeout/i],
  ["overloaded", /\boverloaded\b/i],
  [
    "limit",
    /memory limit|CPU time limit|statement too long|SQLITE_TOOBIG|too many SQL variables|too many terms in compound SELECT|too many columns|Exceeded maximum DB size|account storage limit|free tier daily row/i
  ],
  [
    "transient",
    /Network connection lost|storage caused object to be reset|reset because its code was updated|Replica disconnected from primary|transient issue on remote node|client disconnected/i
  ]
];
var GUARD_OVERFLOW = /integer overflow/i;
function classifyD1Error(thrown, options = {}) {
  if (thrown instanceof D1Failure) return thrown;
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  const base = { cause: thrown, ...options.attempts === void 0 ? {} : { attempts: options.attempts } };
  if (options.guarded === true && GUARD_OVERFLOW.test(message)) {
    return new D1Failure("guard", "a guarded statement in this batch wrote no row, so the batch was rolled back", base);
  }
  for (const [rule, pattern] of CONSTRAINTS) {
    const match = pattern.exec(message);
    if (match !== null) return new D1Failure("constraint", message, { ...base, constraint: { rule, name: match[1]?.trim() ?? null } });
  }
  for (const [kind, pattern] of KINDS) if (pattern.test(message)) return new D1Failure(kind, message, base);
  return new D1Failure("unavailable", message, base);
}

// src/auth/stores/rows.ts
var DEFAULT_PAGE_LIMIT = 50;
var MAX_PAGE_LIMIT = 200;
function pageLimit(limit) {
  if (limit === void 0 || !Number.isFinite(limit)) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(limit)));
}
function blobBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return new Uint8Array(value);
  throw new TypeError("auth store: expected a BLOB column to read back as bytes");
}
function uuidKey(id) {
  try {
    return convertUuidToBytes(id);
  } catch {
    return null;
  }
}
function readRow(operation, read) {
  try {
    return ok(read());
  } catch (cause) {
    return err(new AuthStoreError("unavailable", operation, { cause }));
  }
}
function readMaybe(operation, row, read) {
  return row === null || row === void 0 ? ok(null) : readRow(operation, () => read(row));
}
function storeError(operation, cause) {
  const constraint = classifyD1Error(cause).constraint;
  if (constraint?.rule === "unique" && constraint.name !== null) {
    return new AuthStoreError("conflict", operation, { constraint: constraint.name, cause });
  }
  if (constraint?.rule === "check") return new AuthStoreError("invalid", operation, { cause });
  if (constraint?.rule === "foreign-key") return new AuthStoreError("reference", operation, { cause });
  return new AuthStoreError("unavailable", operation, { cause });
}
var notLastAdmin = sql`(is_admin = 0 OR deactivated_at IS NOT NULL OR (SELECT COUNT(*) FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL) > 1)`;
function actingAdmin(adminKey) {
  return sql`EXISTS (SELECT 1 FROM auth_users AS acting WHERE acting.id = ${adminKey} AND acting.is_admin = 1 AND acting.deactivated_at IS NULL)`;
}
var noAdminYet = sql`NOT EXISTS (SELECT 1 FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL)`;

// src/auth/issuer/stores/events.ts
async function runClientWrite(db, operation, stamp, build) {
  if (stamp.adminId === null) {
    const outcome2 = await db.batch(build(null, sql`1`));
    return outcome2.ok ? ok(outcome2.data) : err(storeError(operation, outcome2.error));
  }
  const adminKey = uuidKey(stamp.adminId);
  if (adminKey === null) return err(new AuthStoreError("forbidden", operation));
  const acting = actingAdmin(adminKey);
  const outcome = await db.batch([...build(adminKey, acting), sql`SELECT ${acting} AS acting`]);
  if (!outcome.ok) return err(storeError(operation, outcome.error));
  return outcome.data.at(-1)?.results[0]?.acting === 1 ? ok(outcome.data) : err(new AuthStoreError("forbidden", operation));
}
function authClientEventStatement(event, guard = sql`1`) {
  return sql`INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at)
             SELECT ${generateUuidv7Bytes()}, ${event.clientKey}, ${event.userKey}, ${event.adminKey}, ${event.action}, ${event.at}
             WHERE ${guard}`;
}

// src/auth/issuer/stores/clients.ts
function readStringList(value) {
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) {
    throw new TypeError("client store: expected a list to read back as a JSON array of strings");
  }
  return parsed;
}
function readAccess(row) {
  if (row.access_policy === "invite") return { policy: "invite" };
  if (row.access_policy === "open" && row.default_role !== null) return { policy: "open", defaultRole: row.default_role };
  throw new TypeError("client store: expected an invite client, or an open client holding a default role");
}
function accessColumns(access) {
  return { access_policy: access.policy, default_role: access.policy === "open" ? access.defaultRole : null };
}
function readClient(row) {
  return {
    id: convertBytesToUuid(blobBytes(row.id)),
    slug: row.slug,
    name: row.name,
    redirectUris: readStringList(row.redirect_uris),
    postLogoutUris: readStringList(row.post_logout_uris),
    secretHash: blobBytes(row.secret_hash),
    previousSecretHash: row.previous_secret_hash === null || row.previous_secret_hash === void 0 ? null : blobBytes(row.previous_secret_hash),
    disabledAt: row.disabled_at,
    access: readAccess(row),
    roles: readStringList(row.roles),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
function clientAcceptsRole(clientKey, role) {
  return sql`NOT EXISTS (SELECT 1 FROM auth_clients AS listing WHERE listing.id = ${clientKey} AND listing.roles <> '[]'
             AND NOT EXISTS (SELECT 1 FROM json_each(listing.roles) WHERE value = ${role}))`;
}
function heldRolesOutside(clientKey, roles, at) {
  return sql`SELECT role FROM (SELECT role FROM auth_client_grants WHERE client_id = ${clientKey}
             UNION SELECT role FROM auth_client_invitations WHERE client_id = ${clientKey} AND expires_at > ${at}
             UNION SELECT default_role FROM auth_clients WHERE id = ${clientKey} AND default_role IS NOT NULL)
             WHERE role NOT IN (SELECT value FROM json_each(${roles}))`;
}
function changedClientEvent(clientKey, adminKey, target) {
  return authClientEventStatement({ clientKey, userKey: null, adminKey, action: target.action, at: target.stamp.at }, sql`changes() > 0`);
}
function clientUpdate(key, adminKey, target, { set, differs }, guard) {
  return [
    sql`UPDATE auth_clients SET ${set}, updated_at = ${target.stamp.at} WHERE id = ${key} AND ${differs} AND ${guard}`,
    changedClientEvent(key, adminKey, target),
    sql`SELECT id FROM auth_clients WHERE id = ${key}`
  ];
}
async function updateClient(db, operation, target, change, sweep = () => []) {
  const key = uuidKey(target.clientId);
  if (!key) return ok(false);
  const outcome = await runClientWrite(db, operation, target.stamp, (adminKey, guard) => [
    ...clientUpdate(key, adminKey, target, change, guard),
    ...sweep(key, guard)
  ]);
  return outcome.ok ? ok((outcome.data[2]?.results.length ?? 0) > 0) : outcome;
}
function createAuthClientStore(db) {
  return {
    async create(input, stamp) {
      const { at } = stamp;
      const clientKey = input.id === void 0 ? generateUuidv7Bytes() : uuidKey(input.id);
      const { access, roles = [] } = input;
      if (clientKey === null || access.policy === "open" && !acceptsClientRole(roles, access.defaultRole)) {
        return err(new AuthStoreError("invalid", "clients.create"));
      }
      const row = {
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
        updated_at: at
      };
      const outcome = await runClientWrite(db, "clients.create", stamp, (adminKey, guard) => [
        sql`INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, access_policy, default_role, roles, created_at, updated_at)
            SELECT ${clientKey}, ${row.slug}, ${row.name}, ${row.redirect_uris}, ${row.post_logout_uris}, ${row.secret_hash},
                   ${row.access_policy}, ${row.default_role}, ${row.roles}, ${at}, ${at} WHERE ${guard}`,
        authClientEventStatement({ clientKey, userKey: null, adminKey, action: "client-created", at }, guard)
      ]);
      return outcome.ok ? readRow("clients.create", () => readClient(row)) : outcome;
    },
    async findById(clientId) {
      const key = uuidKey(clientId);
      if (!key) return ok(null);
      const outcome = await db.queryOne(sql`SELECT * FROM auth_clients WHERE id = ${key}`);
      return outcome.ok ? readMaybe("clients.findById", outcome.data, readClient) : err(storeError("clients.findById", outcome.error));
    },
    async findBySlug(slug) {
      const outcome = await db.queryOne(sql`SELECT * FROM auth_clients WHERE slug = ${slug}`);
      return outcome.ok ? readMaybe("clients.findBySlug", outcome.data, readClient) : err(storeError("clients.findBySlug", outcome.error));
    },
    async list(page = {}) {
      const after = page.after === void 0 ? sql`` : sql` WHERE slug > ${page.after}`;
      const outcome = await db.query(sql`SELECT * FROM auth_clients${after} ORDER BY slug LIMIT ${pageLimit(page.limit)}`);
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
          differs: sql`(redirect_uris != ${redirectUris} OR post_logout_uris != ${postLogoutUris})`
        }
      );
    },
    async rotateSecret(clientId, secretHash, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok("not-found");
      const outcome = await runClientWrite(db, "clients.rotateSecret", stamp, (adminKey, guard) => [
        sql`UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ${secretHash}, updated_at = ${stamp.at}
            WHERE id = ${key} AND previous_secret_hash IS NULL AND ${guard}`,
        changedClientEvent(key, adminKey, { clientId, stamp, action: "secret-rotated" })
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
      const found = await db.queryOne(sql`SELECT id FROM auth_clients WHERE id = ${key}`);
      return found.ok ? ok(found.data ? "previous-secret-live" : "not-found") : err(storeError("clients.rotateSecret", found.error));
    },
    retirePreviousSecret(clientId, stamp) {
      return updateClient(
        db,
        "clients.retirePreviousSecret",
        { clientId, stamp, action: "secret-retired" },
        { set: sql`previous_secret_hash = NULL`, differs: sql`previous_secret_hash IS NOT NULL` }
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
        (key, guard) => [sql`DELETE FROM auth_client_sessions WHERE client_id = ${key} AND ${guard}`]
      );
    },
    async setAccess(clientId, access, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok("not-found");
      const columns = accessColumns(access);
      const accepted = columns.default_role === null ? sql`1` : clientAcceptsRole(key, columns.default_role);
      const change = {
        set: sql`access_policy = ${columns.access_policy}, default_role = ${columns.default_role}`,
        differs: sql`(access_policy != ${columns.access_policy} OR default_role IS NOT ${columns.default_role}) AND ${accepted}`
      };
      const outcome = await runClientWrite(db, "clients.setAccess", stamp, (adminKey, guard) => [
        ...clientUpdate(key, adminKey, { clientId, stamp, action: "client-access-changed" }, change, guard),
        sql`SELECT ${accepted} AS accepted`
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[2]?.results.length ?? 0) === 0) return ok("not-found");
      return ok(outcome.data[3]?.results[0]?.accepted === 1 ? "written" : "role-unlisted");
    },
    async setRoles(clientId, roles, stamp) {
      const key = uuidKey(clientId);
      if (!key) return ok({ status: "not-found" });
      const listed = JSON.stringify(roles);
      const leftOut = roles.length === 0 ? sql`SELECT NULL AS role WHERE 0` : heldRolesOutside(key, listed, stamp.at);
      const change = { set: sql`roles = ${listed}`, differs: sql`roles != ${listed} AND NOT EXISTS (${leftOut})` };
      const outcome = await runClientWrite(db, "clients.setRoles", stamp, (adminKey, guard) => [
        ...clientUpdate(key, adminKey, { clientId, stamp, action: "client-roles-changed" }, change, guard),
        leftOut
      ]);
      if (!outcome.ok) return outcome;
      if ((outcome.data[2]?.results.length ?? 0) === 0) return ok({ status: "not-found" });
      const inUse = (outcome.data[3]?.results ?? []).map((row) => row.role).sort();
      return ok(inUse.length === 0 ? { status: "written" } : { status: "roles-in-use", inUse });
    }
  };
}

// src/logging/log-key.ts
var SEGMENT_BOUNDARY = /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;
function normalizeLogKey(key) {
  return key.toLowerCase().replaceAll("_", "").replaceAll("-", "");
}
var ACRONYM_BEFORE_LOWER = /(?<!\p{Lu})\p{Lu}{2,}(?=\p{Ll})/gu;
function logKeySegments(key) {
  const segments = new Set(
    key.split(SEGMENT_BOUNDARY).filter((segment) => segment !== "").map((segment) => segment.toLowerCase())
  );
  for (const [run] of key.matchAll(ACRONYM_BEFORE_LOWER)) segments.add(run.toLowerCase());
  return [...segments];
}

// src/logging/log-value.ts
var URL_KEY_SEGMENTS = /* @__PURE__ */ new Set(["url", "uri", "href", "link", "location", "referer", "referrer", "returnto"]);
var RELATIVE_BASE = "http://log.invalid";
var RELATIVE_BASE_HOST = "log.invalid";
function isUrlKey(key) {
  const segments = logKeySegments(key);
  if (segments.some((segment, index) => segment === "return" && segments[index + 1] === "to")) return true;
  return segments.some((segment) => URL_KEY_SEGMENTS.has(segment) || segment.endsWith("s") && URL_KEY_SEGMENTS.has(segment.slice(0, -1)));
}
function logSafeUrl(url) {
  return `${url.origin === "null" ? url.protocol : url.origin}${url.pathname}`;
}
function cutUnparsed(value) {
  return (value.split(/[?#]/, 1)[0] ?? "").replace(/^([^/\\]*[/\\]{2})[^/\\]*@/, "$1");
}
function hasDroppableParts(url) {
  return url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "";
}
function narrowRelative(value) {
  if (!URL.canParse(value, RELATIVE_BASE)) return cutUnparsed(value);
  const url = new URL(value, RELATIVE_BASE);
  if (!hasDroppableParts(url)) return value;
  return url.host === RELATIVE_BASE_HOST ? url.pathname : `//${url.host}${url.pathname}`;
}
function isRelativeReference(value) {
  for (const char of value) if (char > " ") return char === "/" || char === "\\";
  return false;
}
function narrowUrlString(value) {
  if (isRelativeReference(value)) return narrowRelative(value);
  if (!URL.canParse(value)) return cutUnparsed(value);
  const url = new URL(value);
  return hasDroppableParts(url) ? logSafeUrl(url) : value;
}
function logSafeUrlString(key, value) {
  return isUrlKey(key) ? narrowUrlString(value) : value;
}
function narrowUrlItems(items) {
  return items.map((item) => {
    if (typeof item === "string") return narrowUrlString(item);
    if (item instanceof URL) return logSafeUrl(item);
    return Array.isArray(item) ? narrowUrlItems(item) : item;
  });
}
function resolveToJson(item, index) {
  const toJson = item instanceof URL ? void 0 : item?.toJSON;
  const resolved = typeof toJson === "function" ? toJson.call(item, String(index)) : item;
  return Array.isArray(resolved) ? resolved.map(resolveToJson) : resolved;
}
function logReplacer(key, value) {
  const held = this?.[key];
  if (held instanceof URL) return logSafeUrl(held);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value) && isUrlKey(key)) return narrowUrlItems(value.map(resolveToJson));
  return typeof value === "string" ? logSafeUrlString(key, value) : value;
}

// src/logging/types.ts
var LEVEL_ORDER = { debug: 0, info: 1, warn: 2, error: 3 };
function isLevelAtLeast(level, min) {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[min];
}

// src/logging/channels.ts
function createConsoleChannel() {
  return {
    write(record) {
      const { data, ...rest } = record;
      console.log(JSON.stringify({ ...data, ...rest }, logReplacer));
    }
  };
}

// src/logging/log-clone.ts
var CIRCULAR_MARKER = "[circular]";
var LOG_REDACTED = "[redacted]";
var LOG_REDACTION_FAILED = "redactionFailed";
function cloneLogValue(value, decide) {
  const openPath = /* @__PURE__ */ new WeakSet();
  function walk(input) {
    if (typeof input === "bigint") return input.toString();
    if (input === null || typeof input !== "object") return input;
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
    if (input instanceof URL) return logSafeUrl(input);
    if (openPath.has(input)) return CIRCULAR_MARKER;
    openPath.add(input);
    try {
      const toJson = input.toJSON;
      if (typeof toJson === "function") return walk(toJson.call(input));
      if (Array.isArray(input)) return input.map((item) => walk(item));
      if (input instanceof Map) return { type: "Map", entries: [...input].flatMap(entry) };
      if (input instanceof Set) return { type: "Set", values: [...input].map((item) => walk(item)) };
      return Object.fromEntries(
        Object.entries(input).flatMap(([key, val]) => {
          const verdict2 = decide(key);
          if (verdict2 === "remove") return [];
          return [[key, verdict2 === "mask" ? LOG_REDACTED : field(key, val)]];
        })
      );
    } finally {
      openPath.delete(input);
    }
  }
  function entry([key, val]) {
    if (typeof key !== "string") return [[walk(key), walk(val)]];
    const verdict2 = decide(key);
    if (verdict2 === "remove") return [];
    return [[key, verdict2 === "mask" ? LOG_REDACTED : field(key, val)]];
  }
  function field(key, input) {
    const walked = walk(input);
    if (Array.isArray(walked) && isUrlKey(key)) return narrowUrlItems(walked);
    return typeof walked === "string" ? logSafeUrlString(key, walked) : walked;
  }
  return walk(value);
}

// src/logging/redact.ts
var BUILT_IN_STEMS = [
  "email",
  "displayname",
  "username",
  "firstname",
  "lastname",
  "givenname",
  "familyname",
  "fullname",
  "nickname",
  "password",
  "passwd",
  "passphrase",
  "passcode",
  "pass",
  "pwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "signingkey",
  "encryptionkey",
  "masterkey",
  "credential",
  "signature",
  "hmac",
  "otp",
  "body",
  "payload",
  "formdata",
  "authorization",
  "bearer",
  "cookie",
  "session",
  "sessid",
  "csrf",
  "recoverycode",
  "assertion",
  "clientdatajson",
  "codeverifier",
  "sid",
  "jwt",
  "ip",
  "forwarded",
  "ipaddr",
  "remoteaddr",
  "clientaddr",
  "peeraddr",
  "sourceaddr",
  "remoteip",
  "clientip",
  "userip",
  "realip",
  "peerip",
  "sourceip",
  "srcip",
  "visitorip",
  "hostip",
  "pin",
  "mac",
  "sig",
  "auth",
  "ipv"
];
var ESCAPE = /[.*+?^${}()|[\]\\]/g;
var WORD = /^[\p{L}\p{N}]+$/u;
var SEGMENT_STEMS = /* @__PURE__ */ new Set(["auth", "key", "pass"]);
var SUBSTRING_STEMS = /* @__PURE__ */ new Set(["otp"]);
function bySegment(raw, normalized) {
  if (!WORD.test(normalized) || SUBSTRING_STEMS.has(normalized)) return false;
  const segments = logKeySegments(raw);
  if (segments.length !== 1 || segments[0] !== normalized) return false;
  return normalized.length <= 3 || SEGMENT_STEMS.has(normalized);
}
function usableStems(stems) {
  return stems.map((raw) => ({ raw, normalized: normalizeLogKey(raw) })).filter(({ normalized }) => normalized !== "").map(({ raw, normalized }) => ({ normalized, bySegment: bySegment(raw, normalized) }));
}
function alternation(stems) {
  if (stems.length === 0) return null;
  return new RegExp(stems.map((stem) => stem.replace(ESCAPE, "\\$&")).join("|"));
}
function matcher(stems) {
  return {
    substring: alternation(stems.filter((stem) => !stem.bySegment).map((stem) => stem.normalized)),
    segments: new Set(stems.filter((stem) => stem.bySegment).map((stem) => stem.normalized))
  };
}
function matches(keyMatcher, normalized, segments) {
  if (keyMatcher.substring?.test(normalized) === true) return true;
  return segments.some((segment) => keyMatcher.segments.has(segment) || segment.endsWith("s") && keyMatcher.segments.has(segment.slice(0, -1)));
}
function defineLogRedaction(options) {
  const allow = usableStems(options?.allow ?? []);
  return {
    mode: options?.mode ?? "mask",
    deny: matcher(usableStems([...BUILT_IN_STEMS, ...options?.also ?? []])),
    allow: allow.length > 0 ? matcher(allow) : null
  };
}
var defaultLogRedaction = defineLogRedaction();
function verdict(key, policy) {
  const normalized = normalizeLogKey(key);
  const segments = logKeySegments(key);
  if (policy.allow !== null && matches(policy.allow, normalized, segments)) return "keep";
  return matches(policy.deny, normalized, segments) ? policy.mode : "keep";
}
function applyLogRedaction(data, policy) {
  return cloneLogValue(data, (key) => verdict(key, policy));
}

// src/logging/serialize-error.ts
function serializeError(err2) {
  if (err2 instanceof Error) {
    return { type: err2.name || "Error", detail: err2.message, ...err2.stack ? { stack: err2.stack } : {} };
  }
  try {
    return { type: typeof err2, detail: String(err2) };
  } catch {
    return { type: typeof err2, detail: "[unserializable thrown value]" };
  }
}

// src/logging/logger.ts
var PENDING_CAP = 1e3;
var REDACTION_OFF = "allow-unredacted-logs";
function reportLoggerFailure(error, message) {
  const serialized = serializeError(error);
  const thrown = message === "log record redaction failed" ? { type: serialized.type } : serialized;
  console.error(JSON.stringify({ thrown, level: "error", prefix: "logger", message, timestamp: (/* @__PURE__ */ new Date()).toISOString() }));
}
function createLogger(prefix, options) {
  const core = {
    channels: options?.channels ?? [createConsoleChannel()],
    pending: [],
    onChannelError: options?.onChannelError,
    redact: options?.redact === REDACTION_OFF ? null : options?.redact ?? defaultLogRedaction
  };
  return makeLogger(prefix, options?.bindings ?? {}, core, options?.minLevel);
}
function makeLogger(prefix, bindings, core, minLevel) {
  const { channels, pending } = core;
  function notifyChannelError(error) {
    notifyFailure(error, "log channel write failed");
  }
  function notifyFailure(error, message) {
    try {
      if (core.onChannelError === void 0) reportLoggerFailure(error, message);
      else core.onChannelError(error);
    } catch {
    }
  }
  function safeData(data) {
    if (Object.keys(bindings).length === 0 && !data) return {};
    try {
      const merged = { ...bindings, ...data };
      return { data: core.redact === null ? merged : applyLogRedaction(merged, core.redact) };
    } catch (error) {
      notifyFailure(error, "log record redaction failed");
      return { data: { [LOG_REDACTION_FAILED]: true } };
    }
  }
  function dispatch2(level, message, data) {
    if (minLevel !== void 0 && !isLevelAtLeast(level, minLevel)) return;
    const record = { level, prefix, message, timestamp: (/* @__PURE__ */ new Date()).toISOString(), ...safeData(data) };
    for (const channel of channels) {
      try {
        const result = channel.write(record);
        if (result instanceof Promise) {
          result.catch(notifyChannelError);
          if (pending.length >= PENDING_CAP) {
            pending.splice(0, 1);
          }
          pending.push(result);
        }
      } catch (error) {
        notifyChannelError(error);
      }
    }
  }
  return {
    debug: (message, data) => dispatch2("debug", message, data),
    info: (message, data) => dispatch2("info", message, data),
    warn: (message, data) => dispatch2("warn", message, data),
    error: (message, data) => dispatch2("error", message, data),
    async flush() {
      const toAwait = pending.splice(0);
      await Promise.allSettled(toAwait);
    },
    child(extra) {
      return makeLogger(prefix, { ...bindings, ...extra }, core, minLevel);
    }
  };
}

// src/context/accessor.ts
import { createContextKey } from "@remix-run/fetch-router";

// src/context/request-scope.node.ts
var RequestFreeBundleError = class extends Error {
  name = "RequestFreeBundleError";
  constructor() {
    super(
      "forge's `node` export condition loads a request-free bundle, which holds no request state of its own \u2014 serve requests through the TypeScript source (docs/TEST_RUNNERS.md \xA77f)"
    );
  }
};
var requestScope = {
  // A bundle-built middleware would otherwise keep request state apart from the source module's.
  read: () => {
    throw new RequestFreeBundleError();
  },
  write: () => {
    throw new RequestFreeBundleError();
  }
};

// src/context/accessor.ts
function createContextVar(name) {
  const key = createContextKey();
  return {
    key,
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    get(c, message) {
      const value = requestScope.read(c, key);
      if (value === void 0) {
        throw new Error(message ?? `Context variable "${name}" is not set`);
      }
      return value;
    },
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    set(c, value) {
      requestScope.write(c, key, value);
    },
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    getOptional(c) {
      return requestScope.read(c, key);
    }
  };
}

// src/storage/db/budget.ts
var D1_QUERY_BUDGET = { repeats: 10, queries: 900 };
var tallyCtx = createContextVar("__d1QueryTally");
function countQuery(tally, sql2, budget, logger) {
  tally.queries += 1;
  if (tally.queries === budget.queries) logger.warn("d1.request.budget", { cause: "queries", queries: tally.queries });
  if (sql2 === null) return;
  const runs = (tally.runs.get(sql2) ?? 0) + 1;
  tally.runs.set(sql2, runs);
  if (runs === budget.repeats + 1) logger.warn("d1.request.budget", { cause: "repeats", sql: sql2, runs, queries: tally.queries });
}

// src/storage/db/limits.ts
var D1_LIMITS = { boundParams: 100, statementBytes: 1e5, columns: 100 };

// src/storage/db/retry.ts
var D1_RETRY_POLICY = { attempts: 5, baseDelayMs: 100, maxDelayMs: 2e3 };
function sleepFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function retryWithBackoff(attempt, retryable, policy, clock = {}) {
  const sleep = clock.sleep ?? sleepFor;
  const random = clock.random ?? Math.random;
  for (let tried = 1; ; tried += 1) {
    try {
      return await attempt(tried);
    } catch (error) {
      if (tried >= policy.attempts || !retryable(error)) throw error;
      await sleep(Math.floor(random() * Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (tried - 1))));
    }
  }
}

// src/storage/db/client.ts
function readWrittenRows(meta) {
  return { rowsWritten: meta.changes ?? 0, ...meta.last_row_id !== void 0 ? { lastRowId: meta.last_row_id } : {} };
}
function sumCost(metas) {
  if (!metas.some((meta) => meta.rows_read !== void 0 || meta.rows_written !== void 0 || meta.duration !== void 0)) return void 0;
  const sum = (pick) => metas.reduce((total, meta) => total + (pick(meta) ?? 0), 0);
  return { rowsRead: sum((meta) => meta.rows_read), rowsWritten: sum((meta) => meta.rows_written), durationMs: sum((meta) => meta.duration) };
}
function readServedBy(metas) {
  const placed = metas.find((meta) => meta.served_by_region !== void 0 || meta.served_by_primary !== void 0);
  return placed === void 0 ? void 0 : { region: placed.served_by_region ?? null, primary: placed.served_by_primary ?? null };
}
function countTotalAttempts(metas) {
  return Math.max(1, ...metas.map((meta) => meta.total_attempts ?? 1));
}
var encoder = new TextEncoder();
function findOversizedFragment(fragments) {
  for (const [i, fragment] of fragments.entries()) {
    const at = fragments.length === 1 ? "the statement" : `statement ${i + 1}`;
    if (fragment.params.length > D1_LIMITS.boundParams) {
      return new D1Failure(
        "limit",
        `${at} binds ${fragment.params.length} parameters, over D1's ${D1_LIMITS.boundParams} \u2014 bind a list as one JSON array: IN (SELECT value FROM json_each(?))`,
        { attempts: 0 }
      );
    }
    const bytes = encoder.encode(fragment.text).length;
    if (bytes > D1_LIMITS.statementBytes) {
      return new D1Failure("limit", `${at} is ${bytes} bytes, over D1's ${D1_LIMITS.statementBytes}`, { attempts: 0 });
    }
  }
  return null;
}
var SELECT = /^\s*SELECT\b/i;
var PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
function maskProse(text) {
  return text.replace(PROSE, (prose) => (/^(?:--|\/\*)/.test(prose) ? " " : ".").repeat(prose.length));
}
function hasOwnLimit(masked) {
  let depth = 0;
  for (const [token] of masked.matchAll(/[()]|\bLIMIT\b/gi)) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}
function limitToFirstRow(fragment) {
  if (!SELECT.test(fragment.text)) return fragment;
  const masked = maskProse(fragment.text);
  if (hasOwnLimit(masked)) return fragment;
  const { length } = stripTrailingTerminators(masked);
  const terminated = masked.includes(";", length);
  return { ...fragment, text: `${terminated ? fragment.text.slice(0, length) : stripTrailingTerminators(fragment.text)}
LIMIT 1` };
}
async function call(op, fragments, retry, context, run) {
  const { tally } = context;
  const counted = tally === void 0 ? run : () => {
    countQuery(tally, op === "batch" ? null : fragments[0]?.text ?? null, context.budget, context.logger);
    return run();
  };
  const outcome = await dispatch(fragments, retry, context.policy, counted);
  const { cost, servedBy } = outcome.meta;
  const record = {
    op,
    sql: fragments.length === 1 ? fragments[0]?.text : fragments.map((fragment) => fragment.text),
    attempts: outcome.meta.attempts,
    ...outcome.ok ? {} : { failure: outcome.error.kind },
    ...cost,
    ...servedBy === void 0 ? {} : { region: servedBy.region, primary: servedBy.primary }
  };
  const slow = context.slowQueryMs !== void 0 && cost !== void 0 && cost.durationMs > context.slowQueryMs;
  context.logger[slow ? "warn" : "debug"]("d1.query", record);
  return outcome;
}
async function dispatch(fragments, retry, policy, run) {
  const refused = findOversizedFragment(fragments);
  if (refused !== null) return { ok: false, error: refused, meta: { attempts: 0 } };
  const guarded = fragments.some((f) => f.text.includes(ROWS_WRITTEN_GUARD));
  let dispatches = 0;
  try {
    const answer = await retryWithBackoff(
      () => {
        dispatches += 1;
        return run();
      },
      (thrown) => retry && classifyD1Error(thrown, { guarded }).kind === "transient",
      policy
    );
    const cost = sumCost(answer.metas);
    const servedBy = readServedBy(answer.metas);
    const meta = {
      attempts: dispatches - 1 + countTotalAttempts(answer.metas),
      ...cost === void 0 ? {} : { cost },
      ...servedBy === void 0 ? {} : { servedBy }
    };
    return { ok: true, data: answer.data, meta };
  } catch (thrown) {
    return { ok: false, error: classifyD1Error(thrown, { guarded, attempts: dispatches }), meta: { attempts: dispatches } };
  }
}
function createD1Client(db, options) {
  return createCountingClient(db, options, void 0);
}
function createCountingClient(db, options, tally) {
  const context = {
    logger: options?.logger ?? createLogger("storage/db", { minLevel: "warn" }),
    policy: { ...D1_RETRY_POLICY, ...options?.retry },
    slowQueryMs: options?.slowQueryMs,
    budget: { ...D1_QUERY_BUDGET, ...options?.queryBudget },
    tally
  };
  return {
    batch(fragments, writeOptions) {
      return call("batch", fragments, writeOptions?.idempotent === true, context, async () => {
        const outcomes = await db.batch(fragments.map((f) => db.prepare(f.text).bind(...f.params)));
        return { data: outcomes.map((res) => ({ results: res.results, ...readWrittenRows(res.meta) })), metas: outcomes.map((res) => res.meta) };
      });
    },
    execute(fragment, writeOptions) {
      return call("execute", [fragment], writeOptions?.idempotent === true, context, async () => {
        const res = await db.prepare(fragment.text).bind(...fragment.params).run();
        return { data: readWrittenRows(res.meta), metas: [res.meta] };
      });
    },
    query(fragment) {
      return call("query", [fragment], false, context, async () => {
        const res = await db.prepare(fragment.text).bind(...fragment.params).all();
        return { data: res.results, metas: [res.meta] };
      });
    },
    queryOne(fragment) {
      const sent = limitToFirstRow(fragment);
      return call("queryOne", [sent], false, context, async () => {
        const res = await db.prepare(sent.text).bind(...sent.params).all();
        return { data: res.results[0] ?? null, metas: [res.meta] };
      });
    }
  };
}

// src/testing/auth-client.ts
var ROLE_RULE = `1 to ${CLIENT_ROLE_MAX} lowercase letters, digits, dashes and underscores, starting with a letter`;
function describeUrisRefusal(field, uris, refusal) {
  const { uri } = refusal;
  const refusals = {
    missing: `${field} names no URI; name at least one`,
    "too-many": `${field} names ${uris.length} URIs; name at most ${CLIENT_URIS_MAX}`,
    "too-long": `${field} URI ${uri} is longer than ${CLIENT_URI_MAX} characters`,
    "not-https": `${field} URI ${uri} is not https`,
    malformed: `${field} URI ${uri} is not written as https://host/path with no fragment, userinfo, space or backslash, or its host holds a character such as * or ;`,
    repeated: `${field} URI ${uri} is named twice`
  };
  return refusals[refusal.reason];
}
function describeRolesRefusal(roles, refusal) {
  const role = JSON.stringify(refusal.role);
  const refusals = {
    "too-many": `roles names ${roles.length} roles; name at most ${CLIENT_ROLES_MAX}`,
    malformed: `roles names ${role}, which is not a role: ${ROLE_RULE}`,
    repeated: `roles names ${role} twice`
  };
  return refusals[refusal.reason];
}
function describeAccessRefusal(access, reason) {
  const refusals = {
    "unknown-policy": `access.policy ${JSON.stringify(access.policy)} is neither open nor invite`,
    "role-without-open": "access.defaultRole is granted only by an open client",
    "open-without-role": "access.policy open needs a defaultRole",
    "malformed-role": `access.defaultRole ${JSON.stringify(access.defaultRole)} is not a role: ${ROLE_RULE}`,
    "unlisted-role": `access.defaultRole ${JSON.stringify(access.defaultRole)} is not one of roles`
  };
  return refusals[reason];
}
function describeRegistrationRefusal(input, access, refusal) {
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
function assertRegistrable(input, secret) {
  const { access } = input;
  const accessInput = { policy: access.policy, defaultRole: "defaultRole" in access ? access.defaultRole : void 0 };
  const checked = checkClientRegistration({ ...input, ...accessInput, secret });
  if (!checked.ok) throw new Error(`registerTestAuthClient: ${describeRegistrationRefusal(input, accessInput, checked.error)}`);
}
async function registerTestAuthClient(db, input) {
  const { secret = generateClientSecret(), ...client } = input;
  assertRegistrable(input, secret);
  const created = await createAuthClientStore(createD1Client(db)).create(
    { ...client, secretHash: await hashClientSecret(secret) },
    { at: Date.now(), adminId: null }
  );
  if (!created.ok) throw created.error;
  return { id: created.data.id, secret };
}
async function createPkcePair() {
  const verifier = generatePkceVerifier();
  return { verifier, challenge: await derivePkceChallenge(verifier) };
}
export {
  createPkcePair,
  registerTestAuthClient
};
