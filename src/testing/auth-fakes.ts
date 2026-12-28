import { bytesToHex, hexToBytes } from "../crypto/primitives/bytes";
import type { D1DatabaseLike } from "../storage/db/types";
import { convertBytesToUuid, convertUuidToBytes } from "../storage/db/uuid";
import { createFakeD1, isD1Write } from "./fakes";
import type { FakeAuthFactor, FakeAuthUser, FakeD1Options } from "./types";

const EPOCH = 1;

interface EnrolledFactor extends FakeAuthFactor {
  readonly createdAt?: number;
}

interface SessionSeed {
  readonly userKey: string;
  readonly signedInAt: number;
  readonly expiresAt: number;
  readonly stepUpAt: number | null;
  readonly id: Uint8Array;
  readonly stepUpKind: string | null;
  readonly lastSeenAt: number;
  readonly device: string | null;
}

interface AuthEphemera {
  readonly challenges: Map<string, { value: string; expiresAt: number }>;
  readonly nonces: Map<string, number>;
  readonly accessTokens: Set<string>;
  readonly sessions: Map<string, SessionSeed>;
  readonly events: Record<string, unknown>[];
  changes: number;
  readonly accounts: Map<string, Partial<Pick<FakeAuthUser, "deactivatedAt" | "updatedAt" | "email" | "emailKey" | "emailVerifiedAt" | "factors">>>;
  readonly created: Map<string, FakeAuthUser>;
  readonly removed: Set<string>;
  readonly emailChanges: Map<string, number>;
}

function derivedId(index: number): string {
  return `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`;
}

