import { describe, expect, it } from "bun:test";

import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_RECOVERY_CODE_COUNT, AUTH_TOTP_LOCKOUT_MS, AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import { AuthStoreError } from "../errors";
import type { AuthChallenge, AuthFactor, AuthFactorInput, FactorStore, RecoveryCodeStore } from "../types";
import { createFakeFactorCaller, createFakeChallengeStore } from "./factors.fixture";
import { createRecoveryCodeFactor, formatRecoveryCode, hashRecoveryCode, normalizeRecoveryCode } from "./recovery-code";

const fixedUserId = generateUuidv7();
const AT = 1_700_000_000_000;
const signedIn = createFakeFactorCaller("browser-a", new Uint8Array(32).fill(6));
const CODE_SHAPE = /^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){5}$/;

interface CodeRow {
  hash: string;
  staged: boolean;
  usedAt: number | null;
}

interface World {
  factors: FactorStore;
  codes: RecoveryCodeStore;
  challenges: ReturnType<typeof createFakeChallengeStore>;
  rows: AuthFactor[];
  codeRows: CodeRow[];
  stagedHashes: Uint8Array[];
  origins: [string, Uint8Array | null][];
}

function world(): World {
  const rows: AuthFactor[] = [];
  const origins: [string, Uint8Array | null][] = [];
  const codeRows: CodeRow[] = [];
  const stagedHashes: Uint8Array[] = [];
  const find = (kind: string) => rows.find((row) => row.userId === fixedUserId && row.kind === kind) ?? null;
  const update = (id: string, patch: Partial<AuthFactor>) => {
    const index = rows.findIndex((row) => row.id === id);
    if (index >= 0) rows[index] = { ...(rows[index] as AuthFactor), ...patch };
  };

  const factors: FactorStore = {
    listByUser: async () => ok(rows),
    find: async (_userId, kind) => ok(find(kind)),
    listConfirmedKinds: async (_userId, kinds) =>
      ok(rows.filter((row) => kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
    enroll: async (input: AuthFactorInput, at) => {
      const row: AuthFactor = {
        id: generateUuidv7(),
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
      rows.push(row);
      return ok(row);
    },
    confirm: async () => ok(true),
    countAttempt: async (_userId, kind, at, { maxAttempts, lockoutMs }) => {
      const row = find(kind);
      if (!row) return ok({ factor: null, lockStarted: false });
      if (row.failedAttempts >= maxAttempts && row.updatedAt > at - lockoutMs) return ok({ factor: null, lockStarted: false });
      const failedAttempts = row.failedAttempts >= maxAttempts ? 1 : row.failedAttempts + 1;
      update(row.id, { failedAttempts, updatedAt: at });
      return ok({ factor: { ...row, failedAttempts, updatedAt: at }, lockStarted: false });
    },
    recordVerification: async () => ok(true),
    replaceSecret: async () => ok(true),
    countSecretsNotUnder: async () => ok(0),
    remove: async () => ok("changed" as const),
  };

  const codes: RecoveryCodeStore = {
    stage: async (_userId, hashes) => {
      for (let index = codeRows.length - 1; index >= 0; index--) if (codeRows[index]?.staged) codeRows.splice(index, 1);
      for (const hash of hashes) {
        stagedHashes.push(hash);
        codeRows.push({ hash: bytesToHex(hash), staged: true, usedAt: null });
      }
      return ok(undefined);
    },
    holdsStaged: async (_userId, hash) => ok(codeRows.some((row) => row.staged && row.hash === bytesToHex(hash))),
    commit: async (_userId, factorId, hash, at, origin) => {
      origins.push(["commit", origin.sessionTokenHash]);
      const swapped = codeRows.some((row) => row.staged && row.hash === bytesToHex(hash));
      if (!swapped) return ok(false);
      for (let index = codeRows.length - 1; index >= 0; index--) if (!codeRows[index]?.staged) codeRows.splice(index, 1);
      for (const row of codeRows) row.staged = false;
      const factor = rows.find((row) => row.id === factorId);
      update(factorId, { confirmedAt: factor?.confirmedAt ?? at, failedAttempts: 0, updatedAt: at });
      return ok(true);
    },
    consume: async (_userId, factorId, hash, at, _guessFloor, origin) => {
      origins.push(["consume", origin.sessionTokenHash]);
      const row = codeRows.find((held) => !held.staged && held.usedAt === null && held.hash === bytesToHex(hash));
      if (!row) return ok({ consumed: false, guesses: null });
      row.usedAt = at;
      update(factorId, { failedAttempts: 0 });
      return ok({ consumed: true, guesses: null });
    },
    remaining: async () => ok(codeRows.filter((row) => !row.staged && row.usedAt === null).length),
  };

  return { factors, codes, challenges: createFakeChallengeStore(), rows, codeRows, stagedHashes, origins };
}

async function issued(held: World, at = AT): Promise<string[]> {
  const begun = await createRecoveryCodeFactor(held).beginEnrollment(fixedUserId, at, createFakeFactorCaller());
  if (!begun.ok) throw new Error(`beginEnrollment refused: ${begun.error}`);
  return (begun.data.options as { codes: string[] }).codes;
}

async function confirmedCodes(held: World): Promise<string[]> {
  const codes = await issued(held);
  const confirmed = await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, codes[0] as string, AT, signedIn);
  if (!confirmed.ok) throw new Error(`completeEnrollment refused: ${confirmed.error}`);
  return codes;
}

describe("createRecoveryCodeFactor — the session a code change names", () => {
  it("hands the store the acting session's hash on the confirming commit and on a spent code", async () => {
    const keep = new Uint8Array(32).fill(5);
    const held = world();
    const codes = await issued(held);
    const factor = createRecoveryCodeFactor(held);
    await factor.completeEnrollment(fixedUserId, codes[0] as string, AT, createFakeFactorCaller("browser-a", keep));
    await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 1, createFakeFactorCaller("browser-a", keep));
    expect(held.origins).toEqual([
      ["commit", keep],
      ["consume", keep],
    ]);
  });
});

describe("createRecoveryCodeFactor — the guess budget it spends under", () => {
  it("spends a step-up's guesses under its window alone, with no ceiling, from the acting session, and never a confirmation's", async () => {
    const keep = new Uint8Array(32).fill(5);
    const held = world();
    const codes = await issued(held);
    const spends: unknown[] = [];
    const count = held.factors.countAttempt;
    held.factors.countAttempt = (...args) => {
      spends.push(args.slice(1));
      return count(...args);
    };
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 3, lockoutMs: 120_000 });
    await factor.completeEnrollment(fixedUserId, codes[0] as string, AT, createFakeFactorCaller("browser-a", keep));
    await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 1, createFakeFactorCaller("browser-a", null));
    const budget = { maxAttempts: 3, lockoutMs: 120_000, ceiling: null };
    expect(spends).toEqual([["recovery-code", AT + 1, budget, { sessionTokenHash: null }]]);
  });
});

