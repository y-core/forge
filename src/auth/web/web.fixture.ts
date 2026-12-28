import type { Middleware } from "@remix-run/fetch-router";

import type { MiddlewareContribution } from "../../app/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { TURNSTILE_FIELD_DEFAULT } from "../../form/constants";
import { TURNSTILE_TEST_KEYS } from "../../form/turnstile-keys.dev";
import { jsx } from "../../render/jsx/jsx-runtime";
import { err, ok } from "../../result/result";
import { createSignedCookie } from "../../session/cookie";
import { sessionCtx } from "../../session/session";
import { sql } from "../../storage/db/sql";
import { generateUuidv7 } from "../../storage/db/uuid";
import { readQrCode } from "../../ui/core/qr-code.fixture";
import type { ForgeIcon } from "../../ui/core/types";
import { AUTH_OTP_COOLDOWN_MS, AUTH_OTP_DIGITS, AUTH_OTP_TTL_MS, AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS } from "../config";
import { AuthStoreError } from "../errors";
import { createFactorRegistry } from "../factors/registry";
import type {
  AuthFactorRegistry,
  AuthFactorResolution,
  AuthFactorService,
  AuthIdentifyingFactorService,
  AuthSecondFactorKind,
  AuthSecondFactorOffering,
  AuthSecondFactorService,
  EnrollableFactorService,
  RecoveryCodeFactorService,
  TotpAppFactorService,
} from "../factors/types";
import type { AuthEmailChangeFlow, AuthOtpUnlockFlow, AuthSecurityNotices, AuthSigninFlow, AuthSignupFlow } from "../flows/types";
import { authSessionBounds } from "../stores/sessions";
import type { AuthSessionStoreOptions } from "../stores/types";
import type {
  AdminUserStore,
  AuthCredential,
  AuthFactor,
  AuthFactorKind,
  AuthSecurityEvent,
  AuthSecurityEventStore,
  AuthSecurityNotice,
  AuthSessionRecord,
  AuthSessionStore,
  AuthUser,
  CredentialStore,
  FactorStore,
  RecoveryCodeStore,
  UserStore,
} from "../types";
import { defineApproval } from "./approval";
import { createAuthGuards, requireAuth, signApprovalCode } from "./guards";
import { authCtx, establishAuthSession, markApproval, markAuthStepUp } from "./identity";
import { createAuthPaths } from "./paths";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type {
  Approval,
  ApprovalOptions,
  AuthAdminGuardOptions,
  AuthIconName,
  AuthRequestServices,
  AuthRequestServicesResolver,
  AuthTurnstileOptions,
  AuthConsoleOptions,
  AuthWebOptions,
  AuthWebPaths,
} from "./types";
import type { AuthIdentity } from "./types";

interface AuthFactorAssignment {
  /** How the assignment reads in a cell label, e.g. `mandatory:totp-app`. */
  readonly label: string;
  /** The offered kinds made mandatory; the rest are optional. */
  readonly mandatory: readonly AuthSecondFactorKind[];
}

interface AuthFactorCell {
  /** How the cell reads in a failure message, e.g. `passkey+totp-app / mandatory:totp-app`. */
  readonly label: string;
  /** The second factors offered, in listing order; empty for a deployment offering none. */
  readonly kinds: readonly AuthSecondFactorKind[];
  readonly assignment: AuthFactorAssignment;
  readonly registry: AuthFactorRegistry;
}

interface AuthFactorChoices {
  /** The one factor that starts a sign-in. Never `totp-app`. */
  readonly primary: AuthFactorKind;
  /** Factors that can satisfy a step-up, in offered order. */
  readonly stepUp: readonly AuthFactorKind[];
  /** Factors a user enrolls in deliberately, in offered order. */
  readonly enrollable: readonly AuthFactorKind[];
}

function rx(literal: string): string {
  return literal.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function openingOf(html: string, selector: string): RegExpExecArray | null {
  return new RegExp(`<[a-z][a-z0-9-]*[^>]*\\s${rx(selector)}(?=[\\s>=])[^>]*>`).exec(html);
}

/** The opening tag of the first element whose attributes include `selector`, or `""`. @internal */
export function tagOf(html: string, selector: string): string {
  return openingOf(html, selector)?.[0] ?? "";
}

/** `selectors` in the document order of the first element each one matches, one matching none dropped. @internal */
export function documentOrderOf(html: string, ...selectors: string[]): string[] {
  const opened = selectors.flatMap((selector) => {
    const at = openingOf(html, selector)?.index;
    return at === undefined ? [] : [{ selector, at }];
  });
  return opened.sort((a, b) => a.at - b.at).map(({ selector }) => selector);
}

/** The value `attr` carries on the first element whose attributes include `selector`, or `""`. @internal */
export function attrOf(html: string, selector: string, attr: string): string {
  return new RegExp(`\\s${rx(attr)}="([^"]*)"`).exec(tagOf(html, selector))?.[1] ?? "";
}

/** Every attribute of the first element whose attributes include `selector`, name to exact value. @internal */
export function attrsOf(html: string, selector: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of tagOf(html, selector).matchAll(/\s([a-z][a-z0-9:-]*)(?:="([^"]*)")?/g)) {
    attrs[match[1] as string] = match[2] ?? "";
  }
  return attrs;
}

