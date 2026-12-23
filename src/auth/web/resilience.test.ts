import { afterEach, describe, expect, it } from "bun:test";

import type { Middleware } from "@remix-run/fetch-router";
import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import { importKeyRing } from "../../crypto/keyring/ring";
import type { KeyRing } from "../../crypto/keyring/types";
import { base32Decode } from "../../crypto/primitives/base32";
import { totpCode } from "../../crypto/primitives/hotp";
import { timingSafeEqualBytes } from "../../crypto/primitives/timing";
import { issueCsrfToken } from "../../form/csrf";
import { requestLog } from "../../logging/request-logger";
import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import { createAnonymousSession } from "../../session/anonymous";
import { createD1Client } from "../../storage/db/client";
import type { KVNamespace } from "../../storage/kv/types";
import { createFakeAuthD1 } from "../../testing/auth-fakes";
import { nullLogger } from "../../testing/context";
import { createFakeKV } from "../../testing/fakes";
import { mapHandler } from "../../testing/route";
import { createRecoveryCodeFactor } from "../factors/recovery-code";
import { createFactorRegistry } from "../factors/registry";
import { createTotpAppFactor } from "../factors/totp-app";
import type { AuthFactorRegistry, AuthFactorResolution, AuthIdentifyingFactorService, AuthSecondFactorRequirement } from "../factors/types";
import { createEmailChangeFlow } from "../flows/email-change";
import { createSigninFlow } from "../flows/signin";
import { createSignupFlow } from "../flows/signup";
import { importAuthKeyRing } from "../keys/ring";
import { createChallengeStore } from "../stores/challenges";
import type {
  AuthFactor,
  AuthFactorKind,
  AuthMessage,
  AuthUser,
  FactorStore,
  NonceStore,
  OtpStateStore,
  RecoveryCodeStore,
  UserStore,
} from "../types";
import { createAuthGuards, requireAuth } from "./guards";
import { authCtx } from "./identity";
import { listAuthEnrollmentPaths, createAuthPaths } from "./paths";
import { registerAccount, registerAdmin, registerAuth } from "./register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type { AuthWebOptions } from "./types";
import {
  attrOf,
  elementOf,
  elementsOf,
  createFakeAdminUserStore,
  createFakeAuthCredentialStore,
  createFakeAuthIcon,
  createFakeAuthServices,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthSiteverify,
  FAKE_TURNSTILE,
  FAKE_UNLIMITED_GROUPS,
  recoveryCodesOf,
  restoreAuthSiteverify,
  SOLVED_TURNSTILE_FIELD,
  solvedTurnstile,
  textOf,
  totpSecretOf,
} from "./web.fixture";

interface ResilienceEnv extends Record<string, unknown> {
  readonly KV: KVNamespace;
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
}

const ORIGIN = "http://localhost";

afterEach(restoreAuthSiteverify);
const EMAIL_CODE = "123456";
const RING_ROOTS = [
  "d4536f2555836b0b1bdc536c56e6f7245a2e89dd20ff8df68ade3cf0e7f39a65",
  "5be0c6a7d93f14e8a20b7c61f5d9e3a48b17c02e6f94a1d3c85b2e70f9a6d41c",
];
const SESSION_SECRETS = [
  "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  "3434544ef1b4c1319a6f319f350d59a5ff41f0dd9e4547774ced1488d26d9738",
];
const CSRF_SECRETS = [
  "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  "1f0e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0",
];
const MEMBER_PAGE = "/app/member";
const PROTECTED_PREFIXES = ["/account", "/admin", "/auth/enroll", MEMBER_PAGE];

const UNUSABLE_NOTICE = "This sign-in method can&#39;t be checked right now. Choose another method below.";
const RECOVERY_UNRECOGNIZED_NOTICE = "That recovery code did not match. Check it and try again.";

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