function squash(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

const FIRST_ROW = /^(SELECT .*) LIMIT 1$/;

const SECURITY_EVENT_INSERT =
  /^INSERT INTO auth_security_events \(id, user_id, type, factor_kind, session_id, admin_id, at\) SELECT \?, (\?|\(SELECT user_id FROM auth_sessions WHERE token_hash = \?\)), \?, \?, (NULL|\(SELECT id FROM auth_sessions WHERE token_hash = \?\)), \?, \? WHERE (1|changes\(\) > 0|EXISTS \(SELECT 1 FROM auth_users WHERE id = \?\))$/;

const SECURITY_EVENT_LIST = /^SELECT \* FROM auth_security_events WHERE user_id = \?( AND id < \?)? ORDER BY id DESC LIMIT \?$/;

const SESSION_RESOLVE =
  /^SELECT auth_users\.id, auth_users\.email, auth_users\.is_admin, auth_sessions\.id AS session_id, auth_sessions\.signed_in_at, auth_sessions\.expires_at, auth_sessions\.step_up_at, auth_sessions\.step_up_kind, auth_sessions\.last_seen_at, auth_sessions\.device, \(SELECT json_group_array\(kind\) FROM auth_factors WHERE user_id = auth_users\.id AND confirmed_at IS NOT NULL\) AS factor_kinds FROM auth_sessions JOIN auth_users ON auth_users\.id = auth_sessions\.user_id WHERE auth_sessions\.token_hash = \? AND auth_sessions\.expires_at > \? AND auth_users\.deactivated_at IS NULL( AND auth_sessions\.last_seen_at > \?)?$/;

const SESSION_LIST =
  /^SELECT id AS session_id, signed_in_at, expires_at, step_up_at, step_up_kind, last_seen_at, device FROM auth_sessions WHERE user_id = \? AND expires_at > \?( AND last_seen_at > \?)? ORDER BY signed_in_at DESC, id DESC LIMIT \?$/;

const SESSION_REVOCATION =
  /^DELETE FROM auth_sessions WHERE user_id = \?( AND token_hash != \?)?( AND changes\(\) > 0)?( AND id = \?)?( AND (?:1|EXISTS \(SELECT 1 FROM auth_sessions WHERE token_hash = \? AND user_id = \?\)))?$/;

const OWNER_ADMISSION =
  / (?:WHERE|AND) NOT EXISTS \(SELECT 1 FROM auth_users WHERE id = \? AND \(deactivated_at IS NOT NULL( OR email_key != \?)?\)\)$/;

const LAST_ADMIN =
  "(is_admin = 0 OR deactivated_at IS NOT NULL OR (SELECT COUNT(*) FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL) > 1)";

const ACTING_ADMIN = "EXISTS (SELECT 1 FROM auth_users AS acting WHERE acting.id = ? AND acting.is_admin = 1 AND acting.deactivated_at IS NULL)";

const ACTING_GUARD = ` AND ${ACTING_ADMIN}`;

const ACTING_PROBE = `SELECT ${ACTING_ADMIN} AS acting, `;

const STATE_READ =
  /^\(SELECT (deactivated_at IS NOT NULL|deactivated_at IS NULL|is_admin = 1|is_admin = 0) FROM auth_users WHERE id = \?\) AS held$/;

function takeFirstRows(sql: string, answer: (statement: string) => Record<string, unknown>[]): Record<string, unknown>[] {
  const inner = FIRST_ROW.exec(sql)?.[1];
  return inner === undefined ? answer(sql) : answer(inner).slice(0, 1);
}

function sameBytes(left: unknown, right: Uint8Array | null | undefined): boolean {
  if (!(left instanceof Uint8Array) || right == null || left.length !== right.length) return false;
  return left.every((byte, index) => byte === right[index]);
}

function idKey(user: FakeAuthUser): string {
  return user.id.replaceAll("-", "").toLowerCase();
}

function newestFirst(users: readonly FakeAuthUser[]): FakeAuthUser[] {
  return [...users].sort((left, right) => (idKey(left) < idKey(right) ? 1 : idKey(left) > idKey(right) ? -1 : 0));
}

function pastCursor(user: FakeAuthUser, cursor: unknown): boolean {
  return cursor instanceof Uint8Array && idKey(user) < bytesToHex(cursor);
}

function compareBinary(left: string, right: string): number {
  const [a, b] = [new TextEncoder().encode(left), new TextEncoder().encode(right)];
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  return a.length - b.length;
}

function inKeyRange(user: FakeAuthUser, from: unknown, to: unknown): boolean {
  const key = user.emailKey ?? user.email.toLowerCase();
  return typeof from === "string" && compareBinary(key, from) >= 0 && (to === null || (typeof to === "string" && compareBinary(key, to) < 0));
}

function userRow(user: FakeAuthUser, emailChanges: ReadonlyMap<string, number>): Record<string, unknown> {
  return {
    id: convertUuidToBytes(user.id),
    email: user.email,
    email_key: user.emailKey ?? user.email.toLowerCase(),
    // Not `??`: `null` is the account that never answered a link, and it has to stay unverified.
    email_verified_at: user.emailVerifiedAt === undefined ? EPOCH : user.emailVerifiedAt,
    webauthn_id: user.webauthnId ?? null,
    is_admin: user.isAdmin ? 1 : 0,
    deactivated_at: user.deactivatedAt ?? null,
    created_at: user.createdAt ?? EPOCH,
    updated_at: user.updatedAt ?? EPOCH,
    email_change_requested_at: emailChanges.get(bytesToHex(convertUuidToBytes(user.id))) ?? null,
  };
}

function factorRows(user: FakeAuthUser): Record<string, unknown>[] {
  return (user.factors ?? []).map((factor: EnrolledFactor, index) => ({
    id: convertUuidToBytes(factor.id ?? derivedId(index)),
    user_id: convertUuidToBytes(user.id),
    kind: factor.kind,
    secret: factor.secret ?? null,
    last_counter: factor.lastCounter ?? null,
    failed_attempts: factor.failedAttempts ?? 0,
    failed_total: 0,
    locked_at: null,
    confirmed_at: factor.confirmedAt === undefined ? EPOCH : factor.confirmedAt,
    created_at: factor.createdAt ?? EPOCH,
    updated_at: factor.createdAt ?? EPOCH,
  }));
}

function probeAccount(users: readonly FakeAuthUser[], asked: string, params: readonly unknown[]): Record<string, unknown>[] | null {
  const acting = actsAsAdmin(users, params[0]) ? 1 : 0;
  const key = keyOf(params[1]);
  const found = users.find((user) => bytesToHex(convertUuidToBytes(user.id)) === key);
  const present = found === undefined ? 0 : 1;
  if (asked === "(SELECT COUNT(*) FROM auth_users WHERE id = ?) AS present") return [{ acting, present }];
  if (
    asked ===
    `(SELECT COUNT(*) FROM auth_users WHERE id = ?) AS present, (SELECT COUNT(*) FROM auth_users WHERE id = ? AND ${LAST_ADMIN}) AS removable`
  ) {
    return [{ acting, present, removable: removableOwner(users, key) ? 1 : 0 }];
  }
  const state = STATE_READ.exec(asked)?.[1];
  if (state === undefined) return null;
  if (found === undefined) return [{ acting, held: null }];
  const deactivated = (found.deactivatedAt ?? null) !== null;
  const holds: Record<string, boolean> = {
    "deactivated_at IS NOT NULL": deactivated,
    "deactivated_at IS NULL": !deactivated,
    "is_admin = 1": found.isAdmin === true,
    "is_admin = 0": found.isAdmin !== true,
  };
  return [{ acting, held: holds[state] ? 1 : 0 }];
}

function respond(
  users: readonly FakeAuthUser[],
  ephemera: AuthEphemera,
  sql: string,
  params: readonly unknown[],
): Record<string, unknown>[] | null {
  const accountRow = (user: FakeAuthUser): Record<string, unknown> => userRow(user, ephemera.emailChanges);
  const owner = (): FakeAuthUser | undefined => users.find((user) => sameBytes(params[0], convertUuidToBytes(user.id)));

  if (sql === "SELECT * FROM auth_users WHERE id = ?") {
    const found = owner();
    return found ? [accountRow(found)] : [];
  }
  if (sql === "SELECT id FROM auth_users WHERE id = ?") {
    const found = owner();
    return found ? [{ id: convertUuidToBytes(found.id) }] : [];
  }
  if (sql.startsWith(ACTING_PROBE)) return probeAccount(users, sql.slice(ACTING_PROBE.length), params);
  const listed = SECURITY_EVENT_LIST.exec(sql);
  if (listed) {
    const cursor = listed[1] === undefined ? null : keyOf(params[1]);
    return ephemera.events
      .filter((event) => keyOf(event.user_id) === keyOf(params[0]) && (cursor === null || (keyOf(event.id) ?? "") < cursor))
      .sort((left, right) => ((keyOf(left.id) ?? "") < (keyOf(right.id) ?? "") ? 1 : -1))
      .slice(0, Number(params.at(-1)));
  }
  if (sql === "SELECT * FROM auth_users WHERE email_key = ?") {
    const found = users.find((user) => (user.emailKey ?? user.email.toLowerCase()) === params[0]);
    return found ? [accountRow(found)] : [];
  }
  if (sql === "SELECT * FROM auth_users WHERE webauthn_id = ?") {
    const found = users.find((user) => sameBytes(params[0], user.webauthnId));
    return found ? [accountRow(found)] : [];
  }
  if (sql === "SELECT * FROM auth_users ORDER BY id DESC LIMIT ?") {
    return newestFirst(users).slice(0, Number(params[0])).map(accountRow);
  }
  if (sql === "SELECT * FROM auth_users WHERE id < ? ORDER BY id DESC LIMIT ?") {
    return newestFirst(users)
      .filter((user) => pastCursor(user, params[0]))
      .slice(0, Number(params[1]))
      .map(accountRow);
  }
  const search = /^SELECT \* FROM auth_users WHERE email_key >= \?( AND email_key < \?)?( AND email_key > \?)? ORDER BY email_key LIMIT \?$/.exec(
    sql,
  );
  if (search) {
    const [from, to, cursor] = search[1] ? [params[0], params[1], params[2]] : [params[0], null, params[1]];
    const keyOfUser = (user: FakeAuthUser) => user.emailKey ?? user.email.toLowerCase();
    return users
      .filter((user) => inKeyRange(user, from, to))
      .filter((user) => !search[2] || (typeof cursor === "string" && compareBinary(keyOfUser(user), cursor) > 0))
      .sort((left, right) => compareBinary(keyOfUser(left), keyOfUser(right)))
      .slice(0, Number(params.at(-1)))
      .map(accountRow);
  }
  if (sql === "SELECT COUNT(*) AS total FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL") {
    return [{ total: users.filter((user) => user.isAdmin === true && (user.deactivatedAt ?? null) === null).length }];
  }
  if (sql === "SELECT * FROM auth_factors WHERE user_id = ? ORDER BY id") {
    const found = owner();
    return found ? factorRows(found) : [];
  }
  if (sql === "SELECT * FROM auth_factors WHERE user_id = ? AND kind = ?") {
    const found = owner();
    return found ? factorRows(found).filter((row) => row.kind === params[1]) : [];
  }
  if (sql === "SELECT kind FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL") {
    const found = owner();
    const kinds: unknown[] = JSON.parse(String(params[1]));
    return found
      ? factorRows(found)
          .filter((row) => kinds.includes(row.kind) && row.confirmed_at !== null)
          .map((row) => ({ kind: row.kind }))
      : [];
  }
  const resolved = SESSION_RESOLVE.exec(sql);
  if (resolved) {
    const held = params[0] instanceof Uint8Array ? ephemera.sessions.get(bytesToHex(params[0])) : undefined;
    const found = held === undefined ? undefined : users.find((user) => bytesToHex(convertUuidToBytes(user.id)) === held.userKey);
    if (held === undefined || found === undefined || held.expiresAt <= Number(params[1]) || (found.deactivatedAt ?? null) !== null) return [];
    if (resolved[1] !== undefined && held.lastSeenAt <= Number(params[2])) return [];
    return [
      {
        id: convertUuidToBytes(found.id),
        email: found.email,
        is_admin: found.isAdmin ? 1 : 0,
        session_id: held.id,
        signed_in_at: held.signedInAt,
        expires_at: held.expiresAt,
        step_up_at: held.stepUpAt,
        step_up_kind: held.stepUpKind,
        last_seen_at: held.lastSeenAt,
        device: held.device,
        factor_kinds: JSON.stringify(
          factorRows(found)
            .filter((row) => row.confirmed_at !== null)
            .map((row) => row.kind),
        ),
      },
    ];
  }
  const listedSessions = SESSION_LIST.exec(sql);
  if (listedSessions) {
    const at = Number(params[1]);
    const seenAfter = listedSessions[1] === undefined ? null : Number(params[2]);
    return [...ephemera.sessions.values()]
      .filter((seed) => seed.userKey === keyOf(params[0]) && seed.expiresAt > at && (seenAfter === null || seed.lastSeenAt > seenAfter))
      .sort((left, right) => right.signedInAt - left.signedInAt || (bytesToHex(left.id) < bytesToHex(right.id) ? 1 : -1))
      .slice(0, Number(params.at(-1)))
      .map((seed) => ({
        session_id: seed.id,
        signed_in_at: seed.signedInAt,
        expires_at: seed.expiresAt,
        step_up_at: seed.stepUpAt,
        step_up_kind: seed.stepUpKind,
        last_seen_at: seed.lastSeenAt,
        device: seed.device,
      }));
  }
  if (
    sql ===
    "DELETE FROM auth_sessions WHERE rowid IN (SELECT rowid FROM auth_sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid"
  ) {
    const doomed = new Set(
      [...ephemera.sessions]
        .filter(([, seed]) => seed.expiresAt <= Number(params[0]))
        .sort(([, left], [, right]) => left.expiresAt - right.expiresAt)
        .slice(0, Number(params[1]))
        .map(([key]) => key),
    );
    return Array.from({ length: dropSessions(ephemera, (key) => doomed.has(key)) }, (_, index) => ({ rowid: index + 1 }));
  }
  if (
    sql ===
    "DELETE FROM auth_challenges WHERE rowid IN (SELECT rowid FROM auth_challenges WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid"
  ) {
    const doomed = [...ephemera.challenges]
      .filter(([, held]) => held.expiresAt <= Number(params[0]))
      .sort(([, left], [, right]) => left.expiresAt - right.expiresAt)
      .slice(0, Number(params[1]))
      .map(([key]) => key);
    for (const key of doomed) ephemera.challenges.delete(key);
    return doomed.map((_, index) => ({ rowid: index + 1 }));
  }
  if (
    sql ===
    "DELETE FROM auth_nonces WHERE rowid IN (SELECT rowid FROM auth_nonces WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid"
  ) {
    const doomed = [...ephemera.nonces]
      .filter(([, expiresAt]) => expiresAt <= Number(params[0]))
      .sort(([, left], [, right]) => left - right)
      .slice(0, Number(params[1]));
    for (const [key] of doomed) ephemera.nonces.delete(key);
    return doomed.map((_, index) => ({ rowid: index + 1 }));
  }
  if (
    sql ===
    "DELETE FROM auth_security_events WHERE rowid IN (SELECT rowid FROM auth_security_events WHERE id < ? ORDER BY id LIMIT ?) RETURNING rowid"
  ) {
    // Bytewise, as SQLite compares a BLOB key: a UUIDv7 id below the floor was minted before it.
    const idOf = (event: Record<string, unknown>) => bytesToHex(event.id as Uint8Array);
    const floor = bytesToHex(params[0] as Uint8Array);
    const doomed = new Set(
      ephemera.events
        .filter((event) => idOf(event) < floor)
        .sort((left, right) => (idOf(left) < idOf(right) ? -1 : 1))
        .slice(0, Number(params[1])),
    );
    ephemera.events.splice(0, ephemera.events.length, ...ephemera.events.filter((event) => !doomed.has(event)));
    return [...doomed].map((_, index) => ({ rowid: index + 1 }));
  }
  if (
    sql ===
    "DELETE FROM auth_users WHERE rowid IN (SELECT rowid FROM auth_users WHERE email_verified_at IS NULL AND is_admin = 0 AND created_at <= ? AND NOT EXISTS (SELECT 1 FROM auth_otp_state WHERE auth_otp_state.user_id = auth_users.id AND auth_otp_state.expires_at > ?) ORDER BY created_at LIMIT ?) RETURNING rowid"
  ) {
    const doomed = users
      .filter((user) => user.emailVerifiedAt === null && user.isAdmin !== true && (user.createdAt ?? EPOCH) <= Number(params[0]))
      .sort((left, right) => (left.createdAt ?? EPOCH) - (right.createdAt ?? EPOCH))
      .slice(0, Number(params[2]))
      .map((user) => bytesToHex(convertUuidToBytes(user.id)));
    for (const key of doomed) removeAccount(ephemera, key);
    return doomed.map((_, index) => ({ rowid: index + 1 }));
  }
  if (sql === "DELETE FROM auth_challenges WHERE key = ? AND expires_at > ? RETURNING value") {
    const key = String(params[0]);
    const held = ephemera.challenges.get(key);
    if (held === undefined || held.expiresAt <= Number(params[1])) return [];
    ephemera.challenges.delete(key);
    return [{ value: held.value }];
  }
  if (sql === "SELECT value FROM auth_challenges WHERE key = ? AND expires_at > ?") {
    const held = ephemera.challenges.get(String(params[0]));
    return held === undefined || held.expiresAt <= Number(params[1]) ? [] : [{ value: held.value }];
  }
  return null;
}

function dropSessions(ephemera: AuthEphemera, doomed: (key: string, seed: SessionSeed) => boolean): number {
  const keys = [...ephemera.sessions].filter(([key, seed]) => doomed(key, seed)).map(([key]) => key);
  for (const key of keys) ephemera.sessions.delete(key);
  return keys.length;
}

function keyOf(value: unknown): string | null {
  return value instanceof Uint8Array ? bytesToHex(value) : null;
}

function actsAsAdmin(users: readonly FakeAuthUser[], id: unknown): boolean {
  return users.some((user) => sameBytes(id, convertUuidToBytes(user.id)) && user.isAdmin === true && (user.deactivatedAt ?? null) === null);
}

function admitsOwner(users: readonly FakeAuthUser[], id: unknown, emailKey: unknown): boolean {
  const found = users.find((user) => sameBytes(id, convertUuidToBytes(user.id)));
  if (found === undefined) return true;
  return (found.deactivatedAt ?? null) === null && (emailKey === undefined || (found.emailKey ?? found.email.toLowerCase()) === emailKey);
}

function removableOwner(users: readonly FakeAuthUser[], key: string | null): boolean {
  const found = users.find((user) => bytesToHex(convertUuidToBytes(user.id)) === key);
  if (found === undefined) return false;
  const activeAdmins = users.filter((user) => user.isAdmin === true && (user.deactivatedAt ?? null) === null).length;
  return found.isAdmin !== true || (found.deactivatedAt ?? null) !== null || activeAdmins > 1;
}

function failUnique(column: string): never {
  throw new Error(`D1_ERROR: UNIQUE constraint failed: ${column}: SQLITE_CONSTRAINT`);
}

function assertReferences(users: readonly FakeAuthUser[], userKey: string | null): void {
  if (users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === userKey)) return;
  throw new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT");
}