/** Every whole `tag` element whose attributes include `selector`, nesting included, in document order. @internal */
export function elementsOf(html: string, tag: string, selector: string): string[] {
  const opening = new RegExp(`<${tag}(?=[\\s>])[^>]*\\s${rx(selector)}(?=[\\s>=])[^>]*>`, "g");
  const found: string[] = [];

  for (const start of [...html.matchAll(opening)]) {
    const from = start.index;
    if (found.some((element) => html.indexOf(element) <= from && from < html.indexOf(element) + element.length)) continue;

    let depth = 0;
    let cursor = from;
    const boundary = new RegExp(`<${tag}(?=[\\s>])[^>]*>|</${tag}>`, "g");
    boundary.lastIndex = from;
    for (let match = boundary.exec(html); match !== null; match = boundary.exec(html)) {
      depth += match[0].startsWith(`</`) ? -1 : 1;
      cursor = match.index + match[0].length;
      if (depth === 0) break;
    }
    if (depth === 0) found.push(html.slice(from, cursor));
  }
  return found;
}

/** The first whole `tag` element whose attributes include `selector`, children included, or `""`. @internal */
export function elementOf(html: string, tag: string, selector: string): string {
  return elementsOf(html, tag, selector)[0] ?? "";
}

/** The exact inner markup of the first such element, or `""`. @internal */
export function textOf(html: string, tag: string, selector: string): string {
  return elementOf(html, tag, selector).replace(new RegExp(`^<${tag}[^>]*>|</${tag}>$`, "g"), "");
}

/** The authenticator-app key a setup page offers to copy, ungrouped, or `""` where the page shows none. @internal */
export function totpSecretOf(html: string): string {
  return attrOf(html, 'data-ref="totp-copy"', "data-copy-value");
}

/** The `otpauth://` URI a setup page's QR code encodes, read back out of the symbol, or `""` where the page shows none. @internal */
export function totpUriOf(html: string): string {
  return tagOf(html, 'data-ref="totp-qr"') === "" ? "" : readQrCode(html);
}

/** The recovery codes a codes page shows, in order, or `[]` where it shows none. @internal */
export function recoveryCodesOf(html: string): string[] {
  return [...elementOf(html, "ul", 'data-ref="recovery-codes"').matchAll(/<li>([^<]*)<\/li>/g)].map((match) => match[1] ?? "");
}

/** Every value `attr` takes across `html`, in document order. @internal */
export function valuesOf(html: string, attr: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${rx(attr)}="([^"]*)"`, "g"))].map((match) => match[1] ?? "");
}

/** The class on an `AuthStep` heading, which a spec reading a page's heading selects it by. @internal */
export const AUTH_STEP_HEADING_CLASS = "text-xl font-semibold tracking-tight text-balance text-foreground";

/** A display string carrying every character the renderer escapes. @internal */
export const HOSTILE_TEXT = `Ada & "Bob" <script>'x'`;

/** `HOSTILE_TEXT` exactly as the renderer emits it in a text node or an attribute value. @internal */
export const HOSTILE_TEXT_ESCAPED = "Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;";

/** The key ring every web unit signs its session cookie and its approvals with. @internal */
export const fakeWebRing = await importKeyRing(["3e8f0241998536b82050a9b2cdb21c47ee4215e1bd4ec7a04ec2ad348757f370"]);

/** The session cookie every web unit mounts `createSessionMiddleware` with. @internal */
export const fakeSessionCookie = createSignedCookie("__session", { path: "/", ring: fakeWebRing, lifetime: 31_536_000 });

const AUTH_EXPLICIT_FACTORS: readonly AuthFactorKind[] = ["passkey", "recovery-code", "totp-app"];

/** Every second-factor offering the factor matrix crosses, in listing order; empty is a deployment offering none. @internal */
export const AUTH_FACTOR_SETS: readonly (readonly AuthSecondFactorKind[])[] = [[], ["passkey"], ["totp-app"], ["passkey", "totp-app"]];

/** Every mandatory/optional assignment the factor matrix crosses `kinds` with: each subset of them made mandatory, all-optional first. @internal */
export function authFactorAssignments(kinds: readonly AuthSecondFactorKind[]): AuthFactorAssignment[] {
  const subsets = kinds.reduce<AuthSecondFactorKind[][]>((built, kind) => [...built, ...built.map((subset) => [...subset, kind])], [[]]);
  return subsets.map((mandatory) => ({ label: mandatory.length === 0 ? "optional" : `mandatory:${mandatory.join("+")}`, mandatory }));
}

