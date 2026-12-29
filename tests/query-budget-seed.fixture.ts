import {
  AUTH_FACTOR_GUESS_CEILING,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_MAX_PENDING,
  AUTH_RECOVERY_CODE_COUNT,
  AUTH_SESSION_MAX_MS,
} from "../src/auth/config";
import { deriveAuthCodeKey } from "../src/auth/issuer/stores/codes";
import { ephemeralKey } from "../src/auth/stores/ephemera";
import { DEFAULT_PAGE_LIMIT } from "../src/auth/stores/rows";
import { base64urlEncode } from "../src/crypto/primitives/base64";
import { hexToBytes } from "../src/crypto/primitives/bytes";
import type { D1Database } from "../src/storage/db/types";
import type { TestD1 } from "../src/testing/d1/types";
import { openAuthD1 } from "./workerd/auth-d1.fixture";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The instant every measured operation runs at, 2026-08-03T09:00Z. */
export const NOW = 1_785_747_600_000;

// Challenge and code reads judge expiry against the real clock, so a live row outlasts any run, to the year 2100.
const NEVER_LAPSES = 4_102_444_800_000;

/** How many rows of each population one seed writes. */
export interface SeedCounts {
  /** What each busy account holds of a kind it may hold many of, and each listing holds; the large one is past a page. */
  readonly own: number;
  readonly others: number;
  /** Rows past their lifetime in each table `purgeAuthEphemera` empties; the large one is past the accounts one pass deletes. */
  readonly lapsed: number;
  /** As `lapsed`, for the issuer's tables; the large one is past the rows one pass deletes. */
  readonly lapsedIssuer: number;
  readonly codes: number;
  readonly pendingOtp: number;
}

export const SEED_COUNTS: Readonly<Record<"small" | "large", SeedCounts>> = {
  small: { own: 4, others: 4, lapsed: 3, lapsedIssuer: 3, codes: 2, pendingOtp: 1 },
  large: { own: 80, others: 300, lapsed: 150, lapsedIssuer: 1100, codes: AUTH_RECOVERY_CODE_COUNT, pendingOtp: AUTH_OTP_MAX_PENDING - 1 },
};

const hex = (value: number, digits: number): string => value.toString(16).padStart(digits, "0");

const RECORD_KINDS = [
  "account",
  "client",
  "session",
  "child",
  "factor",
  "credential",
  "link",
  "token",
  "event",
  "clientEvent",
  "invitation",
  "code",
  "stagedCode",
  "binding",
  "handle",
  "secret",
  "previousSecret",
] as const;

type RecordKind = (typeof RECORD_KINDS)[number];

const idAt = (kind: RecordKind, index: number, at: number): string => {
  const instant = hex(at + index, 12);
  return `${instant.slice(0, 8)}-${instant.slice(8)}-7${hex(RECORD_KINDS.indexOf(kind), 3)}-8000-${hex(index, 12)}`;
};

const hashHex = (kind: RecordKind, index: number): string => `${hex(RECORD_KINDS.indexOf(kind) + 1, 4)}${hex(index, 60)}`;

/** `count` values, each made from its index. */
export const range = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));

const ACCOUNT_FROM = NOW - 2 * DAY;
const LAPSED_ACCOUNT_FROM = NOW - 30 * DAY;

/** The place of the cursor that leaves one full page after it, as deep into `count` rows as that allows, so a page that walks up to its cursor reads more than its rows. */
export const deepCursor = (count: number): number => Math.max(0, count - 1 - DEFAULT_PAGE_LIMIT);

export interface SeededAccount {
  readonly index: number;
  readonly id: string;
  readonly email: string;
}

const accountAt = (group: string, base: number, index: number, from = ACCOUNT_FROM): SeededAccount => ({
  index: base + index,
  id: idAt("account", base + index, from),
  email: `${group}-${hex(index, 4)}@example.test`,
});