interface HeldCode {
  readonly userId: string;
  readonly hash: string;
  staged: boolean;
  usedAt: number | null;
}

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function memoryAuth() {
  const users: AuthUser[] = [];
  let factors: AuthFactor[] = [];
  let codes: HeldCode[] = [];
  const lastAttemptAt = new Map<string, number>();

  const patch = (id: string, change: Partial<AuthFactor>) => {
    factors = factors.map((row) => (row.id === id ? { ...row, ...change } : row));
  };
  const patchUser = (id: string, change: Partial<AuthUser>) => {
    const index = users.findIndex((user) => user.id === id);
    if (index >= 0) users[index] = { ...(users[index] as AuthUser), ...change };
    return index >= 0;
  };
  const recoverable = (userId: string) =>
    factors.some((row) => row.userId === userId && (row.kind === "totp-app" || row.kind === "passkey") && row.confirmedAt !== null);

  const userStore: UserStore = {
    findById: async (id) => ok(users.find((user) => user.id === id) ?? null),
    findByEmailKey: async (emailKey) => ok(users.find((user) => user.emailKey === emailKey) ?? null),
    findByWebAuthnId: async () => ok(null),
    create: async (input, at) => {
      const user: AuthUser = {
        id: `018f0000-0000-7000-8000-${String(users.length + 1).padStart(12, "0")}`,
        email: input.email,
        emailKey: input.emailKey,
        emailVerifiedAt: null,
        webauthnId: null,
        isAdmin: false,
        deactivatedAt: null,
        createdAt: at,
        updatedAt: at,
        emailChangeRequestedAt: null,
      };
      users.push(user);
      return ok(user);
    },
    setWebAuthnIdIfAbsent: async () => ok(null),
    markEmailVerified: async (id, _emailKey, at) => ok(patchUser(id, { emailVerifiedAt: at })),
    claimEmailChange: async (id, at) => ok(patchUser(id, { emailChangeRequestedAt: at })),
    changeEmail: async (id, email, emailKey, at, held) => {
      const holder = users.find((user) => user.id === id);
      if (!holder || holder.emailKey !== held.emailKey || holder.emailChangeRequestedAt !== held.requestedAt) return ok(false);
      const moved = patchUser(id, { email, emailKey, emailVerifiedAt: at, updatedAt: at });
      for (const [key, row] of sessionStore.rows) if (row.userId === id) sessionStore.rows.delete(key);
      return ok(moved);
    },
  };

  const sessionStore = createFakeAuthSessionStore(users);

  const factorStore: FactorStore = {
    listByUser: async (userId) => ok(factors.filter((row) => row.userId === userId)),
    find: async (userId, kind) => ok(factors.find((row) => row.userId === userId && row.kind === kind) ?? null),
    listConfirmedKinds: async (userId, kinds) =>
      ok(factors.filter((row) => row.userId === userId && kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
    enroll: async (input, at) => {
      const row: AuthFactor = {
        id: `f${factors.length + 1}-${at}`,
        userId: input.userId,
        kind: input.kind,
        secret: input.secret ?? null,
        lastCounter: null,
        failedAttempts: 0,
        failedTotal: 0,
        lockedAt: null,
        lastVerifiedAt: null,
        confirmedAt: input.confirmedAt ?? null,
        createdAt: at,
        updatedAt: at,
      };
      factors.push(row);
      return ok(row);
    },
    confirm: async ({ id, userId, at, origin }) => {
      const row = factors.find((held) => held.id === id && held.userId === userId);
      if (row !== undefined) patch(id, { confirmedAt: at, updatedAt: at });
      if (row?.confirmedAt === null && row.kind !== "passkey") await sessionStore.revokeOthers(userId, at, origin);
      return ok(row !== undefined);
    },
    countAttempt: async (userId, kind, at, { maxAttempts, lockoutMs }) => {
      const row = factors.find((held) => held.userId === userId && held.kind === kind);
      if (row === undefined) return ok({ factor: null, lockStarted: false });
      const lapsed = (lastAttemptAt.get(row.id) ?? 0) <= at - lockoutMs;
      if (row.failedAttempts >= maxAttempts && !lapsed) return ok({ factor: null, lockStarted: false });
      lastAttemptAt.set(row.id, at);
      patch(row.id, { failedAttempts: row.failedAttempts >= maxAttempts ? 1 : row.failedAttempts + 1, updatedAt: at });
      return ok({ factor: factors.find((held) => held.id === row.id) ?? null, lockStarted: false });
    },
    recordVerification: async ({ id, userId, counter, at, frame, resealed }) => {
      const row = factors.find((held) => held.id === id && held.userId === userId);
      if (row?.secret == null || !timingSafeEqualBytes(row.secret, frame)) return ok(false);
      if (row.lastCounter !== null && counter <= row.lastCounter) return ok(false);
      patch(id, {
        lastCounter: counter,
        failedAttempts: 0,
        failedTotal: 0,
        lockedAt: null,
        lastVerifiedAt: at,
        updatedAt: at,
        ...(resealed === undefined ? {} : { secret: resealed }),
      });
      return ok(true);
    },
    replaceSecret: async ({ id, userId, secret, counter, at, origin }) => {
      const row = factors.find((held) => held.id === id && held.userId === userId && held.kind === "totp-app" && held.confirmedAt !== null);
      if (row === undefined) return ok(false);
      patch(id, { secret, lastCounter: counter, failedAttempts: 0, lastVerifiedAt: at, updatedAt: at });
      await sessionStore.revokeOthers(userId, at, origin);
      return ok(true);
    },
    countSecretsNotUnder: async () => ok(0),
    remove: async ({ id, userId, at, origin }) => {
      const held = factors.some((row) => row.id === id && row.userId === userId);
      if (factors.some((row) => row.id === id && row.userId === userId && row.confirmedAt !== null))
        await sessionStore.revokeOthers(userId, at, origin);
      factors = factors.filter((row) => !(row.id === id && row.userId === userId));
      if (!recoverable(userId)) {
        codes = codes.filter((code) => code.userId !== userId);
        factors = factors.filter((row) => !(row.userId === userId && row.kind === "recovery-code"));
      }
      return held ? ok("changed" as const) : ok("not-found" as const);
    },
  };

  const codeStore: RecoveryCodeStore = {
    stage: async (userId, hashes) => {
      codes = [
        ...codes.filter((code) => !(code.userId === userId && code.staged)),
        ...hashes.map((hash) => ({ userId, hash: hex(hash), staged: true, usedAt: null })),
      ];
      return ok(undefined);
    },
    holdsStaged: async (userId, hash) => ok(codes.some((code) => code.userId === userId && code.staged && code.hash === hex(hash))),
    commit: async (userId, factorId, hash, at, origin) => {
      const swapped = codes.some((code) => code.userId === userId && code.staged && code.hash === hex(hash));
      if (!swapped) return ok(false);
      codes = codes.filter((code) => !(code.userId === userId && !code.staged));
      await sessionStore.revokeOthers(userId, at, origin);
      for (const code of codes) if (code.userId === userId) code.staged = false;
      const row = factors.find((held) => held.id === factorId);
      patch(factorId, { confirmedAt: row?.confirmedAt ?? at, failedAttempts: 0, updatedAt: at });
      return ok(true);
    },
    consume: async (userId, factorId, hash, at, _guessFloor, origin) => {
      const code = codes.find((held) => held.userId === userId && !held.staged && held.usedAt === null && held.hash === hex(hash));
      if (code === undefined) return ok({ consumed: false, guesses: null });
      code.usedAt = at;
      patch(factorId, { failedAttempts: 0 });
      await sessionStore.revokeOthers(userId, at, origin);
      return ok({ consumed: true, guesses: null });
    },
    remaining: async (userId) => ok(codes.filter((code) => code.userId === userId && !code.staged && code.usedAt === null).length),
  };

  const adminStore = createFakeAdminUserStore([], {
    findById: async (id) => ok(users.find((user) => user.id.toLowerCase() === id.toLowerCase()) ?? null),
    resetFactors: async ({ id }) => {
      if (!users.some((user) => user.id === id)) return ok("not-found" as const);
      factors = factors.filter((row) => row.userId !== id);
      codes = codes.filter((code) => code.userId !== id);
      for (const [key, row] of sessionStore.rows) if (row.userId === id) sessionStore.rows.delete(key);
      return ok("changed" as const);
    },
  });

  return {
    userStore,
    sessionStore,
    factorStore,
    codeStore,
    adminStore,
    patchUser,
    factor: (userId: string, kind: AuthFactorKind) => {
      const row = factors.find((held) => held.userId === userId && held.kind === kind);
      return row === undefined ? null : { ...row };
    },
    patchFactor: patch,
    dropFactor: (userId: string, kind: AuthFactorKind) => {
      factors = factors.filter((row) => !(row.userId === userId && row.kind === kind));
    },
    codesOf: (userId: string) => codes.filter((code) => code.userId === userId).map((code) => ({ ...code })),
    secondFactorHolders: () => new Set(factors.filter((row) => row.kind !== "email-otp" && row.confirmedAt !== null).map((row) => row.userId)),
  };
}

function emailCodeFactor(): AuthIdentifyingFactorService {
  return {
    kind: "email-otp",
    enrollment: "implicit",
    capabilities: { stepUp: true },
    challengeTtlMs: 600_000,
    codeDigits: 6,
    codePeriodSeconds: null,
    reissueAfterMs: 60_000,
    createChallenge: async (_userId, at) => ok({ kind: "email-otp", expiresAt: at + 600_000 }),
    verifyChallenge: async (userId, presented, at) =>
      presented === EMAIL_CODE ? ok({ kind: "email-otp", userId, verifiedAt: at }) : err("unrecognized" as const),
    listEnrollments: async () => ok([]),
  };
}

async function harness(requirement: AuthSecondFactorRequirement, stepUpMaxAgeMs?: number) {
  const store = memoryAuth();
  const clock = { now: 1_750_000_000_000 };
  const pending: Promise<unknown>[] = [];
  const defer = (work: Promise<unknown>) => void pending.push(work.catch(() => undefined));
  const audit = { served: 0, violations: [] as string[] };
  const warnings: [string, Record<string, unknown> | undefined][] = [];
  let ring: KeyRing = await importAuthKeyRing([RING_ROOTS[0] as string]);
  let bindings: ResilienceEnv = { KV: createFakeKV(), SESSION_SECRET: SESSION_SECRETS[0] as string, CSRF_SECRET: CSRF_SECRETS[0] as string };

  const logger: Logger = { ...nullLogger, warn: (message, data) => void warnings.push([message, data]), child: () => logger };
  const otpState: OtpStateStore = {
    issue: () => Promise.resolve(ok({ status: "issued" as const })),
    countAttempt: () => Promise.resolve(ok({ state: null, ceilingReached: false })),
    read: () => Promise.resolve(ok(null)),
    discard: () => Promise.resolve(ok()),
    clear: () => Promise.resolve(ok(null)),
    unlock: () => Promise.resolve(ok(false)),
  };
  const nonces: NonceStore = { markConsumed: () => Promise.resolve(ok(true)) };
  const challenges = createChallengeStore(createD1Client(createFakeAuthD1([]) as never));
  const mail: AuthMessage[] = [];
  const emailChange = createEmailChangeFlow({
    keys: ring,
    users: store.userStore,
    nonces,
    notifier: {
      send: async (message) => {
        mail.push(message);
        return ok();
      },
    },
    defer,
    confirmUrl: (token) => `${ORIGIN}/email/confirm?token=${token}`,
  });

  function registry(): AuthFactorRegistry {
    const built = createFactorRegistry(store.factorStore, {
      primary: emailCodeFactor(),
      second: {
        offered: [
          {
            service: createTotpAppFactor({ keys: ring, factors: store.factorStore, challenges, issuer: "Forge", account: (userId) => userId }),
            requirement,
          },
        ],
        recovery: createRecoveryCodeFactor({ factors: store.factorStore, codes: store.codeStore, challenges }),
      },
    });
    return {
      ...built,
      resolve: async (userId) => {
        const resolved = await built.resolve(userId);
        if (resolved.ok && resolved.data.status === "satisfied" && store.secondFactorHolders().has(userId)) {
          audit.violations.push(`resolve answered satisfied for ${userId}, who holds a confirmed second factor`);
        }
        return resolved;
      },
    };
  }

  const options: AuthWebOptions<ResilienceEnv> = {
    resolveServices: () => {
      const factors = registry();
      return createFakeAuthServices({
        users: store.userStore,
        sessions: store.sessionStore,
        credentials: createFakeAuthCredentialStore([]),
        factors,
        enrollments: store.factorStore,
        signin: createSigninFlow({ keys: ring, users: store.userStore, state: otpState, factors, defer }),
        signup: createSignupFlow({ users: store.userStore, factors, defer }),
        emailChange,
        admin: store.adminStore,
      });
    },
    paths,
    icon: createFakeAuthIcon(),
    settledPath: paths.account.factors(),
    now: () => clock.now,
    turnstile: FAKE_TURNSTILE,
  };

  const invariant: Middleware = async (context, next) => {
    const holders = store.secondFactorHolders();
    requestLog.set(context, logger);
    const res = await next();
    const path = context.url.pathname;
    if (res.status >= 200 && res.status < 300 && PROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      audit.served += 1;
      const identity = authCtx.getOptional(context);
      if (identity === undefined) audit.violations.push(`${context.method} ${path} was served with no identity`);
      else if (identity.stepUpAt === null && holders.has(identity.userId)) {
        audit.violations.push(`${context.method} ${path} was served to ${identity.email} on email alone`);
      }
    }
    return res;
  };

  const window = stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs };
  const services = createFakeAuthServicesResolver<ResilienceEnv>({ sessions: store.sessionStore });
  const memberGuard = requireAuth<ResilienceEnv>({
    services,
    signinPath: paths.auth.signin(),
    factors: () => registry(),
    stepUpPath: paths.auth.verify.show(),
    now: () => clock.now,
    ...window,
  });

  const app = new Forge<ResilienceEnv>(nullLogger);
  applyMiddlewareChain<ResilienceEnv>(app, {
    before: [invariant],
    securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
    session: createAnonymousSession<ResilienceEnv>({ ring: (env) => importKeyRing([env.SESSION_SECRET]), kv: (env) => env.KV }),
    csrf: { ring: (env) => importKeyRing([env.CSRF_SECRET]), subject: "session" },
    contributions: [
      createAuthGuards<ResilienceEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services, signinPath: paths.auth.signin(), now: () => clock.now },
        web: options,
        enrollment: {
          factors: () => registry(),
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.factors(),
          now: () => clock.now,
          ...window,
        },
        origin: { allowedOrigins: [ORIGIN] },
        rateLimit: FAKE_UNLIMITED_GROUPS,
      }),
      { guards: [{ paths: [MEMBER_PAGE], guards: [memberGuard] }] },
    ],
  });
  registerAuth(app, authMap, options);
  registerAccount(app, accountMap, options);
  registerAdmin(app, adminMap, options);
  mapHandler(app, "GET", MEMBER_PAGE, () => new Response("member data"));
  mapHandler(app, "GET", "/csrf-token", async (context) => new Response(await issueCsrfToken(context, context.url.searchParams.get("path") ?? "")));
  mapHandler(app, "GET", "/email/confirm", async (context) => {
    const confirmed = await emailChange.confirm(context.url.searchParams.get("token") ?? "", clock.now);
    return new Response(confirmed.ok ? confirmed.data.status : String(confirmed.error));
  });

  return {
    store,
    audit,
    mail,
    warnings,
    registry,
    clock,
    replaceRing: async () => {
      ring = await importAuthKeyRing([RING_ROOTS[1] as string]);
    },
    replaceSessionSecret: () => {
      bindings = { ...bindings, SESSION_SECRET: SESSION_SECRETS[1] as string };
    },
    replaceCsrfSecret: () => {
      bindings = { ...bindings, CSRF_SECRET: CSRF_SECRETS[1] as string };
    },
    request: async (path: string, init: RequestInit) => {
      clock.now += 1_000;
      const res = await app.request(path, init, bindings);
      await Promise.all(pending.splice(0));
      return res;
    },
  };
}