/** A factor service standing in for `kind`, carrying that kind's real capabilities and enrollment style. @internal */
export function createFakeFactorService(kind: "email-otp"): AuthIdentifyingFactorService;
export function createFakeFactorService(kind: "totp-app"): TotpAppFactorService;
export function createFakeFactorService<kind extends AuthSecondFactorKind | "recovery-code">(kind: kind): EnrollableFactorService<kind>;
export function createFakeFactorService(kind: AuthFactorKind): AuthFactorService;
export function createFakeFactorService(kind: AuthFactorKind): AuthFactorService {
  const base = {
    kind,
    capabilities: { stepUp: true },
    challengeTtlMs: AUTH_OTP_TTL_MS,
    codeDigits: kind === "passkey" || kind === "recovery-code" ? null : AUTH_OTP_DIGITS,
    codePeriodSeconds: null,
    reissueAfterMs: kind === "email-otp" ? AUTH_OTP_COOLDOWN_MS : null,
    createChallenge: async () => err("unavailable" as const),
    verifyChallenge: async () => err("unrecognized" as const),
    listEnrollments: async () => ok([] as readonly AuthFactor[]),
  };
  if (!AUTH_EXPLICIT_FACTORS.includes(kind)) return { ...base, enrollment: "implicit" };
  return {
    ...base,
    enrollment: "explicit",
    beginEnrollment: async () => err("unavailable" as const),
    completeEnrollment: async () => err("unrecognized" as const),
    ...(kind === "totp-app" ? { peekEnrollment: async () => ok(null) } : {}),
  };
}

/** The recovery-code factor with no code count behind it. @internal */
export function createFakeRecoveryCodeService(): RecoveryCodeFactorService {
  return createFakeFactorService("recovery-code") as RecoveryCodeFactorService;
}

interface FakeFactorEnrollment {
  readonly kind: AuthFactorKind;
  /** `null` is an enrollment begun and never confirmed. Defaults to `1`. */
  readonly confirmedAt?: number | null;
  /** Defaults to `1`. */
  readonly createdAt?: number;
  /** When its wrong guesses locked it. Defaults to `null`. */
  readonly lockedAt?: number | null;
}

interface FakeFactorStoreOptions {
  /** Fails every read the store answers. */
  readonly down?: boolean;
  /** Called on every read the store answers, before it answers. */
  readonly onRead?: () => void;
}

/** A factor store holding `enrolled` and nothing else. @internal */
export function createFakeFactorStore(
  enrolled: readonly (AuthFactorKind | FakeFactorEnrollment)[],
  { down = false, onRead = () => {} }: FakeFactorStoreOptions = {},
): FactorStore {
  const rows = enrolled.map((entry, index) => {
    const { kind, confirmedAt = 1, createdAt = 1, lockedAt = null } = typeof entry === "string" ? { kind: entry } : entry;
    return {
      id: `f${index}`,
      userId: "u1",
      kind,
      secret: null,
      lastCounter: null,
      failedAttempts: 0,
      failedTotal: 0,
      lockedAt,
      lastVerifiedAt: null,
      confirmedAt,
      createdAt,
      updatedAt: createdAt,
    };
  });
  const read = <T>(answer: () => T) => {
    onRead();
    return down ? err(new AuthStoreError("unavailable", "fakeFactorStore")) : ok(answer());
  };
  return {
    listByUser: async () => read(() => rows),
    find: async (_userId, kind) => read(() => rows.find((row) => row.kind === kind) ?? null),
    listConfirmedKinds: async (_userId, kinds) =>
      read(() => rows.filter((row) => row.confirmedAt !== null && kinds.includes(row.kind)).map((row) => row.kind)),
    enroll: async () => err(new Error("fakeFactorStore: enroll is not part of the view fixture") as never),
    confirm: async () => ok(true),
    countAttempt: async (userId, kind) =>
      ok({ factor: rows.find((row) => row.userId === userId && row.kind === kind) ?? null, lockStarted: false }),
    recordVerification: async () => ok(true),
    replaceSecret: async () => ok(true),
    countSecretsNotUnder: async () => ok(0),
    remove: async () => ok("changed" as const),
  };
}

interface FakeRecoveryCode {
  readonly userId: string;
  readonly hash: string;
  staged: boolean;
  usedAt: number | null;
}