/** The accounts the operations act on and as. */
export const actors = {
  /** Holds every factor, and many passkeys, links and grants. */
  subject: accountAt("subject", 0, 0),
  /** Holds an authenticator app it has not confirmed. */
  enrolling: accountAt("enrolling", 1, 0),
  /** Holds an authenticator app and recovery codes, and nothing else to step up with. */
  appOnly: accountAt("app-only", 2, 0),
  /** Holds one passkey and recovery codes, and nothing else to step up with. */
  passkeyOnly: accountAt("passkey-only", 3, 0),
  /** Never verified its address, and holds a grant. */
  unverified: accountAt("newcomer", 4, 0),
  /** Deactivated, its sessions and tokens gone. */
  deactivated: accountAt("deactivated", 5, 0),
  admin: accountAt("admin", 6, 0),
  secondAdmin: accountAt("second-admin", 7, 0),
  /** Holds no factor and no passkey user handle. */
  plain: accountAt("plain", 8, 0),
} as const;

// Each holds `own` sessions, tokens and events.
const busyAccounts = [actors.subject, actors.enrolling, actors.appOnly, actors.passkeyOnly, actors.unverified];

/** The accounts nobody acts as, by what is true of them. */
export const accountGroups = {
  admins: (index: number) => accountAt("manager", 1_000, index),
  deactivated: (index: number) => accountAt("former", 2_000, index),
  /** Over the guess ceiling on its authenticator app, and locked on its emailed codes. */
  locked: (index: number) => accountAt("locked", 3_000, index),
  unverified: (index: number) => accountAt("pending", 4_000, index),
  /** Each holds an idle authenticator app under the retired key; every second one also holds a passkey. */
  others: (index: number) => accountAt("other", 5_000, index),
  lapsed: (index: number) => accountAt("lapsed", 6_000, index, LAPSED_ACCOUNT_FROM),
} as const;

/** The address prefix every account of `accountGroups.others` shares. */
export const OTHERS_PREFIX = "other-";

const CLIENT_FROM = NOW - 60 * DAY;

/** One seeded app. */
export interface SeededClient {
  readonly index: number;
  readonly id: string;
  readonly slug: string;
}

const clientAt = (group: string, base: number, index: number): SeededClient => ({
  index: base + index,
  id: idAt("client", base + index, CLIENT_FROM),
  slug: `${group}-${hex(index, 4)}`,
});

/** The app with `own` members, sessions, invitations and events. */
export const mainClient = clientAt("main", 0, 0);

/** The other apps, by what is true of them. */
export const clientGroups = {
  /** The subject holds a grant on each, and its first session is signed in to each. */
  granted: (index: number) => clientAt("granted", 1_000, index),
  /** The subject's address holds an invitation to each, and no grant; every other account is a member of the first and signed in to it. */
  inviting: (index: number) => clientAt("inviting", 2_000, index),
  /** Every even one is disabled, and every odd one still accepts its previous secret. */
  flagged: (index: number) => clientAt("flagged", 3_000, index),
} as const;

/** The roles every app lists; its default is the first. */
export const CLIENT_ROLES = ["member", "editor"] as const;

const SESSION_FROM = NOW - 50 * HOUR;
const OTHER_SESSION_FROM = NOW - 12 * HOUR;
const IDLE_SESSION_FROM = NOW - 31 * HOUR;
const LAPSED_SESSION_FROM = NOW - 8 * DAY;
const PER_ACCOUNT = 1_000;

const seededHash = (kind: RecordKind, index: number): Uint8Array<ArrayBuffer> => hexToBytes(hashHex(kind, index));

const ownIndex = (account: SeededAccount, index: number): number => account.index * PER_ACCOUNT + index;

/** The public id and token hash of a busy account's `index`th session: the first was just seen, and the second is due a touch. */
export const ownSession = (account: SeededAccount, index: number) => ({
  id: idAt("session", ownIndex(account, index), SESSION_FROM),
  tokenHash: seededHash("session", ownIndex(account, index)),
});

/** The token hash of the main app's session under `ownSession(account, index)`. */
export const mainChildHash = (account: SeededAccount, index: number): Uint8Array<ArrayBuffer> => seededHash("child", ownIndex(account, index));

export const otherSessionId = (index: number): string => idAt("session", 100_000 + index, OTHER_SESSION_FROM);