function assertEmailKeyFree(users: readonly FakeAuthUser[], emailKey: unknown, own: string | null): void {
  const held = users.some((user) => bytesToHex(convertUuidToBytes(user.id)) !== own && (user.emailKey ?? user.email.toLowerCase()) === emailKey);
  if (held) failUnique("auth_users.email_key");
}

function writeAccount(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string, params: readonly unknown[]): number | null {
  if (
    sql === "INSERT INTO auth_users (id, email, email_key, email_verified_at, is_admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)" &&
    params[0] instanceof Uint8Array
  ) {
    const key = bytesToHex(params[0]);
    if (users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === key)) failUnique("auth_users.id");
    assertEmailKeyFree(users, params[2], null);
    ephemera.created.set(key, {
      id: convertBytesToUuid(params[0]),
      email: String(params[1]),
      emailKey: String(params[2]),
      emailVerifiedAt: params[3] === null ? null : Number(params[3]),
      isAdmin: params[4] === 1,
      createdAt: Number(params[5]),
      updatedAt: Number(params[6]),
    });
    return 1;
  }
  if (
    sql ===
    "UPDATE auth_users SET email = ?, email_key = ?, email_verified_at = ?, updated_at = ? WHERE id = ? AND email_key = ? AND email_change_requested_at = ? AND deactivated_at IS NULL"
  ) {
    const key = keyOf(params[4]);
    const found = users.find((user) => bytesToHex(convertUuidToBytes(user.id)) === key);
    if (
      key === null ||
      !found ||
      (found.deactivatedAt ?? null) !== null ||
      (found.emailKey ?? found.email.toLowerCase()) !== params[5] ||
      ephemera.emailChanges.get(key) !== params[6]
    )
      return 0;
    assertEmailKeyFree(users, params[1], key);
    const [email, emailKey, emailVerifiedAt, updatedAt] = [String(params[0]), String(params[1]), Number(params[2]), Number(params[3])];
    ephemera.accounts.set(key, { ...ephemera.accounts.get(key), email, emailKey, emailVerifiedAt, updatedAt });
    return 1;
  }
  if (
    sql ===
    "UPDATE auth_users SET email_change_requested_at = ? WHERE id = ? AND deactivated_at IS NULL AND (email_change_requested_at IS NULL OR email_change_requested_at <= ?)"
  ) {
    const key = keyOf(params[1]);
    const last = key === null ? undefined : ephemera.emailChanges.get(key);
    const active = users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === key && (user.deactivatedAt ?? null) === null);
    if (key === null || !active || (last !== undefined && last > Number(params[2]))) return 0;
    ephemera.emailChanges.set(key, Number(params[0]));
    return 1;
  }
  if (sql === "UPDATE auth_users SET email_verified_at = ?, updated_at = ? WHERE id = ? AND email_key = ? AND deactivated_at IS NULL") {
    const key = keyOf(params[2]);
    if (key === null || !users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === key) || !admitsOwner(users, params[2], params[3]))
      return 0;
    ephemera.accounts.set(key, { ...ephemera.accounts.get(key), emailVerifiedAt: Number(params[0]), updatedAt: Number(params[1]) });
    return 1;
  }
  if (sql === `UPDATE auth_users SET deactivated_at = ?, updated_at = ? WHERE id = ? AND deactivated_at IS NULL AND ${LAST_ADMIN}`) {
    const key = keyOf(params[2]);
    const active = users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === key && (user.deactivatedAt ?? null) === null);
    if (key === null || !active || !removableOwner(users, key)) return 0;
    ephemera.accounts.set(key, { ...ephemera.accounts.get(key), deactivatedAt: Number(params[0]), updatedAt: Number(params[1]) });
    return 1;
  }
  if (sql === "UPDATE auth_users SET deactivated_at = NULL, updated_at = ? WHERE id = ? AND deactivated_at IS NOT NULL") {
    const key = keyOf(params[1]);
    if (key === null || !users.some((user) => bytesToHex(convertUuidToBytes(user.id)) === key && (user.deactivatedAt ?? null) !== null)) return 0;
    ephemera.accounts.set(key, { ...ephemera.accounts.get(key), deactivatedAt: null, updatedAt: Number(params[0]) });
    return 1;
  }
  if (sql === `DELETE FROM auth_users WHERE id = ? AND ${LAST_ADMIN}`) {
    const key = keyOf(params[0]);
    if (key === null || !removableOwner(users, key)) return 0;
    removeAccount(ephemera, key);
    return 1;
  }
  return null;
}