/** A recovery-code store held in memory, whose staging, commit and single-use consumption behave as the real one's. @internal */
export function createFakeRecoveryCodeStore(): RecoveryCodeStore {
  let codes: FakeRecoveryCode[] = [];
  const hex = (hash: Uint8Array<ArrayBuffer>) => [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    stage: async (userId, hashes) => {
      codes = [
        ...codes.filter((code) => !(code.userId === userId && code.staged)),
        ...hashes.map((hash) => ({ userId, hash: hex(hash), staged: true, usedAt: null })),
      ];
      return ok(undefined);
    },
    holdsStaged: async (userId, hash) => ok(codes.some((code) => code.userId === userId && code.staged && code.hash === hex(hash))),
    commit: async (userId, _factorId, hash) => {
      if (!codes.some((code) => code.userId === userId && code.staged && code.hash === hex(hash))) return ok(false);
      codes = codes.filter((code) => !(code.userId === userId && !code.staged));
      for (const code of codes) if (code.userId === userId) code.staged = false;
      return ok(true);
    },
    consume: async (userId, _factorId, hash, at) => {
      const code = codes.find((held) => held.userId === userId && !held.staged && held.usedAt === null && held.hash === hex(hash));
      if (code === undefined) return ok({ consumed: false, guesses: null });
      code.usedAt = at;
      return ok({ consumed: true, guesses: null });
    },
    remaining: async (userId) => ok(codes.filter((code) => code.userId === userId && !code.staged && code.usedAt === null).length),
  };
}

/** A second-factor offering of `offered`, those of `mandatory` kind mandatory and the rest optional, with `recovery` beside it; an empty `offered` throws. @internal */
export function createFakeSecondFactorOffering(
  offered: readonly (AuthSecondFactorKind | AuthSecondFactorService)[],
  mandatory: readonly AuthSecondFactorKind[] = [],
  recovery: RecoveryCodeFactorService = createFakeRecoveryCodeService(),
): AuthSecondFactorOffering {
  const [first, ...rest] = offered.map((entry) => {
    const service = typeof entry === "string" ? createFakeFactorService(entry) : entry;
    return { service, requirement: mandatory.includes(service.kind) ? ("mandatory" as const) : ("optional" as const) };
  });
  if (first === undefined) throw new Error("fakeSecondFactorOffering: offer at least one second factor");
  return { offered: [first, ...rest], recovery };
}

/** A registry offering email-OTP as primary and `kinds` as second factors, those in `mandatory` mandatory, with `recovery-code` beside them. @internal */
export function createFakeFactorRegistry(
  kinds: readonly AuthSecondFactorKind[],
  mandatory: readonly AuthSecondFactorKind[] = [],
  store: FactorStore = createFakeFactorStore([]),
  build: typeof createFactorRegistry = createFactorRegistry,
): AuthFactorRegistry {
  const primary = createFakeFactorService("email-otp");
  return build(store, kinds.length === 0 ? { primary } : { primary, second: createFakeSecondFactorOffering(kinds, mandatory) });
}

/** Every second-factor offering crossed with each of its mandatory/optional assignments, in a stable order, resolving against `enrolled`. @internal */
export function authFactorGrid(enrolled: readonly AuthFactorKind[] = []): AuthFactorCell[] {
  const store = createFakeFactorStore(enrolled);
  return AUTH_FACTOR_SETS.flatMap((kinds) =>
    authFactorAssignments(kinds).map((assignment) => ({
      label: `${kinds.length === 0 ? "none" : kinds.join("+")} / ${assignment.label}`,
      kinds,
      assignment,
      registry: createFakeFactorRegistry(kinds, assignment.mandatory, store),
    })),
  );
}

/** The choices `cell` offers a view. @internal */
export function factorChoices(cell: AuthFactorCell): AuthFactorChoices {
  const { primary, seconds, recovery } = cell.registry;
  const kinds = [...seconds, ...(recovery === null ? [] : [recovery])].map((service) => service.kind);
  return { primary: primary.kind, stepUp: kinds, enrollable: kinds };
}

/** What `cell` demands of a user holding the grid's enrollments, or `null` when the store refuses. @internal */
export async function factorDemand(cell: AuthFactorCell): Promise<AuthFactorResolution | null> {
  const resolved = await cell.registry.resolve("u1");
  return resolved.ok ? resolved.data : null;
}

/** One user row, with every field a store would have filled in. @internal */
export function createFakeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u1",
    email: "ada@example.com",
    emailKey: "ada@example.com",
    emailVerifiedAt: 1,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