const FACTOR_KINDS = ["totp-app", "passkey", "recovery-code"] as const;

export const factorId = (account: SeededAccount, kind: (typeof FACTOR_KINDS)[number]): string =>
  idAt("factor", account.index * FACTOR_KINDS.length + FACTOR_KINDS.indexOf(kind), ACCOUNT_FROM);

/** The id and browser-reported credential id of a busy account's `index`th passkey. */
export const ownCredential = (account: SeededAccount, index: number) => ({
  id: idAt("credential", ownIndex(account, index), ACCOUNT_FROM),
  credentialId: `credential-${ownIndex(account, index)}`,
});

export const ownLink = (account: SeededAccount, index: number) => ({
  id: idAt("link", ownIndex(account, index), ACCOUNT_FROM),
  provider: "provider",
  subject: `link-${ownIndex(account, index)}`,
});

export const ownToken = (account: SeededAccount, index: number) => ({
  id: idAt("token", ownIndex(account, index), ACCOUNT_FROM),
  tokenHash: seededHash("token", ownIndex(account, index)),
});

const EVENT_FROM = NOW - DAY;
const LAPSED_FROM = NOW - 400 * DAY;

export const ownEventId = (account: SeededAccount, index: number): string => idAt("event", ownIndex(account, index), EVENT_FROM);

export const mainClientEventId = (index: number): string => idAt("clientEvent", index, EVENT_FROM);

const INVITED_FROM = NOW - DAY;

export const mainInvitationId = (index: number): string => idAt("invitation", index, INVITED_FROM);

export const recoveryCodeHash = (index: number): Uint8Array<ArrayBuffer> => seededHash("code", index);

export const stagedCodeHash = (index: number): Uint8Array<ArrayBuffer> => seededHash("stagedCode", index);

export const unusedHash = (index: number): Uint8Array<ArrayBuffer> => hexToBytes(`ffff${hex(index, 60)}`);

/** The digest of the browser the subject's live emailed code is bound to, and the code's token. */
export const subjectOtp = { binding: seededHash("binding", 0), token: "otp-0" } as const;

export const webauthnHandle = (account: SeededAccount): Uint8Array<ArrayBuffer> => seededHash("handle", account.index);

const keyId = (digits: string) => ({ digits, kid: base64urlEncode(hexToBytes(digits)) });

const activeKey = keyId("a1a1a1a1a1a1");
const retiredKey = keyId("b2b2b2b2b2b2");

/** The key ring's active key id. */
export const activeKeyId = activeKey.kid;

const sealedHex = (key: { readonly digits: string }, index: number): string => `${key.digits}${hex(index, 80)}`;

/** The sealed secret of `account`'s authenticator app under the active key. */
export const sealedSecret = (account: SeededAccount): Uint8Array<ArrayBuffer> => hexToBytes(sealedHex(activeKey, account.index));

/** The wrong codes counted on the subject's authenticator app and on its emailed codes. */
export const SUBJECT_GUESSES = 6;

/** When each account of `accountGroups.locked` had its emailed codes locked. */
export const LOCKED_AT = NOW - 2 * HOUR;

export const EMAIL_CHANGE_REQUESTED_AT = NOW - HOUR;

export const CHALLENGE_KEY = "live";
export const AUTH_CODE = "live-code";

/** The newest tombstone's `seq` for `counts`. */
export const newestTombstone = (counts: SeedCounts): number => counts.lapsed + counts.own;

type Cell = string | number | null;

interface SeedTable {
  readonly name: string;
  readonly hexColumns: readonly string[];
  readonly rows: readonly Readonly<Record<string, Cell>>[];
}

const plain = (id: string): string => id.replaceAll("-", "");

interface AccountTraits {
  readonly verified?: boolean;
  readonly admin?: boolean;
  readonly deactivated?: boolean;
  readonly from?: number;
}