describe("createRecoveryCodeFactor — the authenticator-app guesses a spent code clears", () => {
  async function spentWith(guesses: number | null) {
    const held = world();
    const codes = await confirmedCodes(held);
    const floors: number[] = [];
    const consume = held.codes.consume;
    held.codes.consume = async (userId, factorId, hash, at, guessFloor, origin) => {
      floors.push(guessFloor);
      const consumed = await consume(userId, factorId, hash, at, guessFloor, origin);
      return consumed.ok ? ok({ ...consumed.data, guesses }) : consumed;
    };
    const verified = await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, codes[1] as string, AT + 1, createFakeFactorCaller());
    return { verified, floors };
  }

  it("spends a code under the authenticator app's default maxAttempts as the floor, and answers the count the store recorded as that factor's", async () => {
    expect(await spentWith(6)).toEqual({
      verified: {
        ok: true,
        data: { kind: "recovery-code", userId: fixedUserId, verifiedAt: AT + 1, guessed: { factorKind: "totp-app", guesses: 6 } },
      },
      floors: [AUTH_TOTP_MAX_ATTEMPTS],
    });
  });

  it("answers no count, and no key for one, where the store recorded none", async () => {
    const { verified } = await spentWith(null);
    expect(verified.ok && "guessed" in verified.data).toBe(false);
  });
});