/** One registered credential row. @internal */
export function createFakeAuthCredential(overrides: Partial<AuthCredential> = {}): AuthCredential {
  return {
    id: "c1",
    userId: "u1",
    credentialId: "cred-1",
    publicKey: new Uint8Array(1) as Uint8Array<ArrayBuffer>,
    algorithm: -7,
    signCount: 0,
    transports: [],
    backupEligible: false,
    backedUp: false,
    label: "Laptop",
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

/** A user store reading `users`, accepting every write but `create`, which it refuses. @internal */
export function createFakeAuthUserStore(users: readonly AuthUser[]): UserStore {
  const find = (predicate: (user: AuthUser) => boolean) => users.find(predicate) ?? null;
  return {
    findById: async (id) => ok(find((user) => user.id === id)),
    findByEmailKey: async (emailKey) => ok(find((user) => user.emailKey === emailKey)),
    findByWebAuthnId: async () => ok(null),
    create: async () => err(new Error("fakeAuthUserStore: create is not part of this fixture") as never),
    setWebAuthnIdIfAbsent: async () => ok(null),
    markEmailVerified: async () => ok(true),
    changeEmail: async () => ok(true),
    claimEmailChange: async () => ok(true),
  };
}

type FakeAuthSessionRow = AuthSessionRecord & { readonly userId: string };

/** An in-memory session store holding rows by token hash, refusing nothing, and holding them to `options`' lifetimes as the real store does. @internal */
export function createFakeAuthSessionStore(
  users: readonly AuthUser[],
  rows: Map<string, FakeAuthSessionRow> = new Map(),
  options?: AuthSessionStoreOptions,
): AuthSessionStore & { readonly rows: Map<string, FakeAuthSessionRow> } {
  const { absoluteLifetimeMs, idleTimeoutMs, touchIntervalMs } = authSessionBounds(options);
  return {
    rows,
    create: async (input, replaces) => {
      if (replaces !== null) rows.delete(bytesToHex(replaces));
      rows.set(bytesToHex(input.tokenHash), {
        userId: input.userId,
        id: generateUuidv7(),
        signedInAt: input.signedInAt,
        expiresAt: input.signedInAt + absoluteLifetimeMs,
        lastSeenAt: input.signedInAt,
        stepUpAt: input.stepUp?.at ?? null,
        stepUpKind: input.stepUp?.kind ?? null,
        device: input.device ?? null,
      });
      return ok(undefined);
    },
    resolve: async (tokenHash, at) => {
      const row = rows.get(bytesToHex(tokenHash));
      const user = row === undefined ? undefined : users.find((held) => held.id === row.userId);
      if (row === undefined || user === undefined || row.expiresAt <= at || user.deactivatedAt !== null) return ok(null);
      if (idleTimeoutMs !== null && row.lastSeenAt <= at - idleTimeoutMs) return ok(null);
      if (at - row.lastSeenAt >= touchIntervalMs) rows.set(bytesToHex(tokenHash), { ...row, lastSeenAt: at });
      const { userId: _owner, ...session } = row;
      return ok({ user: { id: user.id, email: user.email, isAdmin: user.isAdmin }, session });
    },
    rotate: async (replaces, tokenHash, stepUp) => {
      const previous = bytesToHex(replaces);
      const row = rows.get(previous);
      if (row === undefined) return ok(false);
      rows.delete(previous);
      rows.set(bytesToHex(tokenHash), stepUp === undefined ? row : { ...row, stepUpAt: stepUp.at, stepUpKind: stepUp.kind });
      return ok(true);
    },
    remove: async (tokenHash) => ok(rows.delete(bytesToHex(tokenHash))),
    listByUser: async (userId, at) =>
      ok(
        [...rows.values()]
          .filter((row) => row.userId === userId && row.expiresAt > at && (idleTimeoutMs === null || row.lastSeenAt > at - idleTimeoutMs))
          .sort((left, right) => right.signedInAt - left.signedInAt)
          .map(({ userId: _owner, ...session }) => session),
      ),
    revoke: async (userId, sessionId, _at, origin) => {
      const spared = origin.sessionTokenHash === null ? null : bytesToHex(origin.sessionTokenHash);
      const doomed = [...rows].find(([key, row]) => row.userId === userId && row.id === sessionId && key !== spared);
      return ok(doomed !== undefined && rows.delete(doomed[0]));
    },
    revokeOthers: async (userId, _at, origin) => {
      const spared = origin.sessionTokenHash === null ? null : bytesToHex(origin.sessionTokenHash);
      const doomed = [...rows].filter(([key, row]) => row.userId === userId && key !== spared).map(([key]) => key);
      for (const key of doomed) rows.delete(key);
      return ok(doomed.length);
    },
  };
}

/** Middleware signing `userId` in on this request's session through the real `establishAuthSession` at `signedInAt`, stepped up at `stepUpAt` when given. @internal */
export function signedInSession(sessions: AuthSessionStore, userId: string, stepUpAt?: number, signedInAt?: number): Middleware {
  return async (context, next) => {
    const session = sessionCtx.get(context);
    const now = signedInAt ?? Date.now();
    const established = await establishAuthSession(session, sessions, userId, now, now, { kind: "email-otp" });
    if (!established.ok) throw established.error;
    if (stepUpAt !== undefined) {
      const marked = await markAuthStepUp(session, sessions, stepUpAt, now, "email-otp");
      if (!marked.ok) throw marked.error;
    }
    return next();
  };
}

const admitSeeded = requireAuth({
  services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([]) }),
  signinPath: "/auth/signin",
  factors: () => createFakeFactorRegistry([]),
  stepUpPath: "/auth/verify",
  clearsStepUp: true,
});