type Harness = Awaited<ReturnType<typeof harness>>;

function formOf(html: string, path: string): { readonly action: string; readonly token: string; readonly challenge: string | undefined } {
  const block = html.split("<form").find((part) => new URL(/action="([^"]*)"/.exec(part)?.[1] ?? "/", ORIGIN).pathname === path) ?? "";
  return {
    action: (/action="([^"]*)"/.exec(block)?.[1] ?? path).replaceAll("&amp;", "&"),
    token: /name="_csrf" value="([^"]+)"/.exec(block)?.[1] ?? "",
    challenge: /data-action="([^"]+)"/.exec(block)?.[1],
  };
}

function visitor(h: Harness) {
  let cookie = "";

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { ...(init.headers as Record<string, string> | undefined), ...(cookie === "" ? {} : { cookie }) };
    const res = await h.request(path, { ...init, headers });
    const set = res.headers.getSetCookie().find((value) => value.startsWith("__Host-session="));
    if (set !== undefined) cookie = set.split(";")[0] ?? cookie;
    expect(h.audit.violations).toEqual([]);
    return res;
  }

  function post(action: string, fields: Record<string, string>, token: string): Promise<Response> {
    const body = new URLSearchParams({ ...fields, _csrf: token }).toString();
    return send(action, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body });
  }

  function submit(html: string, path: string, fields: Record<string, string>): Promise<Response> {
    const { action, token, challenge } = formOf(html, path);
    if (challenge === undefined) return post(action, fields, token);
    createFakeAuthSiteverify(solvedTurnstile(challenge));
    return post(action, { ...fields, ...SOLVED_TURNSTILE_FIELD }, token);
  }

  async function form(url: string, fields: Record<string, string>): Promise<Response> {
    const html = await (await send(url)).text();
    return submit(html, new URL(url, ORIGIN).pathname, fields);
  }

  async function remove(page: string, path: string): Promise<Response> {
    const html = await (await send(page)).text();
    const posting = `hx-post="${path}"`;
    const hxHeaders = attrOf(elementOf(html, "form", posting), posting, "hx-headers");
    const headers = JSON.parse((hxHeaders || "{}").replaceAll("&quot;", '"')) as Record<string, string>;
    return send(path, { method: "POST", headers: { ...headers, origin: ORIGIN }, body: new URLSearchParams() });
  }

  async function forged(path: string, fields: Record<string, string>): Promise<Response> {
    const token = await (await send(`/csrf-token?path=${encodeURIComponent(path)}`)).text();
    return post(path, fields, token);
  }

  return { get: (path: string) => send(path), post, submit, form, remove, forged };
}