const accountRow = (account: SeededAccount, { verified = true, admin = false, deactivated = false, from = ACCOUNT_FROM }: AccountTraits = {}) => ({
  id: plain(account.id),
  email: account.email,
  email_key: account.email,
  email_verified_at: verified ? from : null,
  webauthn_id: verified && account !== actors.plain ? hashHex("handle", account.index) : null,
  is_admin: admin ? 1 : 0,
  deactivated_at: deactivated ? NOW - DAY : null,
  created_at: from + account.index,
  updated_at: from + account.index,
  email_change_requested_at: account === actors.subject ? EMAIL_CHANGE_REQUESTED_AT : null,
});

const accountRows = ({ own, others, lapsed }: SeedCounts) => [
  ...[actors.subject, actors.enrolling, actors.appOnly, actors.passkeyOnly, actors.plain].map((account) => accountRow(account)),
  accountRow(actors.unverified, { verified: false }),
  accountRow(actors.deactivated, { deactivated: true }),
  accountRow(actors.admin, { admin: true }),
  accountRow(actors.secondAdmin, { admin: true }),
  ...range(own, (index) => accountRow(accountGroups.admins(index), { admin: true })),
  ...range(own, (index) => accountRow(accountGroups.deactivated(index), { deactivated: true })),
  ...range(own, (index) => accountRow(accountGroups.locked(index))),
  ...range(own, (index) => accountRow(accountGroups.unverified(index), { verified: false })),
  ...range(others, (index) => accountRow(accountGroups.others(index))),
  ...range(lapsed, (index) => accountRow(accountGroups.lapsed(index), { verified: false, from: LAPSED_ACCOUNT_FROM })),
];

const uri = (slug: string, path: string): string => JSON.stringify([`https://${slug}.example.test/${path}`]);

const clientRow = (client: SeededClient, state: { readonly disabled?: boolean; readonly previousSecret?: boolean } = {}) => ({
  id: plain(client.id),
  slug: client.slug,
  name: `App ${client.slug}`,
  redirect_uris: uri(client.slug, "callback"),
  post_logout_uris: uri(client.slug, "bye"),
  secret_hash: hashHex("secret", client.index),
  previous_secret_hash: state.previousSecret ? hashHex("previousSecret", client.index) : null,
  disabled_at: state.disabled ? NOW - DAY : null,
  access_policy: "open",
  default_role: CLIENT_ROLES[0],
  roles: JSON.stringify(CLIENT_ROLES),
  created_at: CLIENT_FROM,
  updated_at: CLIENT_FROM,
});

const clientRows = ({ own }: SeedCounts) => [
  clientRow(mainClient),
  ...range(own, (index) => clientRow(clientGroups.granted(index))),
  ...range(own, (index) => clientRow(clientGroups.inviting(index))),
  ...range(own, (index) => clientRow(clientGroups.flagged(index), index % 2 === 0 ? { disabled: true } : { previousSecret: true })),
];

const factorRow = (account: SeededAccount, kind: (typeof FACTOR_KINDS)[number], state: Readonly<Record<string, Cell>> = {}) => ({
  id: plain(factorId(account, kind)),
  user_id: plain(account.id),
  kind,
  secret: kind === "totp-app" ? sealedHex(activeKey, account.index) : null,
  last_counter: null,
  failed_attempts: 0,
  last_verified_at: null,
  confirmed_at: ACCOUNT_FROM,
  created_at: ACCOUNT_FROM,
  updated_at: ACCOUNT_FROM,
  failed_total: 0,
  locked_at: null,
  ...state,
});

const factorRows = ({ own, others }: SeedCounts) => [
  factorRow(actors.subject, "totp-app", { failed_total: SUBJECT_GUESSES, last_counter: 1 }),
  factorRow(actors.subject, "passkey"),
  factorRow(actors.subject, "recovery-code"),
  factorRow(actors.enrolling, "totp-app", { confirmed_at: null }),
  factorRow(actors.appOnly, "totp-app"),
  factorRow(actors.appOnly, "recovery-code"),
  factorRow(actors.passkeyOnly, "passkey"),
  factorRow(actors.passkeyOnly, "recovery-code"),
  ...range(own, (index) => factorRow(accountGroups.locked(index), "totp-app", { failed_total: AUTH_FACTOR_GUESS_CEILING })),
  ...range(others, (index) =>
    factorRow(accountGroups.others(index), "totp-app", { secret: sealedHex(retiredKey, index), last_verified_at: NOW - 90 * DAY }),
  ),
  ...range(Math.ceil(others / 2), (index) => factorRow(accountGroups.others(index * 2), "passkey")),
];