describe("formatRecoveryCode", () => {
  it("spells the bytes as RFC 4648 base32 in dash-separated groups of four", () => {
    // RFC 4648 base32 of the fifteen ASCII bytes "forge recovery!", computed outside forge.
    expect(formatRecoveryCode(new TextEncoder().encode("forge recovery!"))).toBe("MZXX-EZ3F-EBZG-KY3P-OZSX-E6JB");
  });
});

describe("createRecoveryCodeFactor — issuing a set", () => {
  it("issues the configured count of distinct 24-character codes in groups of four", async () => {
    const codes = await issued(world());
    expect(codes).toHaveLength(AUTH_RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(AUTH_RECOVERY_CODE_COUNT);
    expect(codes.filter((code) => !CODE_SHAPE.test(code))).toEqual([]);
  });

  it("hands the store only the SHA-256 of each code, never the code itself", async () => {
    const held = world();
    const codes = await issued(held);
    const expected = await Promise.all(codes.map(async (code) => bytesToHex(await sha256(code.replaceAll("-", "")))));
    expect(held.stagedHashes.map((hash) => bytesToHex(hash))).toEqual(expected);
    expect(held.codeRows.some((row) => codes.some((code) => row.hash.includes(code.replaceAll("-", ""))))).toBe(false);
  });

  it("leaves the row unconfirmed until one of the issued codes is typed back", async () => {
    const held = world();
    await issued(held);
    expect(held.rows.map((row) => row.confirmedAt)).toEqual([null]);
  });
});

describe("createRecoveryCodeFactor — confirming a set", () => {
  it("refuses a caller whose session holds no token, committing nothing", async () => {
    const held = world();
    const codes = await issued(held);
    const outcome = await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, codes[0] as string, AT, createFakeFactorCaller());
    expect({ outcome, commits: held.origins, confirmed: held.rows[0]?.confirmedAt }).toEqual({
      outcome: { ok: false, error: "unavailable" },
      commits: [],
      confirmed: null,
    });
  });

  it("commits the staged set and confirms the row on a code from it", async () => {
    const held = world();
    await confirmedCodes(held);
    expect({ confirmed: held.rows[0]?.confirmedAt, remaining: await createRecoveryCodeFactor(held).remaining(fixedUserId) }).toEqual({
      confirmed: AT,
      remaining: { ok: true, data: AUTH_RECOVERY_CODE_COUNT },
    });
  });

  it("refuses a code whose staged set another confirmation already swapped in, so only the confirmation that swapped it succeeds", async () => {
    const held = world();
    const codes = await issued(held);
    held.codes.commit = async () => ok(false);
    expect(await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, codes[0] as string, AT, signedIn)).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("refuses a code that is not in the staged set", async () => {
    const held = world();
    await issued(held);
    expect(await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT, signedIn)).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("keeps the live set usable after a regeneration until the new set is confirmed", async () => {
    const held = world();
    const live = await confirmedCodes(held);
    await issued(held, AT + 1);
    expect(await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, live[1] as string, AT + 2, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "recovery-code", userId: fixedUserId, verifiedAt: AT + 2 },
    });
  });

  it("retires the old set once the regenerated one is confirmed", async () => {
    const held = world();
    const live = await confirmedCodes(held);
    const fresh = await issued(held, AT + 1);
    await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, fresh[0] as string, AT + 2, signedIn);
    expect(await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, live[1] as string, AT + 3, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });
});