type Visitor = ReturnType<typeof visitor>;

async function authenticator(h: Harness, secret: string): Promise<string> {
  h.clock.now += 30_000;
  return totpCode(base32Decode(secret), Math.floor(h.clock.now / 1000));
}

const locationOf = (res: Response) => ({ status: res.status, location: res.headers.get("location") });

function noticeOf(html: string): string {
  return textOf(html, "div", 'data-slot="alert-description"');
}

function choicesOf(html: string): [string, string][] {
  return elementsOf(html, "a", 'data-ref="verify-choice"').map((link) => [
    attrOf(link, 'data-ref="verify-choice"', "href"),
    textOf(link, "a", "href"),
  ]);
}

function savedFieldsOf(html: string): Record<string, string> {
  return { code: attrOf(html, 'name="code"', "value"), saved: "yes" };
}

async function signIn(v: Visitor, email: string, from = "/auth/signin"): Promise<{ status: number; location: string | null }> {
  const started = await v.form(from, { email });
  return locationOf(await v.form(started.headers.get("location") ?? "", { code: EMAIL_CODE }));
}

async function begun(v: Visitor, page: string): Promise<string> {
  await v.submit(await (await v.get(page)).text(), `${page}/begin`, {});
  return (await v.get(page)).text();
}

interface Enrolled {
  readonly userId: string;
  readonly secret: string;
  readonly codes: readonly string[];
  readonly v: Visitor;
}