function removeAccount(ephemera: AuthEphemera, key: string): void {
  ephemera.removed.add(key);
  dropSessions(ephemera, (_key, seed) => seed.userKey === key);
  ephemera.events.splice(0, ephemera.events.length, ...ephemera.events.filter((event) => keyOf(event.user_id) !== key));
}

function accountsOf(users: readonly FakeAuthUser[], ephemera: AuthEphemera): readonly FakeAuthUser[] {
  if (ephemera.accounts.size === 0 && ephemera.removed.size === 0 && ephemera.created.size === 0) return users;
  return [...users, ...ephemera.created.values()]
    .filter((user) => !ephemera.removed.has(bytesToHex(convertUuidToBytes(user.id))))
    .map((user) => {
      const written = ephemera.accounts.get(bytesToHex(convertUuidToBytes(user.id)));
      return written === undefined ? user : { ...user, ...written };
    });
}

function writeFactor(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string, params: readonly unknown[]): number | null {
  const enrolls = sql === "INSERT INTO auth_factors (id, user_id, kind, secret, confirmed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
  if (!enrolls && sql !== "DELETE FROM auth_factors WHERE user_id = ?") return null;
  const key = keyOf(params[enrolls ? 1 : 0]);
  const factors = users.find((user) => bytesToHex(convertUuidToBytes(user.id)) === key)?.factors ?? [];
  if (!enrolls) {
    if (key !== null && factors.length > 0) ephemera.accounts.set(key, { ...ephemera.accounts.get(key), factors: [] });
    return factors.length;
  }
  const [id, , kind, secret, confirmedAt, createdAt] = params;
  if (key === null || !(id instanceof Uint8Array)) return null;
  if (factors.some((factor) => factor.kind === kind)) failUnique("auth_factors.user_id, auth_factors.kind");
  assertReferences(users, key);
  const enrolled: EnrolledFactor = {
    id: convertBytesToUuid(id),
    kind: String(kind),
    secret: secret instanceof Uint8Array ? secret : null,
    confirmedAt: confirmedAt === null ? null : Number(confirmedAt),
    createdAt: Number(createdAt),
  };
  ephemera.accounts.set(key, { ...ephemera.accounts.get(key), factors: [...factors, enrolled] });
  return 1;
}