describe("createRecoveryCodeFactor — stepping up with a code", () => {
  it("accepts a live code once and refuses it the second time", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor(held);
    expect((await factor.verifyChallenge(fixedUserId, codes[2] as string, AT + 1, createFakeFactorCaller())).ok).toBe(true);
    expect(await factor.verifyChallenge(fixedUserId, codes[2] as string, AT + 2, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("accepts a code typed in lower case with spaces for separators", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const typed = (codes[3] as string).toLowerCase().replaceAll("-", " ");
    expect((await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, typed, AT + 1, createFakeFactorCaller())).ok).toBe(true);
  });

  it("refuses a row nobody confirmed as `not-enrolled`", async () => {
    const held = world();
    const codes = await issued(held);
    expect(await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, codes[0] as string, AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "not-enrolled",
    });
  });

  it("spends a guess on malformed input, before it is ever compared", async () => {
    const held = world();
    await confirmedCodes(held);
    await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, "not a code", AT + 1, createFakeFactorCaller());
    expect(held.rows[0]?.failedAttempts).toBe(1);
  });

  it("never trips the lockout on successful uses, however many more there are than the budget", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 2 });
    const accepted = [];
    for (const code of codes.slice(1, 6)) accepted.push((await factor.verifyChallenge(fixedUserId, code, AT + 1, createFakeFactorCaller())).ok);
    expect({ accepted, failedAttempts: held.rows[0]?.failedAttempts }).toEqual({ accepted: [true, true, true, true, true], failedAttempts: 0 });
  });

  it("clears the guesses a mistyped code spent once a live code is accepted", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 2 });
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 1, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 2, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 3, createFakeFactorCaller());
    expect((await factor.verifyChallenge(fixedUserId, codes[2] as string, AT + 4, createFakeFactorCaller())).ok).toBe(true);
  });

  it("refuses even a live code once the budget is spent, and leaves that code unconsumed", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 2 });
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 1, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 2, createFakeFactorCaller());
    expect({
      refused: await factor.verifyChallenge(fixedUserId, codes[7] as string, AT + 3, createFakeFactorCaller()),
      remaining: await factor.remaining(fixedUserId),
    }).toEqual({ refused: { ok: false, error: "too-many-attempts" }, remaining: { ok: true, data: AUTH_RECOVERY_CODE_COUNT } });
  });

  it("lets the lockout lapse after `lockoutMs`, so a live code is accepted again", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 1, lockoutMs: 60_000 });
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 1, createFakeFactorCaller());
    const outcomes = [
      await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 60_000, createFakeFactorCaller()),
      await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 60_002, createFakeFactorCaller()),
    ];
    expect(outcomes).toEqual([
      { ok: false, error: "too-many-attempts" },
      { ok: true, data: { kind: "recovery-code", userId: fixedUserId, verifiedAt: AT + 60_002 } },
    ]);
  });

  it("states its configured lockout as the attempt window, the span past the last counted guess that a spent budget refuses", async () => {
    const held = world();
    const codes = await confirmedCodes(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 1, lockoutMs: 90_000 });
    await factor.verifyChallenge(fixedUserId, "wrong", AT + 1, createFakeFactorCaller());
    const stated = factor.attemptWindowMs ?? 0;
    expect({
      stated,
      before: await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 1 + stated - 1, createFakeFactorCaller()),
      lapsed: await factor.verifyChallenge(fixedUserId, codes[1] as string, AT + 1 + stated, createFakeFactorCaller()),
    }).toEqual({
      stated: 90_000,
      before: { ok: false, error: "too-many-attempts" },
      lapsed: { ok: true, data: { kind: "recovery-code", userId: fixedUserId, verifiedAt: AT + 90_001 } },
    });
  });

  it("reports a store outage on the spend, the read after it or the consume as `unavailable`", async () => {
    const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "recoveryCodes")));
    const outcomes = [];
    for (const broken of ["countAttempt", "find", "consume"] as const) {
      const held = world();
      const codes = await confirmedCodes(held);
      if (broken === "consume") held.codes.consume = outage;
      else if (broken === "countAttempt") held.factors.countAttempt = outage;
      else {
        held.factors.countAttempt = () => Promise.resolve(ok({ factor: null, lockStarted: false }));
        held.factors.find = outage;
      }
      outcomes.push(
        `${broken}: ${JSON.stringify(await createRecoveryCodeFactor(held).verifyChallenge(fixedUserId, codes[1] as string, AT + 1, createFakeFactorCaller()))}`,
      );
    }
    const unavailable = JSON.stringify({ ok: false, error: "unavailable" });
    expect(outcomes).toEqual([`countAttempt: ${unavailable}`, `find: ${unavailable}`, `consume: ${unavailable}`]);
  });

  it("answers `not-enrolled` when the user holds no recovery-code row at all", async () => {
    expect(
      await createRecoveryCodeFactor(world()).verifyChallenge(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT, createFakeFactorCaller()),
    ).toEqual({ ok: false, error: "not-enrolled" });
  });
});