async function enrolled(h: Harness, email: string, codes = true): Promise<Enrolled> {
  const v = visitor(h);
  await v.form("/auth/signup", { email });
  const signedIn = locationOf(await v.form("/auth/verify", { code: EMAIL_CODE }));
  const page = signedIn.location === "/auth/enroll/totp" ? "/auth/enroll/totp" : "/account/totp";
  const html = await begun(v, page);
  const secret = totpSecretOf(html);
  await v.submit(html, page, { code: await authenticator(h, secret) });
  const stepped = locationOf(await v.form("/auth/verify", { code: await authenticator(h, secret) }));
  expect(stepped).toEqual({ status: 303, location: "/account/recovery-codes" });

  const found = await h.store.userStore.findByEmailKey(email);
  const id = found.ok && found.data !== null ? found.data.id : "";
  if (!codes) return { userId: id, secret, codes: [], v };

  const generated = await v.form("/account/recovery-codes", {});
  const codesPage = await generated.text();
  const issued = recoveryCodesOf(codesPage);
  await v.submit(codesPage, "/account/recovery-codes/confirm", savedFieldsOf(codesPage));
  return { userId: id, secret, codes: issued, v };
}

const stepUp = (kinds: AuthFactorKind[]): AuthFactorResolution => ({ status: "step-up-required", kinds });