const PUBLIC_KEY_HEX = "c0".repeat(77);

const credentialRow = (account: SeededAccount, index: number) => ({
  id: plain(ownCredential(account, index).id),
  user_id: plain(account.id),
  credential_id: ownCredential(account, index).credentialId,
  public_key: PUBLIC_KEY_HEX,
  algorithm: -7,
  transports: JSON.stringify(["internal", "hybrid"]),
  label: "Laptop",
  created_at: ACCOUNT_FROM,
  updated_at: ACCOUNT_FROM,
});

const credentialRows = ({ own, others }: SeedCounts) => [
  ...range(own, (index) => credentialRow(actors.subject, index)),
  credentialRow(actors.passkeyOnly, 0),
  ...range(Math.ceil(others / 2), (index) => credentialRow(accountGroups.others(index * 2), 0)),
];

const linkRow = (account: SeededAccount, index: number) => ({
  id: plain(ownLink(account, index).id),
  user_id: plain(account.id),
  provider: ownLink(account, index).provider,
  subject: ownLink(account, index).subject,
  created_at: ACCOUNT_FROM,
  updated_at: ACCOUNT_FROM,
});

const linkRows = ({ own, others }: SeedCounts) => [
  ...range(own, (index) => linkRow(actors.subject, index)),
  ...range(others, (index) => linkRow(accountGroups.others(index), 0)),
];

const tokenRow = (account: SeededAccount, index: number, revokedAt: number | null = null) => ({
  id: plain(ownToken(account, index).id),
  user_id: plain(account.id),
  token_hash: hashHex("token", ownIndex(account, index)),
  label: "Deploy key",
  scopes: JSON.stringify(["deploy:write", "logs:read"]),
  expires_at: null,
  last_used_at: null,
  revoked_at: revokedAt,
  created_at: ACCOUNT_FROM,
});

const tokenRows = ({ own, others, lapsed }: SeedCounts) => [
  ...busyAccounts.flatMap((account) => range(own, (index) => tokenRow(account, index))),
  ...range(others, (index) => tokenRow(accountGroups.others(index), 0)),
  ...range(lapsed, (index) => tokenRow(accountGroups.others(index % others), 1 + Math.floor(index / others), NOW - 60 * DAY)),
];

const sessionRow = (index: number, account: SeededAccount, from: number, lastSeenAt: number) => ({
  id: plain(idAt("session", index, from)),
  token_hash: hashHex("session", index),
  user_id: plain(account.id),
  device: "Firefox on Linux",
  signed_in_at: from,
  last_seen_at: lastSeenAt,
  expires_at: from + AUTH_SESSION_MAX_MS,
});

const sessionRows = ({ own, others, lapsed }: SeedCounts) => [
  ...busyAccounts.flatMap((account) =>
    range(own, (index) => sessionRow(ownIndex(account, index), account, SESSION_FROM, index === 1 ? NOW - 6 * HOUR : NOW - 1_000)),
  ),
  ...range(others, (index) => sessionRow(100_000 + index, accountGroups.others(index), OTHER_SESSION_FROM, NOW - 1_000)),
  ...range(others, (index) => sessionRow(200_000 + index, accountGroups.others(index), IDLE_SESSION_FROM, IDLE_SESSION_FROM + HOUR)),
  ...range(lapsed, (index) => sessionRow(300_000 + index, accountGroups.others(index % others), LAPSED_SESSION_FROM, LAPSED_SESSION_FROM)),
];

const childRow = (index: number, client: SeededClient, parentId: string, lastSeenAt = NOW - 1_000) => ({
  id: plain(idAt("child", index, SESSION_FROM)),
  token_hash: hashHex("child", index),
  client_id: plain(client.id),
  parent_id: plain(parentId),
  signed_in_at: SESSION_FROM,
  last_seen_at: lastSeenAt,
});