describe("createRecoveryCodeFactor — enrollment edges", () => {
  it("keeps one factor row across regenerations and never answers `already-enrolled` on a confirmed one", async () => {
    const held = world();
    await confirmedCodes(held);
    const regenerated = await createRecoveryCodeFactor(held).beginEnrollment(fixedUserId, AT + 1, createFakeFactorCaller());
    expect({ ok: regenerated.ok, rows: held.rows.length, confirmedAt: held.rows[0]?.confirmedAt }).toEqual({ ok: true, rows: 1, confirmedAt: AT });
  });

  it("treats a row a concurrent request enrolled first as present, and still stages a set", async () => {
    const held = world();
    held.factors.enroll = () => Promise.resolve(err(new AuthStoreError("conflict", "factors.enroll")));
    const begun = await createRecoveryCodeFactor(held).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect({ ok: begun.ok, staged: held.codeRows.filter((row) => row.staged).length }).toEqual({ ok: true, staged: AUTH_RECOVERY_CODE_COUNT });
  });

  it("reports a store outage on the read, the enroll or the stage as `unavailable`", async () => {
    const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "recoveryCodes")));
    const outcomes = [];
    for (const broken of ["find", "enroll", "stage"] as const) {
      const held = world();
      if (broken === "stage") held.codes.stage = outage;
      else held.factors[broken] = outage;
      outcomes.push(
        `${broken}: ${JSON.stringify(await createRecoveryCodeFactor(held).beginEnrollment(fixedUserId, AT, createFakeFactorCaller()))}`,
      );
    }
    const unavailable = JSON.stringify({ ok: false, error: "unavailable" });
    expect(outcomes).toEqual([`find: ${unavailable}`, `enroll: ${unavailable}`, `stage: ${unavailable}`]);
  });

  it("answers `not-enrolled` to a confirming code when nothing was ever issued", async () => {
    expect(await createRecoveryCodeFactor(world()).completeEnrollment(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT, signedIn)).toEqual({
      ok: false,
      error: "not-enrolled",
    });
  });

  it("spends a guess of the issued set's own on a malformed confirming code, leaving the live budget and the staged set as they were", async () => {
    const held = world();
    await issued(held);
    const outcome = await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, "not a code", AT, signedIn);
    expect({
      outcome,
      failedAttempts: held.rows[0]?.failedAttempts,
      confirmedAt: held.rows[0]?.confirmedAt,
      staged: held.codeRows.filter((row) => row.staged).length,
      spent: [...held.challenges.held.values()].map((record) => record.challenge.split(".")[1]),
    }).toEqual({
      outcome: { ok: false, error: "unrecognized" },
      failedAttempts: 0,
      confirmedAt: null,
      staged: AUTH_RECOVERY_CODE_COUNT,
      spent: ["1"],
    });
  });

  it("drops the issued set at its own limit, so even a code from it then finds nothing to confirm", async () => {
    const held = world();
    const codes = await issued(held);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 1 });
    expect({
      wrong: await factor.completeEnrollment(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT, signedIn),
      right: await factor.completeEnrollment(fixedUserId, codes[0] as string, AT + 1, signedIn),
      confirmedAt: held.rows[0]?.confirmedAt,
      staged: held.codeRows.filter((row) => row.staged).length,
    }).toEqual({ wrong: { ok: false, error: "too-many-attempts" }, right: { ok: false, error: "expired" }, confirmedAt: null, staged: 0 });
  });

  it("leaves the live codes usable after mistyped confirmations of a new set, however many, and drops the new set at its limit", async () => {
    const held = world();
    const live = await confirmedCodes(held);
    const fresh = await issued(held, AT + 1);
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 3 });
    const typos = [];
    for (let typo = 0; typo < 3; typo++) {
      typos.push((await factor.completeEnrollment(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT + 2 + typo, signedIn)).ok);
    }
    expect({
      typos,
      liveBudget: held.rows[0]?.failedAttempts,
      steppedUp: (await factor.verifyChallenge(fixedUserId, live[1] as string, AT + 10, createFakeFactorCaller())).ok,
      newSet: await factor.completeEnrollment(fixedUserId, fresh[0] as string, AT + 11, signedIn),
      staged: held.codeRows.filter((row) => row.staged).length,
    }).toEqual({ typos: [false, false, false], liveBudget: 0, steppedUp: true, newSet: { ok: false, error: "expired" }, staged: 0 });
  });

  it("answers `unavailable`, not `too-many-attempts`, when dropping the issued set at its limit fails", async () => {
    const held = world();
    await issued(held);
    held.codes.stage = () => Promise.resolve(err(new AuthStoreError("unavailable", "recoveryCodes.stage")));
    const factor = createRecoveryCodeFactor({ ...held, maxAttempts: 1 });
    expect(await factor.completeEnrollment(fixedUserId, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", AT, signedIn)).toEqual({
      ok: false,
      error: "unavailable",
    });
  });

  it("reports a store outage on the staged lookup or the commit as `unavailable`, and the same code confirms once the store is back", async () => {
    const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "recoveryCodes")));
    const outcomes = [];
    for (const broken of ["holdsStaged", "commit"] as const) {
      const held = world();
      const codes = await issued(held);
      const working = { ...held.codes };
      const confirm = () => createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, codes[0] as string, AT, signedIn);
      held.codes[broken] = outage;
      const budget = JSON.stringify([...held.challenges.held]);
      const during = await confirm();
      const confirmedAt = held.rows[0]?.confirmedAt;
      const spent = JSON.stringify([...held.challenges.held]) !== budget;
      Object.assign(held.codes, working);
      outcomes.push({ broken, during, confirmedAt, spent, after: (await confirm()).ok });
    }
    const during = { ok: false, error: "unavailable" };
    expect(outcomes).toEqual([
      { broken: "holdsStaged", during, confirmedAt: null, spent: false, after: true },
      { broken: "commit", during, confirmedAt: null, spent: false, after: true },
    ]);
  });
});