describe("the failure matrix: a lost value never locks an account out, and never lets it in on less", () => {
  it("replaced auth ring — TOTP is unusable at no cost, a recovery code repairs, and re-enrolling sends the user to new codes", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    await h.replaceRing();

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    const before = h.store.factor(ada.userId, "totp-app");
    const refused = await v.form("/auth/verify", { code: await authenticator(h, ada.secret) });
    const refusedHtml = await refused.text();
    expect({ status: refused.status, notice: noticeOf(refusedHtml), choices: choicesOf(refusedHtml) }).toEqual({
      status: 422,
      notice: UNUSABLE_NOTICE,
      choices: [["/auth/verify?factor=recovery-code", "Use a recovery code instead"]],
    });
    expect(h.store.factor(ada.userId, "totp-app")).toEqual(before);
    expect(h.warnings).toEqual([["auth.factor.unusable", { kind: "totp-app" }]]);

    const recovered = await v.form("/auth/verify?factor=recovery-code", { code: ada.codes[1] ?? "" });
    expect(locationOf(recovered)).toEqual({ status: 303, location: "/account/factors?recovered=1" });
    const repair = await v.get("/account/factors?recovered=1");
    const repairHtml = await repair.text();
    expect({
      status: repair.status,
      notice: noticeOf(repairHtml).replace(/<a [^>]*>|<\/a>/g, ""),
      replace: attrOf(repairHtml, 'data-ref="factors-replace-app"', "href"),
    }).toEqual({
      status: 200,
      notice:
        "9 unused codes left. Replace the sign-in method you lost, or continue and do it later from your account. If it was your authenticator app, replace it.",
      replace: "/account/totp/replace",
    });

    expect(locationOf(await v.remove("/account/totp", "/account/totp/remove"))).toEqual({ status: 303, location: "/account" });
    expect(locationOf(await v.get("/account/totp"))).toEqual({ status: 303, location: "/auth/enroll/totp?next=%2Faccount%2Ftotp" });
    const enrollPage = await begun(v, "/auth/enroll/totp");
    const secret = totpSecretOf(enrollPage);
    const reenrolled = await v.submit(enrollPage, "/auth/enroll/totp", { code: await authenticator(h, secret) });
    expect(locationOf(reenrolled)).toEqual({ status: 303, location: "/auth/verify" });
    const verified = await v.form("/auth/verify", { code: await authenticator(h, secret) });
    expect(locationOf(verified)).toEqual({ status: 303, location: "/account/recovery-codes" });

    const generated = await v.form("/account/recovery-codes", {});
    expect({ status: generated.status, cache: generated.headers.get("cache-control") }).toEqual({ status: 200, cache: "no-store" });
    const page = await generated.text();
    const confirmed = await v.submit(page, "/account/recovery-codes/confirm", savedFieldsOf(page));
    expect(locationOf(confirmed)).toEqual({ status: 303, location: "/account/factors" });

    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app", "recovery-code"])));
    const again = visitor(h);
    expect(await signIn(again, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    expect(locationOf(await again.form("/auth/verify", { code: await authenticator(h, secret) }))).toEqual({
      status: 303,
      location: "/account/factors",
    });
    expect(h.audit.served).toBeGreaterThan(0);
  });

  it("corrupted TOTP frame under an optional TOTP — never satisfied on email alone, and repaired through a code", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const sealed = h.store.factor(ada.userId, "totp-app")?.secret ?? new Uint8Array(0);
    const corrupted = new Uint8Array(sealed);
    corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0xff;
    h.store.patchFactor(h.store.factor(ada.userId, "totp-app")?.id ?? "", { secret: corrupted });

    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app", "recovery-code"])));
    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    const before = h.store.factor(ada.userId, "totp-app");
    const refused = await v.form("/auth/verify", { code: await authenticator(h, ada.secret) });
    expect({ status: refused.status, notice: noticeOf(await refused.text()) }).toEqual({ status: 422, notice: UNUSABLE_NOTICE });
    expect(h.store.factor(ada.userId, "totp-app")).toEqual(before);
    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app", "recovery-code"])));
    expect(locationOf(await v.get("/account/factors"))).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ffactors" });

    const recovered = await v.form("/auth/verify?factor=recovery-code", { code: ada.codes[2] ?? "" });
    expect(locationOf(recovered)).toEqual({ status: 303, location: "/account/factors?recovered=1" });
    expect(locationOf(await v.remove("/account/totp", "/account/totp/remove"))).toEqual({ status: 303, location: "/account" });
    const enrollPage = await begun(v, "/account/totp");
    const secret = totpSecretOf(enrollPage);
    const reenrolled = await v.submit(enrollPage, "/account/totp", { code: await authenticator(h, secret) });
    expect(locationOf(reenrolled)).toEqual({ status: 303, location: "/account/recovery-codes" });

    const generated = await v.form("/account/recovery-codes", {});
    const page = await generated.text();
    expect(locationOf(await v.submit(page, "/account/recovery-codes/confirm", savedFieldsOf(page)))).toEqual({ status: 303, location: "/account" });
    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app", "recovery-code"])));
    expect(h.audit.served).toBeGreaterThan(0);
  });

  it("corrupted TOTP frame on an account holding no codes — step-up still owed, and no page served on email alone", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com", false);
    const row = h.store.factor(ada.userId, "totp-app");
    const corrupted = new Uint8Array(row?.secret ?? new Uint8Array(0));
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    h.store.patchFactor(row?.id ?? "", { secret: corrupted });

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    const refused = await v.form("/auth/verify", { code: await authenticator(h, ada.secret) });
    const html = await refused.text();
    expect({ status: refused.status, notice: noticeOf(html), choices: choicesOf(html) }).toEqual({
      status: 422,
      notice: UNUSABLE_NOTICE,
      choices: [],
    });
    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app"])));
    expect(locationOf(await v.get("/account/factors"))).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ffactors" });
  });

  it("purged TOTP under a required second factor — the user steps up by code before the enroll page is reachable", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    h.store.dropFactor(ada.userId, "totp-app");

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    expect(locationOf(await v.get("/auth/enroll/totp"))).toEqual({ status: 303, location: "/auth/verify?next=%2Fauth%2Fenroll%2Ftotp" });
    expect(locationOf(await v.forged("/auth/enroll/totp", { code: "000000" }))).toEqual({ status: 303, location: "/auth/verify" });
    expect(h.store.factor(ada.userId, "totp-app")).toBeNull();

    const verify = await (await v.get("/auth/verify")).text();
    expect(textOf(verify, "p", 'data-slot="auth-step-description"')).toBe("Enter one of your recovery codes.");
    const recovered = await v.submit(verify, "/auth/verify", { code: ada.codes[4] ?? "" });
    expect(locationOf(recovered)).toEqual({ status: 303, location: "/account/factors?recovered=1" });
    expect(locationOf(await v.get("/account/factors?recovered=1"))).toEqual({
      status: 303,
      location: "/auth/enroll/totp?next=%2Faccount%2Ffactors%3Frecovered%3D1",
    });

    expect((await v.get("/auth/enroll/totp")).status).toBe(200);
    const enrollHtml = await begun(v, "/auth/enroll/totp");
    const secret = totpSecretOf(enrollHtml);
    expect(locationOf(await v.submit(enrollHtml, "/auth/enroll/totp", { code: await authenticator(h, secret) }))).toEqual({
      status: 303,
      location: "/auth/verify",
    });
    expect(locationOf(await v.form("/auth/verify", { code: await authenticator(h, secret) }))).toEqual({
      status: 303,
      location: "/account/factors",
    });
    expect((await v.get("/account/factors")).status).toBe(200);
  });

  it("purged TOTP under a required second factor — a page behind `requireAuth` alone refuses the email-only session until it steps up", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    h.store.dropFactor(ada.userId, "totp-app");

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    expect(locationOf(await v.get(MEMBER_PAGE))).toEqual({ status: 303, location: "/auth/verify?next=%2Fapp%2Fmember" });

    const recovered = await v.form("/auth/verify", { code: ada.codes[6] ?? "" });
    expect(locationOf(recovered)).toEqual({ status: 303, location: "/account/factors?recovered=1" });
    const admitted = await v.get(MEMBER_PAGE);
    expect({ status: admitted.status, body: await admitted.text() }).toEqual({ status: 200, body: "member data" });
  });

  it("purged TOTP behind a stale step-up — verify asks for the held factor again, and the enroll page opens once it is proved", async () => {
    const h = await harness("mandatory", 60_000);
    const ada = await enrolled(h, "ada@example.com");
    h.store.dropFactor(ada.userId, "totp-app");
    h.clock.now += 120_000;

    expect(locationOf(await ada.v.get("/auth/enroll/totp"))).toEqual({ status: 303, location: "/auth/verify?next=%2Fauth%2Fenroll%2Ftotp" });
    const verify = await ada.v.get("/auth/verify");
    const verifyHtml = await verify.text();
    expect({ status: verify.status, prompt: textOf(verifyHtml, "p", 'data-slot="auth-step-description"') }).toEqual({
      status: 200,
      prompt: "Enter one of your recovery codes.",
    });

    const recovered = await ada.v.submit(verifyHtml, "/auth/verify", { code: ada.codes[7] ?? "" });
    expect(locationOf(recovered)).toEqual({ status: 303, location: "/account/factors?recovered=1" });
    expect(locationOf(await ada.v.get("/account/factors?recovered=1"))).toEqual({
      status: 303,
      location: "/auth/enroll/totp?next=%2Faccount%2Ffactors%3Frecovered%3D1",
    });
    expect((await ada.v.get("/auth/enroll/totp")).status).toBe(200);
  });

  it("replaced session secret — the visitor is signed out, and signs back in with email and TOTP", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    expect((await ada.v.get("/account/factors")).status).toBe(200);

    h.replaceSessionSecret();
    const refused = await ada.v.get("/account/factors");
    expect(locationOf(refused)).toEqual({ status: 302, location: "/auth/signin?next=%2Faccount%2Ffactors" });

    expect(await signIn(ada.v, "ada@example.com", refused.headers.get("location") ?? "")).toEqual({
      status: 303,
      location: "/auth/verify?next=%2Faccount%2Ffactors",
    });
    expect(locationOf(await ada.v.get("/account/factors"))).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ffactors" });
    const stepped = await ada.v.form("/auth/verify?next=%2Faccount%2Ffactors", { code: await authenticator(h, ada.secret) });
    expect(locationOf(stepped)).toEqual({ status: 303, location: "/account/factors" });
    expect((await ada.v.get("/account/factors")).status).toBe(200);
  });

  it("replaced CSRF secret — a form minted before the swap is refused, and the reloaded one submits", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });

    const stale = await (await v.get("/auth/verify")).text();
    const code = await authenticator(h, ada.secret);
    h.replaceCsrfSecret();
    const refused = await v.submit(stale, "/auth/verify", { code });
    expect({ status: refused.status, body: await refused.text() }).toEqual({ status: 403, body: "Forbidden" });
    expect(locationOf(await v.get("/account/factors"))).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ffactors" });

    expect(locationOf(await v.form("/auth/verify", { code }))).toEqual({ status: 303, location: "/account/factors" });
    expect((await v.get("/account/factors")).status).toBe(200);
  });

  it("replaced ring with every code spent — nothing steps the user up, and only an admin reset reopens the account", async () => {
    const h = await harness("mandatory");
    const ada = await enrolled(h, "ada@example.com");
    for (const code of ada.codes) {
      expect(locationOf(await ada.v.form("/auth/verify?factor=recovery-code", { code }))).toEqual({
        status: 303,
        location: "/account/factors?recovered=1",
      });
    }
    await h.replaceRing();

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    const totp = await v.form("/auth/verify", { code: await authenticator(h, ada.secret) });
    expect({ status: totp.status, notice: noticeOf(await totp.text()) }).toEqual({ status: 422, notice: UNUSABLE_NOTICE });
    const spent = await v.form("/auth/verify?factor=recovery-code", { code: ada.codes[0] ?? "" });
    expect({ status: spent.status, notice: noticeOf(await spent.text()) }).toEqual({ status: 422, notice: RECOVERY_UNRECOGNIZED_NOTICE });
    expect(locationOf(await v.get("/account/factors"))).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ffactors" });
    expect(locationOf(await v.get("/auth/enroll/totp"))).toEqual({ status: 303, location: "/auth/verify?next=%2Fauth%2Fenroll%2Ftotp" });
    expect(await h.registry().resolve(ada.userId)).toEqual(ok(stepUp(["totp-app", "recovery-code"])));

    const root = await enrolled(h, "root@example.com");
    h.store.patchUser(root.userId, { isAdmin: true });
    const reset = `/admin/users/${ada.userId}/factors/reset`;
    const panel = await (await root.v.get(`/admin/users/${ada.userId}/factors`)).text();
    expect(locationOf(await root.v.submit(panel, reset, {}))).toEqual({ status: 303, location: `/admin/users/${ada.userId}/factors` });

    expect(locationOf(await v.get("/account/factors"))).toEqual({ status: 302, location: "/auth/signin?next=%2Faccount%2Ffactors" });
    const back = visitor(h);
    expect(await signIn(back, "ada@example.com")).toEqual({ status: 303, location: "/auth/enroll/totp" });
    const enrollHtml = await begun(back, "/auth/enroll/totp");
    const secret = totpSecretOf(enrollHtml);
    expect(locationOf(await back.submit(enrollHtml, "/auth/enroll/totp", { code: await authenticator(h, secret) }))).toEqual({
      status: 303,
      location: "/auth/verify",
    });
    expect(locationOf(await back.form("/auth/verify", { code: await authenticator(h, secret) }))).toEqual({
      status: 303,
      location: "/account/recovery-codes",
    });
  });

  it("an email-only session holding a confirmed second factor is issued no codes and reaches no account or enroll page", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const codesBefore = h.store.codesOf(ada.userId);

    const v = visitor(h);
    expect(await signIn(v, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    const generate = await v.forged("/account/recovery-codes", {});
    const confirm = await v.forged("/account/recovery-codes/confirm", { code: ada.codes[5] ?? "", saved: "yes" });
    expect([locationOf(generate), locationOf(confirm)]).toEqual([
      { status: 303, location: "/auth/verify" },
      { status: 303, location: "/auth/verify" },
    ]);
    expect(h.store.codesOf(ada.userId)).toEqual(codesBefore);

    const pages = [...getLeaves(accountMap), ...getLeaves(authMap.enroll as RouteMap)];
    const answers: [string, { status: number; location: string | null }][] = [];
    for (const page of pages) answers.push([page, locationOf(await v.get(page))]);
    expect(answers).toEqual(pages.map((page) => [page, { status: 303, location: `/auth/verify?next=${encodeURIComponent(page)}` }]));
  });

  it("a set re-staged in another tab refuses the first tab's confirmation, so no set is confirmed unseen", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const live = () => h.store.codesOf(ada.userId).filter((code) => !code.staged);
    const before = live();
    const first = await (await ada.v.form("/account/recovery-codes", {})).text();
    const second = await (await ada.v.form("/account/recovery-codes", {})).text();

    const stale = await ada.v.submit(first, "/account/recovery-codes/confirm", savedFieldsOf(first));
    const afterStale = live();
    const current = await ada.v.submit(second, "/account/recovery-codes/confirm", savedFieldsOf(second));
    expect({
      stale: stale.status,
      kept: afterStale,
      current: locationOf(current).status,
      replaced: live().length === before.length && live().every((code) => !before.some((old) => old.hash === code.hash)),
    }).toEqual({ stale: 422, kept: before, current: 303, replaced: true });
  });

  it("a session whose account holds no authenticator is refused codes outright, and nothing is staged", async () => {
    const h = await harness("optional");
    const v = visitor(h);
    await v.form("/auth/signup", { email: "bob@example.com" });
    expect(locationOf(await v.form("/auth/verify", { code: EMAIL_CODE }))).toEqual({ status: 303, location: "/account/factors" });
    const found = await h.store.userStore.findByEmailKey("bob@example.com");
    const bob = found.ok && found.data !== null ? found.data.id : "";

    const generate = await v.forged("/account/recovery-codes", {});
    const confirm = await v.forged("/account/recovery-codes/confirm", { code: "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", saved: "yes" });
    const unowed = { status: 409, body: "Recovery codes are issued only to an account holding an authenticator app or a passkey." };
    expect([
      { status: generate.status, body: await generate.text() },
      { status: confirm.status, body: await confirm.text() },
      h.store.codesOf(bob),
    ]).toEqual([unowed, unowed, []]);
    expect(h.store.factor(bob, "recovery-code")).toBeNull();
  });
});