function writeSession(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string, params: readonly unknown[]): number | null {
  const owner = keyOf(params[0]);
  const admission = OWNER_ADMISSION.exec(sql);
  if (admission) {
    const [guard = "", moved] = admission;
    const taken = moved === undefined ? 1 : 2;
    const [id, emailKey] = params.slice(-taken);
    return admitsOwner(users, id, emailKey) ? writeSession(users, ephemera, sql.slice(0, -guard.length), params.slice(0, -taken)) : 0;
  }
  if (
    sql ===
    "INSERT INTO auth_sessions (token_hash, user_id, signed_in_at, expires_at, step_up_at, id, step_up_kind, last_seen_at, device) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?"
  ) {
    const key = keyOf(params[0]);
    const userKey = keyOf(params[1]);
    const id = params[5];
    if (key === null || userKey === null || !(id instanceof Uint8Array)) return null;
    if (ephemera.sessions.has(key)) failUnique("auth_sessions.token_hash");
    if ([...ephemera.sessions.values()].some((seed) => sameBytes(id, seed.id))) failUnique("auth_sessions.id");
    assertReferences(users, userKey);
    const stepUpAt = params[4] === null ? null : Number(params[4]);
    const stepUpKind = params[6] === null ? null : String(params[6]);
    ephemera.sessions.set(key, {
      userKey,
      signedInAt: Number(params[2]),
      expiresAt: Number(params[3]),
      stepUpAt,
      id,
      stepUpKind,
      lastSeenAt: Number(params[7]),
      device: params[8] === null ? null : String(params[8]),
    });
    return 1;
  }
  // Only the hash is kept, for its unique index: the fake holds no access tokens to read back.
  if (/^INSERT INTO auth_access_tokens \(id, user_id, token_hash,[^)]*\) SELECT \?(?:, \?)*$/.test(sql)) {
    const hash = keyOf(params[2]) ?? "";
    if (ephemera.accessTokens.has(hash)) failUnique("auth_access_tokens.token_hash");
    assertReferences(users, keyOf(params[1]));
    ephemera.accessTokens.add(hash);
    return 1;
  }
  if (sql === "UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at <= ?") {
    const key = keyOf(params[1]);
    const held = key === null ? undefined : ephemera.sessions.get(key);
    if (key === null || held === undefined || held.lastSeenAt > Number(params[2])) return 0;
    ephemera.sessions.set(key, { ...held, lastSeenAt: Number(params[0]) });
    return 1;
  }
  const rotation = /^UPDATE auth_sessions SET token_hash = \?(, step_up_at = \?, step_up_kind = \?)? WHERE token_hash = \?$/.exec(sql);
  if (rotation) {
    const stamped = rotation[1] !== undefined;
    const key = keyOf(params[0]);
    const replaced = keyOf(params[stamped ? 3 : 1]);
    const held = replaced === null ? undefined : ephemera.sessions.get(replaced);
    if (key === null || replaced === null || held === undefined) return 0;
    if (key !== replaced && ephemera.sessions.has(key)) failUnique("auth_sessions.token_hash");
    ephemera.sessions.delete(replaced);
    ephemera.sessions.set(key, stamped ? { ...held, stepUpAt: Number(params[1]), stepUpKind: String(params[2]) } : held);
    return 1;
  }
  if (sql === "DELETE FROM auth_sessions WHERE token_hash = ?") return dropSessions(ephemera, (key) => key === owner);
  const revocation = SESSION_REVOCATION.exec(sql);
  if (revocation) {
    const [, spared, chained, named, live] = revocation;
    const keep = spared === undefined ? null : keyOf(params[1]);
    const byId = named !== undefined;
    const id = byId ? keyOf(params[spared === undefined ? 1 : 2]) : null;
    if ((byId && id === null) || (chained !== undefined && ephemera.changes === 0)) return 0;
    if (live?.includes("EXISTS") && ephemera.sessions.get(keyOf(params.at(-2)) ?? "")?.userKey !== keyOf(params.at(-1))) return 0;
    return dropSessions(ephemera, (key, seed) => seed.userKey === owner && key !== keep && (!byId || bytesToHex(seed.id) === id));
  }
  if (
    sql === `DELETE FROM auth_sessions WHERE user_id = ? AND user_id IN (SELECT id FROM auth_users WHERE id = ? AND ${LAST_ADMIN}${ACTING_GUARD})`
  ) {
    const deactivates = removableOwner(users, owner) && actsAsAdmin(users, params[2]);
    return deactivates ? dropSessions(ephemera, (_key, seed) => seed.userKey === owner) : 0;
  }
  return null;
}