/** Seeds `identity` on the request and has a real `requireAuth` admit it, as a guarded route would, then runs `next`. @internal */
export function admitAuthIdentity(context: Parameters<Middleware>[0], identity: AuthIdentity, next: Parameters<Middleware>[1]) {
  authCtx.set(context, identity);
  return admitSeeded(context, next);
}

/** Signs `identity` in on this request's session through `sessions` at `signedInAt`, then admits it as `admitAuthIdentity` does. @internal */
export async function admitSignedInIdentity(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  sessions: AuthSessionStore,
  next: Parameters<Middleware>[1],
  signedInAt: number = Date.now(),
) {
  const established = await establishAuthSession(sessionCtx.get(context), sessions, identity.userId, signedInAt, signedInAt, { kind: "email-otp" });
  if (!established.ok) throw established.error;
  return admitAuthIdentity(context, identity, next);
}

/** A credential store reading `credentials`: it records every use, relabels or removes only a row `credentials` holds, and refuses `create`. @internal */
export function createFakeAuthCredentialStore(credentials: readonly AuthCredential[]): CredentialStore {
  return {
    listByUser: async (userId) => ok(credentials.filter((credential) => credential.userId === userId)),
    findByCredentialId: async (credentialId) => ok(credentials.find((credential) => credential.credentialId === credentialId) ?? null),
    create: async () => err(new Error("fakeAuthCredentialStore: create is not part of this fixture") as never),
    recordUse: async () => ok({ used: true, guesses: null }),
    relabel: async (id) => ok(credentials.some((credential) => credential.id === id)),
    removeForUser: async (id) => (credentials.some((credential) => credential.id === id) ? ok("changed" as const) : ok("not-found" as const)),
  };
}

/** An administrative store over `users`, each page cut to `page.limit`, with every write reporting `changed`. @internal */
export function createFakeAdminUserStore(users: readonly AuthUser[], overrides: Partial<AdminUserStore> = {}): AdminUserStore {
  return {
    findByIds: async (ids) => ok(new Map(ids.map((id) => [id, users.find((user) => user.id.toLowerCase() === id.toLowerCase()) ?? null]))),
    list: async (page = {}) => ok(users.slice(0, page.limit)),
    search: async (query, page = {}) => ok(users.filter((user) => user.email.startsWith(query)).slice(0, page.limit)),
    // Case-insensitively, as the real store is: it keys on a UUID's bytes, so an uppercased id
    // reaches the same row — and a fixture that missed it would hide the guard that must catch it.
    findById: async (id) => ok(users.find((user) => user.id.toLowerCase() === id.toLowerCase()) ?? null),
    listLocks: async () => ok([]),
    countAdmins: async () => ok(users.filter((user) => user.isAdmin && user.deactivatedAt === null).length),
    claimFirstAdmin: async () => ok(users.some((user) => user.isAdmin && user.deactivatedAt === null) ? "admin-exists" : "changed"),
    setAdmin: async () => ok("changed" as const),
    setDeactivated: async () => ok("changed" as const),
    revokeSessions: async () => ok("changed" as const),
    remove: async () => ok("changed" as const),
    resetFactors: async () => ok("changed" as const),
    clearLocks: async () => ok("changed" as const),
    ...overrides,
  };
}

/** A sign-in flow refusing everything. @internal */
export function createFakeAuthSigninFlow(overrides: Partial<AuthSigninFlow> = {}): AuthSigninFlow {
  return {
    request: (_email, at) => ({ kind: "email-otp", expiresAt: at }),
    complete: async () => err("unrecognized" as const),
    requestStepUp: async () => err("not-enrolled" as const),
    stepUp: async () => err("unrecognized" as const),
    ...overrides,
  };
}

/** A sign-up flow that answers every address alike. @internal */
export function createFakeAuthSignupFlow(overrides: Partial<AuthSignupFlow> = {}): AuthSignupFlow {
  return { request: (_email, at) => ({ kind: "email-otp", expiresAt: at }), ...overrides };
}

/** An email-change flow refusing everything until a test says otherwise. @internal */
export function createFakeAuthEmailChangeFlow(overrides: Partial<AuthEmailChangeFlow> = {}): AuthEmailChangeFlow {
  return {
    request: async () => err("unrecognized" as const),
    inspect: async () => err("unavailable" as const),
    confirm: async () => err("unavailable" as const),
    ...overrides,
  };
}

/** An emailed-code unlock flow refusing every link until a test says otherwise. @internal */
export function createFakeOtpUnlockFlow(overrides: Partial<AuthOtpUnlockFlow> = {}): AuthOtpUnlockFlow {
  return { inspect: async () => err("unrecognized" as const), confirm: async () => err("unrecognized" as const), ...overrides };
}