const childRows = ({ own, others }: SeedCounts) => [
  ...busyAccounts.flatMap((account) =>
    range(own, (index) =>
      childRow(ownIndex(account, index), mainClient, ownSession(account, index).id, index === 1 ? NOW - 6 * HOUR : NOW - 1_000),
    ),
  ),
  ...range(own, (index) => childRow(100_000 + index, clientGroups.granted(index), ownSession(actors.subject, 0).id)),
  ...range(others, (index) => childRow(200_000 + index, clientGroups.inviting(0), otherSessionId(index))),
];

const eventRow = (id: string, account: SeededAccount, index: number, at: number) => ({
  id: plain(id),
  user_id: plain(account.id),
  type: "sessions-revoked",
  factor_kind: null,
  session_id: null,
  admin_id: index % 2 === 0 ? plain(actors.admin.id) : null,
  at,
});

const eventRows = ({ own, others, lapsed }: SeedCounts) => [
  ...busyAccounts.flatMap((account) => range(own, (index) => eventRow(ownEventId(account, index), account, index, EVENT_FROM))),
  ...range(others, (index) => eventRow(idAt("event", 100_000 + index, EVENT_FROM), accountGroups.others(index), index, EVENT_FROM)),
  ...range(lapsed, (index) => eventRow(idAt("event", 200_000 + index, LAPSED_FROM), accountGroups.others(index % others), index, LAPSED_FROM)),
];

const recoveryRows = ({ codes }: SeedCounts) =>
  [actors.subject, actors.appOnly, actors.passkeyOnly].flatMap((account) =>
    range(codes, (index) => [
      { kind: "code" as const, staged: 0, index },
      { kind: "stagedCode" as const, staged: 1, index },
    ])
      .flat()
      .map(({ kind, staged, index }) => ({
        id: plain(idAt(kind, ownIndex(account, index), ACCOUNT_FROM)),
        user_id: plain(account.id),
        code_hash: hashHex(kind, index),
        staged,
        created_at: ACCOUNT_FROM,
      })),
  );

const otpStateRow = (account: SeededAccount, index: number, expiresAt: number) => ({
  user_id: plain(account.id),
  binding: hashHex("binding", index),
  token: `otp-${index}`,
  issued_at: NOW - HOUR,
  expires_at: expiresAt,
});

const LAPSED_BINDING = 99;

const otpStateRows = ({ own, pendingOtp, lapsed }: SeedCounts) => [
  ...range(1 + pendingOtp, (index) => otpStateRow(actors.subject, index, NOW + HOUR)),
  otpStateRow(actors.subject, LAPSED_BINDING, NOW - 1),
  ...range(own, (index) => otpStateRow(accountGroups.locked(index), 0, NOW + HOUR)),
  ...range(lapsed, (index) => otpStateRow(accountGroups.lapsed(index), 0, NOW - DAY)),
];

const otpBudgetRows = ({ own, others }: SeedCounts) => [
  { user_id: plain(actors.subject.id), last_issued_at: NOW - HOUR, failed_total: SUBJECT_GUESSES, locked_at: null },
  ...range(own, (index) => ({
    user_id: plain(accountGroups.locked(index).id),
    last_issued_at: NOW - 3 * HOUR,
    failed_total: AUTH_OTP_GUESS_CEILING,
    locked_at: LOCKED_AT,
  })),
  ...range(others, (index) => ({ user_id: plain(accountGroups.others(index).id), last_issued_at: NOW - DAY, failed_total: 0, locked_at: null })),
];

const grantRow = (account: SeededAccount, client: SeededClient) => ({
  user_id: plain(account.id),
  client_id: plain(client.id),
  role: CLIENT_ROLES[0],
  created_at: CLIENT_FROM,
  updated_at: CLIENT_FROM,
});

const grantRows = ({ own, others }: SeedCounts) => [
  grantRow(actors.subject, mainClient),
  grantRow(actors.unverified, mainClient),
  ...range(own, (index) => grantRow(actors.subject, clientGroups.granted(index))),
  ...range(own, (index) => grantRow(accountGroups.others(index), mainClient)),
  ...range(others, (index) => grantRow(accountGroups.others(index), clientGroups.inviting(0))),
];