describe("createRecoveryCodeFactor — how long an issued set waits, and for whom", () => {
  const HOUR_MS = 3_600_000;
  const confirmAt = (held: World, code: string | undefined, at: number) =>
    createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, code as string, at, signedIn);

  it("confirms up to an hour after the set was shown and answers `expired` from then on, though the store still holds the record", async () => {
    const inside = world();
    const past = world();
    const [insideCode] = await issued(inside);
    const [pastCode] = await issued(past);
    expect({
      inside: (await confirmAt(inside, insideCode, AT + HOUR_MS - 1)).ok,
      past: await confirmAt(past, pastCode, AT + HOUR_MS),
      confirmedAt: past.rows[0]?.confirmedAt,
    }).toEqual({ inside: true, past: { ok: false, error: "expired" }, confirmedAt: null });
  });

  it("tells the challenge store the time that is left, never less than a second", async () => {
    const held = world();
    const ttls: number[] = [];
    const put = held.challenges.put;
    held.challenges.put = (key, record, ttlSeconds) => {
      ttls.push(ttlSeconds);
      return put(key, record, ttlSeconds);
    };
    await issued(held);
    for (const at of [AT + HOUR_MS - 1500, AT + HOUR_MS - 1]) await confirmAt(held, "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", at);
    expect(ttls).toEqual([3600, 2, 1]);
  });

  it.each<[string, (record: AuthChallenge) => Partial<AuthChallenge>]>([
    ["another user's", () => ({ userId: generateUuidv7() })],
    ["one with a third field", (record) => ({ challenge: `${record.challenge}.0` })],
    ["one with no attempts", (record) => ({ challenge: record.challenge.split(".")[0] as string })],
    ["one whose attempts are not a number", (record) => ({ challenge: `${record.challenge.split(".")[0]}.x` })],
    ["one that never expires", () => ({ challenge: "Infinity.0" })],
  ])("answers `expired`, confirming nothing, when the held record is %s", async (_name, change) => {
    const held = world();
    const [code] = await issued(held);
    for (const [key, record] of held.challenges.held) held.challenges.held.set(key, { ...record, ...change(record) });
    expect([await confirmAt(held, code, AT), held.rows[0]?.confirmedAt]).toEqual([{ ok: false, error: "expired" }, null]);
  });
});