function writeSecurityEvent(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string, params: readonly unknown[]): number | null {
  const matched = SECURITY_EVENT_INSERT.exec(sql);
  if (!matched) return null;
  const [, user = "", session = "", guard = ""] = matched;
  if (guard !== "1" && ephemera.changes === 0) return 0;
  const values = [...params];
  const id = values.shift();
  if (guard.startsWith("EXISTS") && !users.some((found) => sameBytes(params.at(-1), convertUuidToBytes(found.id)))) return 0;
  const userKey = user === "?" ? values.shift() : ephemera.sessions.get(keyOf(values.shift()) ?? "")?.userKey;
  const [type, factorKind] = [values.shift(), values.shift()];
  const sessionId = session === "NULL" ? null : (ephemera.sessions.get(keyOf(values.shift()) ?? "")?.id ?? null);
  const [adminId, at] = [values.shift(), values.shift()];
  if (userKey === undefined) return 0;
  if (ephemera.events.some((event) => keyOf(event.id) === keyOf(id))) failUnique("auth_security_events.id");
  assertReferences(users, typeof userKey === "string" ? userKey : keyOf(userKey));
  ephemera.events.push({
    id,
    user_id: typeof userKey === "string" ? hexToBytes(userKey) : userKey,
    type,
    factor_kind: factorKind,
    session_id: sessionId,
    admin_id: adminId,
    at,
  });
  return 1;
}