const INVITATION_TTL = 30 * DAY;

const invitationRow = (index: number, client: SeededClient, email: string, from = INVITED_FROM) => ({
  id: plain(idAt("invitation", index, from)),
  client_id: plain(client.id),
  email_key: email,
  role: CLIENT_ROLES[0],
  admin_id: plain(actors.admin.id),
  created_at: from,
  expires_at: from + INVITATION_TTL,
});

const invitationRows = ({ own, others, lapsedIssuer }: SeedCounts) => [
  ...range(own, (index) => invitationRow(index, mainClient, `invited-${index}@example.test`)),
  ...range(own, (index) => invitationRow(10_000 + index, clientGroups.inviting(index), actors.subject.email)),
  ...range(others, (index) => invitationRow(20_000 + index, clientGroups.inviting(0), `invited-${index}@example.test`)),
  ...range(lapsedIssuer, (index) => invitationRow(30_000 + index, clientGroups.granted(1), `invited-${index}@example.test`, LAPSED_FROM)),
];

const clientEventRow = (id: string, client: SeededClient, index: number, at: number) => ({
  id: plain(id),
  client_id: plain(client.id),
  user_id: null,
  admin_id: index % 2 === 0 ? plain(actors.admin.id) : null,
  action: "client-updated",
  at,
});

const clientEventRows = ({ own, others, lapsedIssuer }: SeedCounts) => [
  ...range(own, (index) => clientEventRow(mainClientEventId(index), mainClient, index, EVENT_FROM)),
  ...range(others, (index) => clientEventRow(idAt("clientEvent", 100_000 + index, EVENT_FROM), clientGroups.inviting(0), index, EVENT_FROM)),
  ...range(lapsedIssuer, (index) => clientEventRow(idAt("clientEvent", 200_000 + index, LAPSED_FROM), clientGroups.granted(1), index, LAPSED_FROM)),
];

const tombstoneRows = ({ own, lapsed }: SeedCounts) =>
  range(lapsed + own, (index) => ({
    seq: index + 1,
    user_id: plain(idAt("account", 900_000 + index, LAPSED_FROM)),
    deleted_at: index < lapsed ? LAPSED_FROM : NOW - DAY,
    admin_id: index % 2 === 0 ? plain(actors.admin.id) : null,
  }));

const challengeValue = JSON.stringify({ challenge: "challenge", sessionId: ownSession(actors.subject, 0).id, userId: actors.subject.id });

const challengeRows = async ({ others, lapsed }: SeedCounts) => [
  { key: ephemeralKey("auth:challenge", CHALLENGE_KEY), value: challengeValue, expires_at: NEVER_LAPSES },
  {
    key: await deriveAuthCodeKey(AUTH_CODE),
    value: JSON.stringify({ clientId: mainClient.id, userId: actors.subject.id, sessionId: ownSession(actors.subject, 0).id }),
    expires_at: NEVER_LAPSES,
  },
  ...range(others, (index) => ({ key: ephemeralKey("auth:challenge", `other-${index}`), value: challengeValue, expires_at: NEVER_LAPSES })),
  ...range(lapsed, (index) => ({ key: ephemeralKey("auth:challenge", `lapsed-${index}`), value: challengeValue, expires_at: NOW - 1 })),
];

const nonceRows = ({ others, lapsed }: SeedCounts) => [
  ...range(others, (index) => ({ key: ephemeralKey("auth:nonce", `other-${index}`), expires_at: NEVER_LAPSES })),
  ...range(lapsed, (index) => ({ key: ephemeralKey("auth:nonce", `lapsed-${index}`), expires_at: NOW - 1 })),
];