function getLeaves(routes: RouteMap): string[] {
  return Object.values(routes)
    .filter((leaf): leaf is Route => leaf instanceof Route && leaf.method === "GET")
    .map((leaf) => (leaf.href as (params: Record<string, string>) => string)({ id: "c1" }));
}

describe("revocation reaches the sessions the acting request cannot see", () => {
  async function secondDevice(h: Harness, user: Enrolled): Promise<Visitor> {
    const device = visitor(h);
    expect(await signIn(device, "ada@example.com")).toEqual({ status: 303, location: "/auth/verify" });
    await device.form("/auth/verify", { code: await authenticator(h, user.secret) });
    expect((await device.get(MEMBER_PAGE)).status).toBe(200);
    return device;
  }

  it("signs every other device out when one removes the authenticator app, and keeps the device that removed it", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const other = await secondDevice(h, ada);

    const removed = locationOf(await ada.v.remove("/account/totp", "/account/totp/remove"));
    const acting = await ada.v.get(MEMBER_PAGE);
    const elsewhere = locationOf(await other.get(MEMBER_PAGE));

    expect({ removed, acting: [acting.status, await acting.text()], elsewhere }).toEqual({
      removed: { status: 303, location: "/account" },
      acting: [200, "member data"],
      elsewhere: { status: 302, location: "/auth/signin?next=%2Fapp%2Fmember" },
    });
  });

  it("signs out every device, the one that asked for it included, when an email change is completed from a third browser", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const other = await secondDevice(h, ada);

    const asked = await ada.v.form("/account/email-change", { email: "new@example.com" });
    const third = visitor(h);
    const follow = async (message: AuthMessage | undefined) => {
      const link = new URL(message?.kind === "email-change" ? message.url : "", ORIGIN);
      return (await third.get(link.pathname + link.search)).text();
    };
    const approved = await follow(h.mail[0]);
    const moved = await follow(h.mail[1]);

    expect({
      asked: asked.status,
      mailedTo: h.mail.map((message) => [message.kind, message.to]),
      approved,
      moved,
      requester: locationOf(await ada.v.get(MEMBER_PAGE)),
      other: locationOf(await other.get(MEMBER_PAGE)),
    }).toEqual({
      asked: 200,
      mailedTo: [
        ["email-change", "ada@example.com"],
        ["email-change", "new@example.com"],
        ["security-event", "ada@example.com"],
      ],
      approved: "forwarded",
      moved: "moved",
      requester: { status: 302, location: "/auth/signin?next=%2Fapp%2Fmember" },
      other: { status: 302, location: "/auth/signin?next=%2Fapp%2Fmember" },
    });
  });
});