/** A notice hook recording every notice it is handed, addressed, in the order sent. @internal */
export function createFakeSecurityNotices(): AuthSecurityNotices & {
  readonly sent: { readonly to: string; readonly notice: AuthSecurityNotice }[];
} {
  const sent: { readonly to: string; readonly notice: AuthSecurityNotice }[] = [];
  return { sent, send: (to, notice) => void sent.push({ to, notice }) };
}

/** Every href map the loaders read, built from the route builders at their default mounts. @internal */
export function createFakeAuthWebPaths(): AuthWebPaths {
  return {
    auth: createAuthPaths(defineAuthRoutes("/auth")),
    account: createAuthPaths(defineAccountRoutes("/account")),
    admin: createAuthPaths(defineAdminRoutes("/admin")),
  };
}

/** An `AuthWebOptions.console` whose frame marks its section on one wrapper, holding no apps. @internal */
export function createFakeAuthConsole(overrides: Partial<AuthConsoleOptions> = {}): AuthConsoleOptions {
  return {
    homePath: "/admin/users",
    accessPath: (userId) => `/admin/users/${userId}/grants`,
    frame: async (_c, section, content) => jsx("main", { "data-ref": "console-frame", "data-section": section, children: content }),
    listAccess: async () => ok(new Map()),
    listSessionApps: async () => ok(new Map()),
    alongsideRemoval: (_userKey, guard) => sql`SELECT 1 WHERE ${guard}`,
    ...overrides,
  };
}

/** Creates an icon component that renders nothing, for these pages and the auth host's own. @internal */
export function createFakeAuthIcon(): ForgeIcon<AuthIconName | "chevron-down"> {
  return () => null;
}

/** An `AuthSecurityEventStore` answering `rows` for their user, newest first as given, those with an id below `page.after` up to `page.limit`. @internal */
export function createFakeSecurityEventStore(rows: readonly AuthSecurityEvent[]): AuthSecurityEventStore {
  return {
    list: async (page = {}) => {
      const { after, limit, byAdmin } = page;
      const held = rows.filter((row) => (!byAdmin || row.adminId !== null) && (after === undefined || row.id < after));
      return ok(held.slice(0, limit));
    },
    listByUser: async (userId, page = {}) => {
      const { after, limit } = page;
      const own = rows.filter((row) => row.userId === userId && (after === undefined || row.id < after));
      return ok(own.slice(0, limit));
    },
  };
}

/** This request's services, defaulted to the smallest deployment a page can render against. @internal */
export function createFakeAuthServices(overrides: Partial<AuthRequestServices> = {}): AuthRequestServices {
  const users = [createFakeAuthUser()];
  return {
    users: createFakeAuthUserStore(users),
    sessions: createFakeAuthSessionStore(users),
    credentials: createFakeAuthCredentialStore([]),
    factors: createFakeFactorRegistry([]),
    enrollments: createFakeFactorStore([]),
    signin: createFakeAuthSigninFlow(),
    signup: createFakeAuthSignupFlow(),
    emailChange: createFakeAuthEmailChangeFlow(),
    otpUnlock: createFakeOtpUnlockFlow(),
    notices: createFakeSecurityNotices(),
    admin: createFakeAdminUserStore(users),
    events: createFakeSecurityEventStore([]),
    ...overrides,
  };
}

/** `fakeAuthServices(overrides)` as the per-request resolver the guards take, every call answering the same services. @internal */
export function createFakeAuthServicesResolver<Bindings = Record<string, unknown>>(
  overrides: Partial<AuthRequestServices> = {},
): AuthRequestServicesResolver<Bindings> {
  const services = createFakeAuthServices(overrides);
  return Object.assign(async () => services, {
    sessions: async () => services.sessions,
    absoluteLifetimeMs: AUTH_SESSION_MAX_MS,
    idleTimeoutMs: AUTH_SESSION_IDLE_MS,
  });
}

/** Cloudflare's always-passes testing pair, which the fake options carry only so the required `turnstile` is present. @internal */
export const FAKE_TESTING_TURNSTILE: AuthTurnstileOptions = Object.freeze({
  keys: () => ({ siteKey: TURNSTILE_TEST_KEYS.site.pass, secretKey: TURNSTILE_TEST_KEYS.secret.pass }),
});

/** Ordinary keys a test posting a guarded form verifies under. @internal */
export const FAKE_TURNSTILE_KEYS = Object.freeze({ siteKey: "site-key", secretKey: "secret-key" });

/** `turnstile` reading `FAKE_TURNSTILE_KEYS`, for a test that posts a guarded form against a stubbed siteverify. @internal */
export const FAKE_TURNSTILE: AuthTurnstileOptions = Object.freeze({ keys: () => FAKE_TURNSTILE_KEYS });

/** The token field a guarded post carries once `fakeAuthSiteverify` answers for it. @internal */
export const SOLVED_TURNSTILE_FIELD = Object.freeze({ [TURNSTILE_FIELD_DEFAULT]: "solved" });