const buildSeedTables = async (counts: SeedCounts): Promise<readonly SeedTable[]> => [
  // First, so emptied last: emptying the accounts logs a tombstone for each.
  { name: "auth_user_tombstones", hexColumns: ["user_id", "admin_id"], rows: tombstoneRows(counts) },
  { name: "auth_users", hexColumns: ["id", "webauthn_id"], rows: accountRows(counts) },
  { name: "auth_clients", hexColumns: ["id", "secret_hash", "previous_secret_hash"], rows: clientRows(counts) },
  { name: "auth_factors", hexColumns: ["id", "user_id", "secret"], rows: factorRows(counts) },
  { name: "auth_credentials", hexColumns: ["id", "user_id", "public_key"], rows: credentialRows(counts) },
  { name: "auth_identity_links", hexColumns: ["id", "user_id"], rows: linkRows(counts) },
  { name: "auth_access_tokens", hexColumns: ["id", "user_id", "token_hash"], rows: tokenRows(counts) },
  { name: "auth_sessions", hexColumns: ["id", "token_hash", "user_id"], rows: sessionRows(counts) },
  { name: "auth_client_sessions", hexColumns: ["id", "token_hash", "client_id", "parent_id"], rows: childRows(counts) },
  { name: "auth_security_events", hexColumns: ["id", "user_id", "session_id", "admin_id"], rows: eventRows(counts) },
  { name: "auth_recovery_codes", hexColumns: ["id", "user_id", "code_hash"], rows: recoveryRows(counts) },
  { name: "auth_otp_state", hexColumns: ["user_id", "binding"], rows: otpStateRows(counts) },
  { name: "auth_otp_budget", hexColumns: ["user_id"], rows: otpBudgetRows(counts) },
  { name: "auth_client_grants", hexColumns: ["user_id", "client_id"], rows: grantRows(counts) },
  { name: "auth_client_invitations", hexColumns: ["id", "client_id", "admin_id"], rows: invitationRows(counts) },
  { name: "auth_client_events", hexColumns: ["id", "client_id", "user_id", "admin_id"], rows: clientEventRows(counts) },
  { name: "auth_challenges", hexColumns: [], rows: await challengeRows(counts) },
  { name: "auth_nonces", hexColumns: [], rows: nonceRows(counts) },
];

type SeedSize = keyof typeof SEED_COUNTS;

const stagedName = (size: SeedSize, table: string): string => `seed_${size}_${table}`;

const insertInto = ({ name, hexColumns, rows }: SeedTable): string => {
  const columns = Object.keys(rows[0] ?? {});
  const values = columns.map((column) => (hexColumns.includes(column) ? `unhex(value ->> '${column}')` : `value ->> '${column}'`));
  return `INSERT INTO ${name} (${columns.join(", ")}) SELECT ${values.join(", ")} FROM json_each(?)`;
};

const emptying = (tables: readonly SeedTable[]): string[] => tables.toReversed().map(({ name }) => `DELETE FROM ${name}`);

const copying = (tables: readonly SeedTable[], size: SeedSize): string[] =>
  tables.map(({ name }) => `INSERT INTO ${name} SELECT * FROM ${stagedName(size, name)}`);

const runAll = async (db: D1Database, statements: readonly string[]): Promise<void> => {
  await db.batch(statements.map((statement) => db.prepare(statement)));
};

/** An auth and issuer database that empties and fills by copying each data set from tables staged beside it, which costs a fraction of applying the migrations and sending the rows for every run. */
export async function openSeededAuthD1(): Promise<{ readonly d1: TestD1; readonly seed: (size: SeedSize) => Promise<void> }> {
  const d1 = await openAuthD1({ issuer: true });
  const db = d1.binding;
  const staged = { small: await buildSeedTables(SEED_COUNTS.small), large: await buildSeedTables(SEED_COUNTS.large) };
  for (const size of ["small", "large"] as const) {
    await db.batch(staged[size].map((table) => db.prepare(insertInto(table)).bind(JSON.stringify(table.rows))));
    await runAll(db, [
      ...staged[size].map(({ name }) => `CREATE TABLE ${stagedName(size, name)} AS SELECT * FROM ${name}`),
      ...emptying(staged[size]),
    ]);
  }
  return { d1: { ...d1, reset: () => runAll(db, emptying(staged.small)) }, seed: (size) => runAll(db, copying(staged[size], size)) };
}