describe("a wrong authenticator code, over the real factor, reloads the pending secret it was checked against", () => {
  async function wrongCode(h: Harness, secret: string): Promise<string> {
    const step = Math.floor(h.clock.now / 1000);
    const live = await Promise.all([-30, 0, 30].map((offset) => totpCode(base32Decode(secret), step + offset)));
    return ["000000", "111111", "222222", "333333"].find((candidate) => !live.includes(candidate)) ?? "";
  }

  const secretOf = (html: string) => totpSecretOf(html);

  it("keeps the enrollment's secret through a refused code and a reload, and enrolls on a code from it", async () => {
    const h = await harness("mandatory");
    const v = visitor(h);
    await v.form("/auth/signup", { email: "ada@example.com" });
    expect(locationOf(await v.form("/auth/verify", { code: EMAIL_CODE }))).toEqual({ status: 303, location: "/auth/enroll/totp" });
    const page = await begun(v, "/auth/enroll/totp");
    const secret = secretOf(page);

    const refused = await v.submit(page, "/auth/enroll/totp", { code: await wrongCode(h, secret) });
    const refusedHtml = await refused.text();
    const reloaded = await (await v.get("/auth/enroll/totp")).text();
    const confirmed = await v.submit(reloaded, "/auth/enroll/totp", { code: await authenticator(h, secret) });

    expect({
      begun: secret.length > 0,
      refused: { status: refused.status, secret: secretOf(refusedHtml), error: textOf(refusedHtml, "p", 'data-slot="field-error"') },
      reloaded: secretOf(reloaded),
      confirmed: locationOf(confirmed),
    }).toEqual({
      begun: true,
      refused: { status: 422, secret, error: "That code did not match. Enter the code your app shows now." },
      reloaded: secret,
      confirmed: { status: 303, location: "/auth/verify" },
    });
  });

  it("keeps the replacement's pending secret through a refused code and a reload, and replaces the app on a code from it", async () => {
    const h = await harness("optional");
    const ada = await enrolled(h, "ada@example.com");
    const unstarted = await (await ada.v.get("/account/totp/replace")).text();
    const page = await begun(ada.v, "/account/totp/replace");
    const next = secretOf(page);

    const refused = await ada.v.submit(page, "/account/totp/replace", { code: await wrongCode(h, next) });
    const refusedHtml = await refused.text();
    const reloaded = await (await ada.v.get("/account/totp/replace")).text();
    const replaced = await ada.v.submit(reloaded, "/account/totp/replace", { code: await authenticator(h, next) });

    expect({
      unstarted: { begin: textOf(unstarted, "button", 'data-ref="totp-begin"'), secret: secretOf(unstarted) },
      fresh: next.length > 0 && next !== ada.secret,
      refused: { status: refused.status, secret: secretOf(refusedHtml), error: textOf(refusedHtml, "p", 'data-slot="field-error"') },
      reloaded: secretOf(reloaded),
      replaced: locationOf(replaced),
    }).toEqual({
      unstarted: { begin: "Set up the new app", secret: "" },
      fresh: true,
      refused: { status: 422, secret: next, error: "That code did not match. Enter the code your app shows now." },
      reloaded: next,
      replaced: { status: 303, location: "/account/totp" },
    });
  });
});