let realFetch: typeof globalThis.fetch | undefined;

/** Answers siteverify with `answer`, or rejects as an unreachable network would; hands back every body it was sent. @internal */
export function createFakeAuthSiteverify(answer: Record<string, unknown> | "unreachable"): unknown[] {
  const sent: unknown[] = [];
  realFetch ??= globalThis.fetch;
  globalThis.fetch = (async (_url: URL | RequestInfo, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    if (answer === "unreachable") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(answer));
  }) as typeof globalThis.fetch;
  return sent;
}

/** Puts back the `fetch` `fakeAuthSiteverify` replaced, for an `afterEach`. @internal */
export function restoreAuthSiteverify(): void {
  if (realFetch !== undefined) globalThis.fetch = realFetch;
  realFetch = undefined;
}

/** Siteverify's answer for a token solved for `action` on `hostname`, which defaults to the host `app.request("/path")` carries. @internal */
export const solvedTurnstile = (action: string, hostname = "localhost") => ({ success: true, hostname, action });

/** The options every loader, action factory and `register*` is called with in a test. @internal */
export function createFakeAuthWebOptions(overrides: Partial<AuthWebOptions> = {}): AuthWebOptions {
  const services = createFakeAuthServices();
  return {
    resolveServices: () => services,
    paths: createFakeAuthWebPaths(),
    icon: createFakeAuthIcon(),
    now: () => 1_000,
    turnstile: FAKE_TESTING_TURNSTILE,
    ...overrides,
  };
}

/** The window every fake rate limit's `LIMITER` binding is declared under, as a generated `RATELIMITS` holds it. @internal */
export const FAKE_RATE_LIMITS = { LIMITER: { limit: 10, period: 60 } } as const;

/** A `rateLimit` keying every group the shipped route table emits, each opted out, for a test to opt one back in. @internal */
export const FAKE_UNLIMITED_GROUPS = {
  auth: false,
  "auth.verify": false,
  "auth.verify.ceremony": false,
  "auth.enroll": false,
  "auth.enroll.ceremony": false,
  account: false,
  "account.passkeyCeremony": false,
  "account.emailChangeConfirm": false,
  "admin.users": false,
  "admin.elevate": false,
} as const;

/** Declares the `LIMITER` binding every fake rate limit names as optional. @internal */
export const fakeLimiterContribution: MiddlewareContribution = {
  bindings: [{ name: "LIMITER", methods: ["limit"], label: "a rate-limit binding", optional: true }],
};

/** The administrator code a test approval is configured with. @internal */
export const FAKE_APPROVAL_CODE = "administrator-code";

/** An approval at `/approve` reading `FAKE_APPROVAL_CODE` under `fakeWebRing`, admitting `https://app.example` and every request its limit counts. @internal */
export function createFakeApproval(overrides: Partial<ApprovalOptions> = {}): Approval {
  return defineApproval({
    path: "/approve",
    code: () => FAKE_APPROVAL_CODE,
    origin: { allowedOrigins: ["https://app.example"] },
    rateLimit: { binding: "LIMITER", key: () => "visitor" },
    ring: () => fakeWebRing,
    turnstile: FAKE_TESTING_TURNSTILE,
    icon: createFakeAuthIcon(),
    ...overrides,
  });
}

/** Middleware stamping every request's session as approved under `code` at `at`, which default to `FAKE_APPROVAL_CODE` and now. @internal */
export function approvedSession(at?: number, code: string = FAKE_APPROVAL_CODE): Middleware {
  return async (context, next) => {
    markApproval(sessionCtx.get(context), { presentedAt: at ?? Date.now(), digest: await signApprovalCode(fakeWebRing, code) });
    return next();
  };
}

/** The `require-auth`, `require-admin` stack `createAuthGuards` wires from `onRefuse`, over an identity a test has already set. @internal */
export function createFakeAdminGuardChain(onRefuse?: AuthAdminGuardOptions["onRefuse"]): Middleware[] {
  const {
    guards: [group],
  } = createAuthGuards({
    routes: { admin: { users: defineAdminRoutes("/admin").users } },
    auth: { services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([]) }), signinPath: "/auth/signin" },
    enrollment: { factors: () => createFakeFactorRegistry([]), enrollmentPaths: { kinds: {} }, stepUpPath: "/auth/verify", settledPath: "/" },
    web: {},
    origin: { allowedOrigins: ["https://app.example"] },
    rateLimit: { "admin.users": false },
    groups: [{ path: ["admin", "users"], guards: ["require-auth", "require-admin"], medium: "html", clearsStepUp: true }],
    onRefuse,
  });
  return [...(group?.guards ?? [])];
}

/** Middleware revoking the administrator role from the identity on the request. @internal */
export const demoteAuthIdentity: Middleware = (context, next) => {
  authCtx.set(context, { ...authCtx.get(context), isAdmin: false });
  return next();
};