describe("createRecoveryCodeFactor — the challenge and the enrollment list", () => {
  it("issues a challenge only on a confirmed row, lasting the lockout window", async () => {
    const absent = world();
    const unconfirmed = world();
    await issued(unconfirmed);
    const confirmed = world();
    await confirmedCodes(confirmed);
    const factor = (held: World) => createRecoveryCodeFactor({ ...held, lockoutMs: 120_000 });
    expect([
      await factor(absent).createChallenge(fixedUserId, AT, createFakeFactorCaller()),
      await factor(unconfirmed).createChallenge(fixedUserId, AT, createFakeFactorCaller()),
      await factor(confirmed).createChallenge(fixedUserId, AT, createFakeFactorCaller()),
    ]).toEqual([
      { ok: false, error: "not-enrolled" },
      { ok: false, error: "not-enrolled" },
      { ok: true, data: { kind: "recovery-code", expiresAt: AT + 120_000 } },
    ]);
  });

  it("reports a store outage on the challenge as `unavailable`", async () => {
    const held = world();
    held.factors.find = () => Promise.resolve(err(new AuthStoreError("unavailable", "factors.find")));
    expect(await createRecoveryCodeFactor(held).createChallenge(fixedUserId, AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unavailable",
    });
  });

  it("reports a challenge store that cannot hold or take the staged budget, and a factor store that cannot be read on a confirm, as `unavailable`", async () => {
    const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "store")));
    const unheld = world();
    unheld.challenges.put = outage;
    const outcomes: unknown[] = [await createRecoveryCodeFactor(unheld).beginEnrollment(fixedUserId, AT, createFakeFactorCaller())];
    for (const broken of ["find", "take", "put"] as const) {
      const held = world();
      const codes = await issued(held);
      if (broken === "find") held.factors.find = outage;
      else held.challenges[broken] = outage;
      const presented = broken === "put" ? "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA" : (codes[0] as string);
      outcomes.push(await createRecoveryCodeFactor(held).completeEnrollment(fixedUserId, presented, AT, signedIn));
    }
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ ok: false, error: "unavailable" })));
  });

  it("answers the store's error from listEnrollments, never an empty list", async () => {
    const held = world();
    held.factors.find = () => Promise.resolve(err(new AuthStoreError("unavailable", "factors.find")));
    expect(await createRecoveryCodeFactor(held).listEnrollments(fixedUserId)).toEqual({
      ok: false,
      error: new AuthStoreError("unavailable", "factors.find"),
    });
  });

  it("lists the one row this factor owns, and nothing when there is none", async () => {
    const held = world();
    const before = await createRecoveryCodeFactor(held).listEnrollments(fixedUserId);
    await issued(held);
    const after = await createRecoveryCodeFactor(held).listEnrollments(fixedUserId);
    expect({ before, after: after.ok && after.data.map((row) => row.kind) }).toEqual({ before: { ok: true, data: [] }, after: ["recovery-code"] });
  });
});