function write(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string, params: readonly unknown[]): number | null {
  if (sql.endsWith(ACTING_GUARD)) {
    return actsAsAdmin(users, params.at(-1)) ? write(users, ephemera, sql.slice(0, -ACTING_GUARD.length), params.slice(0, -1)) : 0;
  }
  const account = writeAccount(users, ephemera, sql, params);
  if (account !== null) return account;
  const session = writeSession(users, ephemera, sql, params) ?? writeFactor(users, ephemera, sql, params);
  if (session !== null) return session;
  const event = writeSecurityEvent(users, ephemera, sql, params);
  if (event !== null) return event;
  if (
    sql ===
    "INSERT INTO auth_challenges (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at"
  ) {
    ephemera.challenges.set(String(params[0]), { value: String(params[1]), expiresAt: Number(params[2]) });
    return 1;
  }
  // `markConsumed` reads this count as "you were first", so a constant would report a replayed token as fresh.
  if (sql === "INSERT INTO auth_nonces (key, expires_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING") {
    const key = String(params[0]);
    if (ephemera.nonces.has(key)) return 0;
    ephemera.nonces.set(key, Number(params[1]));
    return 1;
  }
  return null;
}

function restorePoint(ephemera: AuthEphemera): () => void {
  const saved = structuredClone(ephemera);
  return () => {
    for (const key of ["challenges", "nonces", "sessions", "accounts", "created", "emailChanges"] as const) {
      const live = ephemera[key] as Map<unknown, unknown>;
      live.clear();
      for (const [id, row] of saved[key] as Map<unknown, unknown>) live.set(id, row);
    }
    for (const key of ["accessTokens", "removed"] as const) {
      ephemera[key].clear();
      for (const id of saved[key]) ephemera[key].add(id);
    }
    ephemera.events.splice(0, ephemera.events.length, ...saved.events);
    ephemera.changes = saved.changes;
  };
}

