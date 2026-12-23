import { beforeAll, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { generateUuidv7 } from "../../storage/db/uuid";
import { lateLandingLogger } from "../../testing/logs";
import { AuthStoreError } from "../errors";
import { createFakeFactorCaller } from "../factors/factors.fixture";
import { createFactorRegistry } from "../factors/registry";
import type {
  AuthFactorCaller,
  AuthFactorChallenge,
  AuthFactorReason,
  AuthFactorVerified,
  AuthSecondFactorRequirement,
  EnrollableFactorService,
  RecoveryCodeFactorService,
} from "../factors/types";
import type { ImplicitFactorService } from "../factors/types";
import { importAuthKeyRing } from "../keys/ring";
import type { AuthFactor, AuthUser, FactorStore, OtpStateStore, UserStore } from "../types";
import { createSigninFlow, redactSigninReason } from "./signin";
import type { AuthIssueOutcome } from "./types";
import type { AuthSigninNotice, AuthSigninOptions, AuthSigninReason } from "./types";

const fixedUserId = generateUuidv7();
const EMAIL = "Person@Example.COM";
const EMAIL_KEY = "person@example.com";
const AT = 1_700_000_000_000;

let ring: KeyRing;

beforeAll(async () => {
  ring = await importAuthKeyRing(["e7ae715d21b12b5421420dbb7636a3a37ff40dc73df25691a57fb38cf9fa25a2"]);
});

interface FactorSpy {
  challenged: string[];
  verified: string[];
  verdict?: Result<AuthFactorVerified, AuthFactorReason>;
}

const OTP_TTL_MS = 600_000;

function implicitFactor(
  spy: FactorSpy,
  verdict: Result<AuthFactorVerified, AuthFactorReason> = ok({ kind: "email-otp", userId: fixedUserId, verifiedAt: AT }),
): ImplicitFactorService<"email-otp"> {
  return {
    kind: "email-otp",
    enrollment: "implicit",
    capabilities: { stepUp: true },
    challengeTtlMs: OTP_TTL_MS,
    codeDigits: 6,
    codePeriodSeconds: null,
    reissueAfterMs: null,
    createChallenge: (userId, at) => {
      spy.challenged.push(userId);
      return Promise.resolve(ok({ kind: "email-otp", expiresAt: at + 1_000 } as AuthFactorChallenge));
    },
    verifyChallenge: (userId) => {
      spy.verified.push(userId);
      return Promise.resolve(verdict);
    },
    listEnrollments: () => Promise.resolve(ok([])),
  };
}

function totpFactor(spy: FactorSpy): EnrollableFactorService<"totp-app"> {
  return {
    kind: "totp-app",
    enrollment: "explicit",
    capabilities: { stepUp: true },
    challengeTtlMs: 30_000,
    codeDigits: 6,
    codePeriodSeconds: null,
    reissueAfterMs: null,
    createChallenge: (userId, at) => {
      spy.challenged.push(userId);
      return Promise.resolve(ok({ kind: "totp-app", expiresAt: at + 30_000 } as AuthFactorChallenge));
    },
    verifyChallenge: (userId) => {
      spy.verified.push(userId);
      return Promise.resolve(spy.verdict ?? ok({ kind: "totp-app", userId, verifiedAt: AT }));
    },
    beginEnrollment: () => Promise.resolve(err("unrecognized" as const)),
    completeEnrollment: () => Promise.resolve(err("unrecognized" as const)),
    listEnrollments: () => Promise.resolve(ok([])),
  };
}

const RECOVERY_CODE: RecoveryCodeFactorService = {
  kind: "recovery-code",
  enrollment: "explicit",
  capabilities: { stepUp: true },
  challengeTtlMs: 900_000,
  codeDigits: null,
  codePeriodSeconds: null,
  reissueAfterMs: null,
  createChallenge: () => Promise.resolve(err("not-enrolled" as const)),
  verifyChallenge: () => Promise.resolve(err("not-enrolled" as const)),
  beginEnrollment: () => Promise.resolve(err("unrecognized" as const)),
  completeEnrollment: () => Promise.resolve(err("unrecognized" as const)),
  listEnrollments: () => Promise.resolve(ok([])),
  remaining: () => Promise.resolve(ok(0)),
};

function createFakeFactorStore(enrolled: readonly AuthFactor[] = []): FactorStore {
  return {
    listByUser: () => Promise.resolve(ok(enrolled)),
    find: () => Promise.resolve(ok(null)),
    listConfirmedKinds: (_userId, kinds) =>
      Promise.resolve(ok(enrolled.filter((row) => kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind))),
    enroll: () => Promise.resolve(err(new AuthStoreError("unavailable", "factors.enroll"))),
    confirm: () => Promise.resolve(ok(true)),
    countAttempt: (userId, kind) =>
      Promise.resolve(ok({ factor: enrolled.find((row) => row.userId === userId && row.kind === kind) ?? null, lockStarted: false })),
    recordVerification: () => Promise.resolve(ok(true)),
    replaceSecret: () => Promise.resolve(ok(true)),
    countSecretsNotUnder: () => Promise.resolve(ok(0)),
    remove: () => Promise.resolve(ok("changed" as const)),
  };
}

function userRow(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: fixedUserId,
    email: "person@example.com",
    emailKey: EMAIL_KEY,
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function createFakeUsers(rows: readonly AuthUser[]) {
  const held = [...rows];
  const verifiedAt: number[] = [];
  const reads: string[] = [];
  const store: UserStore = {
    findById: (id) => {
      reads.push("findById");
      return Promise.resolve(ok(held.find((row) => row.id === id) ?? null));
    },
    findByEmailKey: (emailKey) => {
      reads.push("findByEmailKey");
      return Promise.resolve(ok(held.find((row) => row.emailKey === emailKey) ?? null));
    },
    findByWebAuthnId: () => Promise.resolve(ok(null)),
    create: () => Promise.reject(new Error("not used")),
    setWebAuthnIdIfAbsent: () => Promise.resolve(ok(null)),
    markEmailVerified: (_id, _emailKey, at) => {
      verifiedAt.push(at);
      return Promise.resolve(ok(true));
    },
    claimEmailChange: () => Promise.resolve(ok(true)),
    changeEmail: () => Promise.resolve(ok(true)),
  };
  return { store, verifiedAt, reads };
}

function decoyStores(calls: string[] = []): { state: OtpStateStore } {
  return {
    state: {
      issue: () => Promise.resolve(ok({ status: "issued" as const })),
      countAttempt: (userId) => {
        calls.push(`countAttempt:${userId}`);
        return Promise.resolve(ok({ state: null, ceilingReached: false }));
      },
      read: (userId) => {
        calls.push(`read:${userId}`);
        return Promise.resolve(ok(null));
      },
      discard: () => Promise.resolve(ok()),
      clear: () => Promise.resolve(ok(null)),
      unlock: () => Promise.resolve(ok(false)),
    },
  };
}

function capturingLogger() {
  const records: { level: string; message: string; data: Record<string, unknown> | undefined }[] = [];
  const logger = createLogger("auth/flows", {
    channels: [{ write: (record: LogRecord) => void records.push({ level: record.level, message: record.message, data: record.data }) }],
  });
  return { logger, records };
}

function createFakeDeferral() {
  const scheduled: Promise<AuthIssueOutcome>[] = [];
  return { defer: (work: Promise<unknown>) => void scheduled.push(work as Promise<AuthIssueOutcome>), scheduled };
}

interface Scene {
  users: ReturnType<typeof createFakeUsers>;
  deferral: ReturnType<typeof createFakeDeferral>;
  primary: FactorSpy;
  stepUp: FactorSpy;
  decoyed: string[];
}

function flow(
  world: Scene,
  requirement: AuthSecondFactorRequirement | "none" = "none",
  enrolled: readonly AuthFactor[] = [],
  verdict?: Result<AuthFactorVerified, AuthFactorReason>,
  overrides: Partial<AuthSigninOptions> = {},
) {
  const primary = implicitFactor(world.primary, verdict);
  const factors =
    requirement === "none"
      ? { primary }
      : { primary, second: { offered: [{ service: totpFactor(world.stepUp), requirement }] as const, recovery: RECOVERY_CODE } };
  const options: AuthSigninOptions = {
    keys: ring,
    users: world.users.store,
    ...decoyStores(world.decoyed),
    factors: createFactorRegistry(createFakeFactorStore(enrolled), factors),
    defer: world.deferral.defer,
    ...overrides,
  };
  return createSigninFlow(options);
}

function scene(users: readonly AuthUser[] = [userRow()]): Scene {
  return {
    users: createFakeUsers(users),
    deferral: createFakeDeferral(),
    primary: { challenged: [], verified: [] },
    stepUp: { challenged: [], verified: [] },
    decoyed: [],
  };
}

function factorRow(kind: AuthFactor["kind"], confirmedAt: number | null): AuthFactor {
  return {
    id: generateUuidv7(),
    userId: fixedUserId,
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("createSigninFlow — anti-enumeration on complete", () => {
  const DEACTIVATED = userRow({ deactivatedAt: 1_650_000_000_000 });

  async function work(world: Scene, email: string) {
    const outcome = await flow(world, "none", [], err("unrecognized" as const)).complete(email, "000000", AT, createFakeFactorCaller());
    return { reads: world.users.reads, verified: world.primary.verified.length, decoyed: world.decoyed, outcome };
  }

  it("performs the same user-store reads on the unknown, deactivated and known branches", async () => {
    const unknown = await work(scene([]), "nobody@example.com");
    const deactivated = await work(scene([DEACTIVATED]), EMAIL);
    const known = await work(scene(), EMAIL);

    expect(unknown.reads).toEqual(["findByEmailKey"]);
    expect(deactivated.reads).toEqual(["findByEmailKey"]);
    expect(known.reads).toEqual(["findByEmailKey"]);
  });

  it("spends the decoy's counted attempt and read on both refusing branches, and never on the known one", async () => {
    const unknown = await work(scene([]), "nobody@example.com");
    const deactivated = await work(scene([DEACTIVATED]), EMAIL);
    const known = await work(scene(), EMAIL);

    expect(unknown.decoyed.map((call) => call.split(":")[0])).toEqual(["countAttempt", "read"]);
    expect(unknown.decoyed.some((call) => call.endsWith(fixedUserId))).toBe(false);
    expect(deactivated.decoyed).toEqual(unknown.decoyed);
    expect({ decoyed: known.decoyed, verified: known.verified }).toEqual({ decoyed: [], verified: 1 });
  });

  it("reaches no factor on either refusing branch, so nothing is spent against a code that does not exist", async () => {
    expect((await work(scene([]), "nobody@example.com")).verified).toBe(0);
    expect((await work(scene([DEACTIVATED]), EMAIL)).verified).toBe(0);
  });

  it("still answers each branch with its own operator reason, which the redaction folds", async () => {
    const unknown = await work(scene([]), "nobody@example.com");
    const deactivated = await work(scene([DEACTIVATED]), EMAIL);
    expect(unknown.outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(deactivated.outcome).toEqual({ ok: false, error: "deactivated" });
    expect(redactSigninReason("deactivated")).toBe(redactSigninReason("unrecognized"));
  });

  it("answers a throttled known address exactly as it answers an unknown one", async () => {
    const throttled = await flow(scene(), "none", [], err("too-many-attempts" as const)).complete(EMAIL, "000000", AT, createFakeFactorCaller());
    const tooSoon = await flow(scene(), "none", [], err("too-soon" as const)).complete(EMAIL, "000000", AT, createFakeFactorCaller());
    const unknown = await work(scene([]), "nobody@example.com");

    expect(throttled).toEqual({ ok: false, error: "unrecognized" });
    expect(tooSoon).toEqual({ ok: false, error: "unrecognized" });
    expect(throttled).toEqual(unknown.outcome);
  });

  it("answers a known address whose primary factor is locked, or just locked, exactly as it answers an unknown one", async () => {
    const unknown = await work(scene([]), "nobody@example.com");
    const outcomes = [];
    for (const reason of ["locked", "lock-started"] as const) {
      outcomes.push(await flow(scene(), "none", [], err(reason)).complete(EMAIL, "000000", AT, createFakeFactorCaller()));
    }
    expect(outcomes).toEqual([unknown.outcome, unknown.outcome]);
    expect(unknown.outcome).toEqual({ ok: false, error: "unrecognized" });
  });

  it("refuses a null binding on the known and unknown branches alike, before reading the user store", async () => {
    const caller = createFakeFactorCaller(null);
    const outcomes = [];
    for (const [world, email] of [
      [scene(), EMAIL],
      [scene([]), "nobody@example.com"],
      [scene([DEACTIVATED]), EMAIL],
    ] as const) {
      const outcome = await flow(world, "none", [], err("unavailable" as const)).complete(email, "000000", AT, caller);
      outcomes.push({ outcome, reads: world.users.reads, verified: world.primary.verified.length, decoyed: world.decoyed });
    }
    const refused = { outcome: { ok: false, error: "unavailable" }, reads: [], verified: 0, decoyed: [] };
    expect(outcomes).toEqual([refused, refused, refused]);
  });

  it("carries every other refusal through unfolded, so an operator still reads the true reason", async () => {
    const expired = await flow(scene(), "none", [], err("expired" as const)).complete(EMAIL, "000000", AT, createFakeFactorCaller());
    expect(expired).toEqual({ ok: false, error: "expired" });
  });
});

describe("createSigninFlow — the step-up path keeps the true reason", () => {
  it("answers `too-many-attempts` from stepUp rather than the primary path's folded refusal", async () => {
    const world = scene();
    const signin = flow(world, "mandatory", [factorRow("totp-app", 1)]);
    world.stepUp.verdict = err("too-many-attempts" as const);
    expect(await signin.stepUp(fixedUserId, "totp-app", "000000", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "too-many-attempts" });
  });

  it("answers `locked` and `lock-started` from stepUp, so the caller can tell the lock's start apart and notify once", async () => {
    const outcomes = [];
    for (const reason of ["locked", "lock-started"] as const) {
      const world = scene();
      world.stepUp.verdict = err(reason);
      outcomes.push(
        await flow(world, "mandatory", [factorRow("totp-app", 1)]).stepUp(fixedUserId, "totp-app", "000000", AT, createFakeFactorCaller()),
      );
    }
    expect(outcomes).toEqual([
      { ok: false, error: "locked" },
      { ok: false, error: "lock-started" },
    ]);
  });

  it("answers `unusable` from stepUp, so the caller can offer another factor rather than a wrong-code notice", async () => {
    const world = scene();
    const signin = flow(world, "mandatory", [factorRow("totp-app", 1)]);
    world.stepUp.verdict = err("unusable" as const);
    expect(await signin.stepUp(fixedUserId, "totp-app", "000000", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unusable" });
  });
});

describe("createSigninFlow — anti-enumeration on request", () => {
  it("answers a registered address and an unknown one with the identical value", async () => {
    const known = scene();
    const unknown = scene([]);
    expect(flow(known).request(EMAIL, AT, createFakeFactorCaller())).toEqual(
      flow(unknown).request("nobody@example.com", AT, createFakeFactorCaller()),
    );
    await Promise.all([...known.deferral.scheduled, ...unknown.deferral.scheduled]);
  });

  it("schedules deferred work on the unknown-address branch too, and that work is the decoy", async () => {
    const unknown = scene([]);
    flow(unknown).request("nobody@example.com", AT, createFakeFactorCaller());
    expect(unknown.deferral.scheduled).toHaveLength(1);
    expect(await (unknown.deferral.scheduled[0] as Promise<AuthIssueOutcome>)).toBe("decoyed");
    expect(unknown.primary.challenged).toEqual([]);
  });

  it("schedules a real challenge on the known-address branch, off the caller's clock", async () => {
    const known = scene();
    known.deferral.scheduled.length = 0;
    flow(known).request(EMAIL, AT, createFakeFactorCaller());
    expect(known.deferral.scheduled).toHaveLength(1);
    expect(known.primary.challenged).toEqual([]);
    expect(await (known.deferral.scheduled[0] as Promise<AuthIssueOutcome>)).toBe("challenged");
    expect(known.primary.challenged).toEqual([fixedUserId]);
  });

  it("folds a case-different spelling of one mailbox onto the same account", async () => {
    const known = scene();
    flow(known).request("PERSON@EXAMPLE.COM", AT, createFakeFactorCaller());
    expect(await (known.deferral.scheduled[0] as Promise<AuthIssueOutcome>)).toBe("challenged");
  });
});

describe("createSigninFlow — a store failure returned inside the deferred work", () => {
  it("logs the outage, never reports it to the caller, and challenges nobody when the address lookup fails", async () => {
    const world = scene();
    const captured = capturingLogger();
    const failure = new AuthStoreError("unavailable", "users.findByEmailKey");
    const users: UserStore = { ...world.users.store, findByEmailKey: () => Promise.resolve(err(failure)) };
    const answered = flow(world, "none", [], undefined, { users, logger: captured.logger }).request(EMAIL, AT, createFakeFactorCaller());
    expect(answered).toEqual({ kind: "email-otp", expiresAt: AT + OTP_TTL_MS });
    expect(await Promise.all(world.deferral.scheduled)).toEqual(["unavailable"]);
    expect({ challenged: world.primary.challenged, decoyed: world.decoyed, records: captured.records }).toEqual({
      challenged: [],
      decoyed: [],
      records: [{ level: "error", message: "auth.signin.issue.failed", data: { thrown: { type: "AuthStoreError" } } }],
    });
  });

  it("settles to unavailable with no challenge and no log line when the primary factor refuses with unavailable", async () => {
    const world = scene();
    const captured = capturingLogger();
    const factors = createFactorRegistry(createFakeFactorStore(), {
      primary: { ...implicitFactor(world.primary), createChallenge: () => Promise.resolve(err("unavailable" as const)) },
    });
    const answered = flow(world, "none", [], undefined, { factors, logger: captured.logger }).request(EMAIL, AT, createFakeFactorCaller());
    expect(answered).toEqual({ kind: "email-otp", expiresAt: AT + OTP_TTL_MS });
    expect(await Promise.all(world.deferral.scheduled)).toEqual(["unavailable"]);
    expect({ challenged: world.primary.challenged, records: captured.records }).toEqual({ challenged: [], records: [] });
  });
});

describe("createSigninFlow — a deferred failure logged to an asynchronous channel", () => {
  it("settles the deferred work only once the failure's log write has landed", async () => {
    const world = scene();
    const late = lateLandingLogger();
    const failure = new AuthStoreError("unavailable", "users.findByEmailKey");
    const users: UserStore = { ...world.users.store, findByEmailKey: () => Promise.resolve(err(failure)) };
    flow(world, "none", [], undefined, { users, logger: late.logger }).request(EMAIL, AT, createFakeFactorCaller());
    await Promise.all(world.deferral.scheduled);
    expect(late.landed).toEqual(["auth.signin.issue.failed"]);
  });
});

describe("createSigninFlow — a failure whose message names the address", () => {
  // A store's or a factor's message can echo the address it was asked about, and a stack repeats the message.
  const echoing = () => new Error(`D1_ERROR: lookup of ${EMAIL_KEY} (${EMAIL}) timed out`);

  for (const { name, type, overrides } of [
    {
      name: "the user store rejects",
      type: "Error",
      overrides: (world: Scene): Partial<AuthSigninOptions> => ({
        users: { ...world.users.store, findByEmailKey: () => Promise.reject(echoing()) },
      }),
    },
    {
      name: "the user store refuses",
      type: "AuthStoreError",
      overrides: (world: Scene): Partial<AuthSigninOptions> => ({
        users: {
          ...world.users.store,
          findByEmailKey: () => Promise.resolve(err(new AuthStoreError("unavailable", "users.findByEmailKey", { cause: echoing() }))),
        },
      }),
    },
  ]) {
    it(`logs the event and the error's type alone when ${name}, the address nowhere in the record`, async () => {
      const world = scene();
      const captured = capturingLogger();
      flow(world, "none", [], undefined, { ...overrides(world), logger: captured.logger }).request(EMAIL, AT, createFakeFactorCaller());
      expect(await Promise.all(world.deferral.scheduled)).toEqual(["unavailable"]);
      const serialized = JSON.stringify(captured.records).toLowerCase();
      expect({ records: captured.records, addressed: serialized.includes(EMAIL_KEY) }).toEqual({
        records: [{ level: "error", message: "auth.signin.issue.failed", data: { thrown: { type } } }],
        addressed: false,
      });
    });
  }
});

describe("createSigninFlow — a throw inside the deferred work", () => {
  const outage = new Error("D1 connection reset");

  for (const { name, seed, email, overrides } of [
    {
      name: "the user store rejects",
      seed: [userRow()],
      email: EMAIL,
      overrides: (world: Scene): Partial<AuthSigninOptions> => ({ users: { ...world.users.store, findByEmailKey: () => Promise.reject(outage) } }),
    },
    {
      name: "the primary factor rejects for a known address",
      seed: [userRow()],
      email: EMAIL,
      overrides: (world: Scene): Partial<AuthSigninOptions> => ({
        factors: createFactorRegistry(createFakeFactorStore(), {
          primary: { ...implicitFactor(world.primary), createChallenge: () => Promise.reject(outage) },
        }),
      }),
    },
    {
      name: "the decoy's state store rejects for an unknown address",
      seed: [],
      email: "nobody@example.com",
      overrides: (): Partial<AuthSigninOptions> => ({ state: { ...decoyStores().state, issue: () => Promise.reject(outage) } }),
    },
  ]) {
    it(`settles to unavailable and logs the error when ${name}`, async () => {
      const world = scene(seed);
      const captured = capturingLogger();
      const answered = flow(world, "none", [], undefined, { ...overrides(world), logger: captured.logger }).request(
        email,
        AT,
        createFakeFactorCaller(),
      );
      expect(answered).toEqual({ kind: "email-otp", expiresAt: AT + OTP_TTL_MS });
      expect(await Promise.all(world.deferral.scheduled)).toEqual(["unavailable"]);
      expect(captured.records).toEqual([{ level: "error", message: "auth.signin.issue.failed", data: { thrown: { type: "Error" } } }]);
    });
  }
});

describe("createSigninFlow — completing a sign-in", () => {
  it("refuses an unknown address without touching the factor", async () => {
    const unknown = scene([]);
    expect(await flow(unknown).complete("nobody@example.com", "123456", AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
    expect(unknown.primary.verified).toEqual([]);
  });

  it("passes the factor's own refusal straight through, except the four that name the address", async () => {
    const known = scene();
    const refused = await flow(known, "none", [], err("expired")).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(refused).toEqual({ ok: false, error: "expired" });
  });

  it("marks the address verified on the first pass of the primary factor", async () => {
    const known = scene([userRow({ emailVerifiedAt: null })]);
    const outcome = await flow(known).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(known.users.verifiedAt).toEqual([AT]);
    expect(outcome.ok && outcome.data.user.emailVerifiedAt).toBe(AT);
  });

  it("passes the primary factor's wrong-code count on, and adds no key for one where the factor reported none", async () => {
    const guessed = { factorKind: "email-otp", guesses: 4 } as const;
    const counted = await flow(scene(), "none", [], ok({ kind: "email-otp", userId: fixedUserId, verifiedAt: AT, guessed })).complete(
      EMAIL,
      "123456",
      AT,
      createFakeFactorCaller(),
    );
    const uncounted = await flow(scene()).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect({ counted: counted.ok && counted.data.guessed, uncounted: uncounted.ok && "guessed" in uncounted.data }).toEqual({
      counted: guessed,
      uncounted: false,
    });
  });

  it("does not re-mark an address that is already verified", async () => {
    const known = scene();
    await flow(known).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(known.users.verifiedAt).toEqual([]);
  });
});

describe("createSigninFlow — the second-factor requirement", () => {
  it("completes where no second factor is offered", async () => {
    const outcome = await flow(scene()).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(outcome.ok && outcome.data.resolution).toEqual({ status: "satisfied" });
  });

  it("answers `enrollment-required` as a success under `mandatory` with nothing enrolled", async () => {
    const outcome = await flow(scene(), "mandatory").complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.data.resolution).toEqual({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] });
  });

  it("completes under `optional` with nothing enrolled, and demands a step-up once one is", async () => {
    const empty = await flow(scene(), "optional").complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(empty.ok && empty.data.resolution).toEqual({ status: "satisfied" });

    const held = await flow(scene(), "optional", [factorRow("totp-app", 5_000)]).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect(held.ok && held.data.resolution).toEqual({ status: "step-up-required", kinds: ["totp-app"] });
  });

  it("asks the same of an admin as of anyone, since no requirement is scoped to roles", async () => {
    const outcomes = await Promise.all(
      (["mandatory", "optional"] as const).flatMap((requirement) =>
        [true, false].map((isAdmin) => flow(scene([userRow({ isAdmin })]), requirement).complete(EMAIL, "123456", AT, createFakeFactorCaller())),
      ),
    );
    expect(outcomes.map((outcome) => outcome.ok && outcome.data.resolution.status)).toEqual([
      "enrollment-required",
      "enrollment-required",
      "satisfied",
      "satisfied",
    ]);
  });
});

describe("createSigninFlow — a deactivated account", () => {
  const deactivated = () => scene([userRow({ deactivatedAt: 1_650_000_000_000 })]);

  it("refuses to complete a sign-in, without ever reaching the factor", async () => {
    const closed = deactivated();
    expect(await flow(closed).complete(EMAIL, "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "deactivated" });
    expect(closed.primary.verified).toEqual([]);
  });

  it("refuses to issue or to verify a step-up", async () => {
    const closed = deactivated();
    const built = flow(closed, "optional");
    expect(await built.requestStepUp(fixedUserId, "totp-app", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "deactivated" });
    expect(await built.stepUp(fixedUserId, "totp-app", "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "deactivated" });
    expect(closed.stepUp.challenged).toEqual([]);
    expect(closed.stepUp.verified).toEqual([]);
  });

  it("still issues the deferred challenge, because refusing it early would name the account", async () => {
    const closed = deactivated();
    flow(closed).request(EMAIL, AT, createFakeFactorCaller());
    expect(await (closed.deferral.scheduled[0] as Promise<AuthIssueOutcome>)).toBe("challenged");
  });
});

describe("createSigninFlow — the step-up entry points", () => {
  it("issues and verifies a step-up for an active account", async () => {
    const open = scene();
    const built = flow(open, "optional");
    expect(await built.requestStepUp(fixedUserId, "totp-app", AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "totp-app", expiresAt: AT + 30_000 },
    });
    expect(await built.stepUp(fixedUserId, "totp-app", "123456", AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "totp-app", userId: fixedUserId, verifiedAt: AT },
    });
  });

  it("refuses a kind that is not an offered step-up, and the primary factor from a user holding a second one", async () => {
    const world = scene();
    const built = flow(world, "optional", [factorRow("totp-app", 1)]);
    expect(await built.requestStepUp(fixedUserId, "email-otp", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "not-enrolled" });
    expect(await built.stepUp(fixedUserId, "email-otp", "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "not-enrolled" });
    expect(await built.stepUp(fixedUserId, "passkey", "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "not-enrolled" });
    expect({ challenged: world.primary.challenged.length, verified: world.primary.verified.length }).toEqual({ challenged: 0, verified: 0 });
  });

  it("answers `locked` from a step-up request whose emailed codes are locked, so the identified caller can be told why no code came", async () => {
    const world = scene();
    const primary = { ...implicitFactor(world.primary), createChallenge: () => Promise.resolve(err("locked" as const)) };
    const built = flow(world, "none", [], undefined, { factors: createFactorRegistry(createFakeFactorStore([]), { primary }) });
    expect(await built.requestStepUp(fixedUserId, "email-otp", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "locked" });
  });

  it("re-proves a user holding no second factor through the primary factor", async () => {
    const world = scene();
    const built = flow(world, "optional");
    expect((await built.requestStepUp(fixedUserId, "email-otp", AT, createFakeFactorCaller())).ok).toBe(true);
    expect(await built.stepUp(fixedUserId, "email-otp", "123456", AT, createFakeFactorCaller())).toMatchObject({
      ok: true,
      data: { kind: "email-otp", userId: fixedUserId },
    });
    expect({ challenged: world.primary.challenged.length, verified: world.primary.verified.length }).toEqual({ challenged: 1, verified: 1 });
  });

  it("refuses a user the store does not hold", async () => {
    const built = flow(scene([]), "optional");
    expect(await built.stepUp(fixedUserId, "totp-app", "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("createSigninFlow — a store outage", () => {
  const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "factors.listConfirmedKinds")));

  function unresolvable(world: Scene) {
    const registry = createFactorRegistry(createFakeFactorStore([]), { primary: implicitFactor(world.primary) });
    return flow(world, "none", [], undefined, { factors: { ...registry, resolve: outage } });
  }

  it("answers `unavailable` from a primary-factor step-up whose second-factor resolution cannot be read, reaching no factor", async () => {
    const world = scene();
    const built = unresolvable(world);
    expect({
      requested: await built.requestStepUp(fixedUserId, "email-otp", AT, createFakeFactorCaller()),
      steppedUp: await built.stepUp(fixedUserId, "email-otp", "123456", AT, createFakeFactorCaller()),
      reached: world.primary.challenged.length + world.primary.verified.length,
    }).toEqual({ requested: { ok: false, error: "unavailable" }, steppedUp: { ok: false, error: "unavailable" }, reached: 0 });
  });

  it("answers `unavailable` from a sign-in or a step-up whose account cannot be read, reaching no factor", async () => {
    const world = scene();
    const unread = () => Promise.resolve(err(new AuthStoreError("unavailable", "users")));
    const built = flow(world, "optional", [], undefined, { users: { ...world.users.store, findById: unread, findByEmailKey: unread } });
    expect({
      completed: await built.complete(EMAIL, "123456", AT, createFakeFactorCaller()),
      requested: await built.requestStepUp(fixedUserId, "totp-app", AT, createFakeFactorCaller()),
      steppedUp: await built.stepUp(fixedUserId, "totp-app", "123456", AT, createFakeFactorCaller()),
      reached: [...world.primary.verified, ...world.stepUp.challenged, ...world.stepUp.verified, ...world.decoyed],
    }).toEqual({
      completed: { ok: false, error: "unavailable" },
      requested: { ok: false, error: "unavailable" },
      steppedUp: { ok: false, error: "unavailable" },
      reached: [],
    });
  });

  it("answers `unavailable` from a sign-in whose second-factor resolution cannot be read", async () => {
    expect(await unresolvable(scene()).complete(EMAIL, "123456", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
  });

  it("refuses a first sign-in whose account was deactivated or moved to another address once the code had verified", async () => {
    const world = scene([userRow({ emailVerifiedAt: null })]);
    const asked: unknown[] = [];
    const markEmailVerified: UserStore["markEmailVerified"] = (id, emailKey, at) => (asked.push([id, emailKey, at]), Promise.resolve(ok(false)));
    const users: UserStore = { ...world.users.store, markEmailVerified };
    const outcome = await flow(world, "none", [], undefined, { users }).complete(EMAIL, "123456", AT, createFakeFactorCaller());
    expect({ outcome, asked }).toEqual({ outcome: { ok: false, error: "unrecognized" }, asked: [[fixedUserId, userRow().emailKey, AT]] });
  });

  it("answers `unavailable` from a first sign-in whose address cannot be marked verified", async () => {
    const world = scene([userRow({ emailVerifiedAt: null })]);
    const users: UserStore = { ...world.users.store, markEmailVerified: () => Promise.resolve(err(new AuthStoreError("unavailable", "users"))) };
    expect(await flow(world, "none", [], undefined, { users }).complete(EMAIL, "123456", AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});

describe("createSigninFlow — the browser a code is bound to", () => {
  it("hands each factor call the caller its own entry point was given, so a code is issued to and checked against the browser that asked", async () => {
    const seen: [string, AuthFactorCaller][] = [];
    const primary = implicitFactor({ challenged: [], verified: [] });
    const second = totpFactor({ challenged: [], verified: [] });
    const recordedPrimary: ImplicitFactorService<"email-otp"> = {
      ...primary,
      createChallenge: (userId, at, caller) => (seen.push(["email-otp challenge", caller]), primary.createChallenge(userId, at, caller)),
      verifyChallenge: (userId, code, at, caller) => (seen.push(["email-otp verify", caller]), primary.verifyChallenge(userId, code, at, caller)),
    };
    const recordedSecond: EnrollableFactorService<"totp-app"> = {
      ...second,
      createChallenge: (userId, at, caller) => (seen.push(["totp-app challenge", caller]), second.createChallenge(userId, at, caller)),
      verifyChallenge: (userId, code, at, caller) => (seen.push(["totp-app verify", caller]), second.verifyChallenge(userId, code, at, caller)),
    };
    const world = scene();
    const built = flow(world, "none", [], undefined, {
      factors: createFactorRegistry(createFakeFactorStore([factorRow("totp-app", 1)]), {
        primary: recordedPrimary,
        second: { offered: [{ service: recordedSecond, requirement: "optional" }], recovery: RECOVERY_CODE },
      }),
    });

    built.request(EMAIL, AT, createFakeFactorCaller("asked"));
    await Promise.all(world.deferral.scheduled);
    await built.complete(EMAIL, "123456", AT, createFakeFactorCaller("completed"));
    await built.requestStepUp(fixedUserId, "totp-app", AT, createFakeFactorCaller("stepping"));
    await built.stepUp(fixedUserId, "totp-app", "123456", AT, createFakeFactorCaller("stepped"));

    expect(seen).toEqual([
      ["email-otp challenge", createFakeFactorCaller("asked")],
      ["email-otp verify", createFakeFactorCaller("completed")],
      ["totp-app challenge", createFakeFactorCaller("stepping")],
      ["totp-app verify", createFakeFactorCaller("stepped")],
    ]);
  });
});

describe("redactSigninReason", () => {
  it("folds a deactivated account onto the answer an unknown address gets", () => {
    expect(redactSigninReason("deactivated")).toBe(redactSigninReason("unrecognized"));
    expect(redactSigninReason("deactivated")).toBe("unrecognized");
  });

  it("collapses every membership-revealing reason and keeps throttling, outage and an unusable factor apart", () => {
    const table: Record<AuthSigninReason, AuthSigninNotice> = {
      deactivated: "unrecognized",
      expired: "unrecognized",
      consumed: "unrecognized",
      "already-enrolled": "unrecognized",
      "not-enrolled": "unrecognized",
      unrecognized: "unrecognized",
      "too-many-attempts": "throttled",
      "too-soon": "throttled",
      locked: "locked",
      "lock-started": "locked",
      unavailable: "unavailable",
      unusable: "unusable",
    };
    const rows = Object.entries(table) as [AuthSigninReason, AuthSigninNotice][];
    expect(rows.map(([reason]) => [reason, redactSigninReason(reason)])).toEqual(rows);
  });
});

describe("createSigninFlow — the challenge lifetime it reports", () => {
  it("reports the lifetime the primary factor enforces, and has no lifetime of its own to disagree with it", () => {
    const world = scene();
    const registry = flow(world).request("person@example.com", AT, createFakeFactorCaller());
    expect(registry).toEqual({ kind: "email-otp", expiresAt: AT + OTP_TTL_MS });
  });

  it("moves with the factor, so the two cannot be configured apart", () => {
    const world = scene();
    const brief: ImplicitFactorService<"email-otp"> = { ...implicitFactor(world.primary), challengeTtlMs: 90_000 };
    const options: AuthSigninOptions = {
      keys: ring,
      users: world.users.store,
      ...decoyStores(),
      factors: createFactorRegistry(createFakeFactorStore([]), { primary: brief }),
      defer: world.deferral.defer,
    };
    expect(createSigninFlow(options).request("person@example.com", AT, createFakeFactorCaller())).toEqual({
      kind: "email-otp",
      expiresAt: AT + 90_000,
    });
  });
});