describe("createRecoveryCodeFactor — its contract and the ranges it holds", () => {
  const factory = (overrides: { maxAttempts?: number; lockoutMs?: number }) => () => createRecoveryCodeFactor({ ...world(), ...overrides });

  it("steps up only, answers no numeric code, and lasts TOTP's lockout window by default", () => {
    const { kind, enrollment, capabilities, codeDigits, codePeriodSeconds, reissueAfterMs, challengeTtlMs, attemptWindowMs } = factory({})();
    expect({ kind, enrollment, capabilities, codeDigits, codePeriodSeconds, reissueAfterMs, challengeTtlMs, attemptWindowMs }).toEqual({
      kind: "recovery-code",
      enrollment: "explicit",
      capabilities: { stepUp: true },
      codeDigits: null,
      codePeriodSeconds: null,
      reissueAfterMs: null,
      challengeTtlMs: AUTH_TOTP_LOCKOUT_MS,
      attemptWindowMs: AUTH_TOTP_LOCKOUT_MS,
    });
  });

  it("refuses an attempt ceiling below one or above twenty, and accepts both ends", () => {
    expect(factory({ maxAttempts: 0 })).toThrow(
      "createRecoveryCodeFactor: maxAttempts is 0, below the 1-attempt floor — a single mistyped character would otherwise lock the factor out.",
    );
    expect(factory({ maxAttempts: 21 })).toThrow(
      "createRecoveryCodeFactor: maxAttempts is 21, above the 20-attempt ceiling — beyond it a spent budget stops slowing anyone who is guessing.",
    );
    expect(factory({ maxAttempts: 1 })).not.toThrow();
    expect(factory({ maxAttempts: 20 })).not.toThrow();
  });

  it("refuses a lockout window shorter than a minute or past a day, and accepts both ends", () => {
    expect(factory({ lockoutMs: 59_999 })).toThrow(
      "createRecoveryCodeFactor: lockoutMs is 59999, below the 60000-millisecond floor — a shorter window hands the spent budget back before an attacker has to slow down.",
    );
    expect(factory({ lockoutMs: 86_400_001 })).toThrow(
      "createRecoveryCodeFactor: lockoutMs is 86400001, above the 86400000-millisecond ceiling — a window past a day is the permanent lock this exists to prevent.",
    );
    expect(factory({ lockoutMs: 60_000 })).not.toThrow();
    expect(factory({ lockoutMs: 86_400_000 })).not.toThrow();
  });
});

describe("normalizeRecoveryCode", () => {
  it("folds case, spaces and hyphens away", () => {
    expect(normalizeRecoveryCode(" abcd-efgh ijkl-mnop-qrst-uvwx ")).toBe("ABCDEFGHIJKLMNOPQRSTUVWX");
  });

  it("refuses a code of the wrong length or outside the base32 alphabet", () => {
    expect([normalizeRecoveryCode("ABCD"), normalizeRecoveryCode("ABCD-EFGH-IJKL-MNOP-QRST-UVW1")]).toEqual([null, null]);
  });

  it("holds the length at exactly 24 characters and the alphabet at RFC 4648 base32", () => {
    const cases: readonly { input: string; expected: string | null }[] = [
      { input: "", expected: null },
      { input: "-- --", expected: null },
      { input: "ABCDEFGHIJKLMNOPQRSTUVW", expected: null },
      { input: "ABCDEFGHIJKLMNOPQRSTUVWXY", expected: null },
      { input: "ABCDEFGHIJKLMNOPQRSTUVW0", expected: null },
      { input: "ABCDEFGHIJKLMNOPQRSTUVW8", expected: null },
      { input: "ABCD_EFGH_IJKL_MNOP_QRST_UVWX", expected: null },
      { input: "abcd\tefgh\nijkl-mnop qrst--uvwx", expected: "ABCDEFGHIJKLMNOPQRSTUVWX" },
      { input: "2345-6723-4567-ABCD-EFGH-IJKL", expected: "234567234567ABCDEFGHIJKL" },
    ];
    expect(cases.map(({ input }) => normalizeRecoveryCode(input))).toEqual(cases.map(({ expected }) => expected));
  });
});

describe("hashRecoveryCode", () => {
  it("hashes the code as issued and as a person types it to the same digest, SHA-256 of the folded code", async () => {
    const asIssued = "MZXX-EZ3F-EBZG-KY3P-OZSX-E6JB";
    const digests = await Promise.all([asIssued, "mzxx ez3f-ebzg ky3p ozsx e6jb", "MZXXEZ3FEBZGKY3POZSXE6JB"].map(hashRecoveryCode));
    const expected = bytesToHex(await sha256("MZXXEZ3FEBZGKY3POZSXE6JB"));
    expect(digests.map(bytesToHex)).toEqual([expected, expected, expected]);
  });
});