function atomicBatch(ephemera: AuthEphemera, batch: D1DatabaseLike["batch"]): D1DatabaseLike["batch"] {
  return async (statements) => {
    const restore = restorePoint(ephemera);
    try {
      return await batch(statements);
    } catch (thrown) {
      restore();
      throw thrown;
    }
  };
}

function readAndedConditions(sql: string): string[] {
  const conditions: string[] = [];
  let depth = 0;
  let from = -1;
  for (const { 0: token, index } of sql.matchAll(/[()]| (?:WHERE|AND|OR) /g)) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0 && token === " OR ") return [];
    else if (depth === 0) {
      if (from !== -1) conditions.push(sql.slice(from, index));
      from = index + token.length;
    }
  }
  return from === -1 ? [] : [...conditions, sql.slice(from)];
}

function assertModeled(users: readonly FakeAuthUser[], ephemera: AuthEphemera, sql: string): void {
  if (!isD1Write(sql)) return;
  const held: Record<string, number> = {
    auth_users: users.length,
    auth_factors: users.reduce((total, user) => total + (user.factors?.length ?? 0), 0),
    auth_sessions: ephemera.sessions.size,
    auth_security_events: ephemera.events.length,
    auth_challenges: ephemera.challenges.size,
    auth_nonces: ephemera.nonces.size,
  };
  // A write of or conditional on a table the fake holds no row of writes none, whatever else its WHERE says.
  const needed =
    /^(?:UPDATE|DELETE FROM) (\w+)/i.exec(sql) ??
    readAndedConditions(sql)
      .map((condition) => /^EXISTS \(SELECT 1 FROM (\w+)/.exec(condition))
      .find((found) => found !== null && !held[found[1] ?? ""]);
  if (needed && !held[needed[1] ?? ""]) return;
  throw new Error(`createFakeAuthD1 does not model this write — count it through \`rowsWritten\`, or run the test on \`openBunD1\`: ${sql}`);
}

/** A `createFakeD1` that answers forge's auth stores from accounts stated in domain terms, holding the account, enrollment, challenge, nonce, session and security event rows it is written; a write that breaks a unique index or names an unknown user fails as on D1, and one it does not model throws. @public */
export function createFakeAuthD1(
  users: readonly FakeAuthUser[],
  options?: FakeD1Options,
): D1DatabaseLike & { calls: { sql: string; params: unknown[] }[] } {
  const ephemera: AuthEphemera = {
    challenges: new Map(),
    nonces: new Map(),
    accessTokens: new Set(),
    sessions: new Map(),
    events: [],
    changes: 0,
    accounts: new Map(),
    created: new Map(),
    removed: new Set(),
    emailChanges: new Map(),
  };
  // The write `rowsWritten` last counted, which a batch then asks for its rows.
  let counted: string | null = null;
  const answerRows = (sql: string, params: readonly unknown[]): Record<string, unknown>[] => {
    const rows = respond(accountsOf(users, ephemera), ephemera, sql, params);
    if (rows === null && counted !== sql) assertModeled(accountsOf(users, ephemera), ephemera, sql);
    counted = null;
    return rows ?? [];
  };
  const db = createFakeD1((sql, params) => takeFirstRows(squash(sql), (statement) => answerRows(statement, params)), {
    ...options,
    rowsWritten: (sql, params) => {
      const written = options?.rowsWritten?.(sql, params) ?? write(accountsOf(users, ephemera), ephemera, squash(sql), params);
      const statement = squash(sql);
      // A `RETURNING` write is applied where its rows are answered, so only the asking of them can refuse it.
      if (written === null && !statement.includes(" RETURNING ")) assertModeled(accountsOf(users, ephemera), ephemera, statement);
      if (written !== null) counted = statement;
      if (isD1Write(sql)) ephemera.changes = written ?? 0;
      return written;
    },
  });
  const { withSession } = db;
  const atomicSessions: Pick<D1DatabaseLike, "withSession"> =
    withSession === undefined
      ? {}
      : {
          withSession: (constraint) => {
            const session = withSession(constraint);
            return { ...session, batch: atomicBatch(ephemera, session.batch) };
          },
        };
  return { ...db, batch: atomicBatch(ephemera, db.batch), ...atomicSessions };
}
