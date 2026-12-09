import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Encode } from "../../crypto/primitives/bytes";
import { err, ok } from "../../result/result";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_OTP_GUESS_CEILING, AUTH_OTP_UNLOCK_TTL_MS } from "../config";
import { AuthStoreError } from "../errors";
import { encodeAuthOtpUnlockToken } from "../factors/email-otp-unlock";
import { importAuthKeyRing } from "../keys/ring";
import { encodeAuthToken } from "../keys/token";
import { createNonceStore } from "../stores/nonces";
import { createOtpStateStore } from "../stores/otp-state";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthSqlite } from "../stores/schema.fixture";
import { createOtpUnlockFlow } from "./otp-unlock";
import type { AuthOtpUnlockFlow } from "./types";

const fixedAda = generateUuidv7();
const fixedBob = generateUuidv7();
const LOCKED_AT = 1_760_000_000_000;
const AT = LOCKED_AT + 1_000;

let keys: KeyRing;
let sqlite: AuthSqlite;
let flow: AuthOtpUnlockFlow;

beforeAll(async () => {
  keys = await importAuthKeyRing(["17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162"]);
  sqlite = await openAuthSqlite();
  flow = createOtpUnlockFlow({ keys, state: createOtpStateStore(sqlite.client), nonces: createNonceStore(sqlite.client) });
});

beforeEach(async () => {
  await sqlite.d1.reset();
  for (const userId of [fixedAda, fixedBob]) {
    await sqlite.signUp(userId);
    await lockAt(userId, LOCKED_AT);
  }
});

afterAll(async () => {
  await sqlite.dispose();
});

async function lockAt(userId: string, lockedAt: number): Promise<void> {
  await sqlite.d1.binding
    .prepare(
      "INSERT INTO auth_otp_budget (user_id, last_issued_at, attempts, window_started_at, failed_total, locked_at) VALUES (?, 1, 3, 2, ?, ?) " +
        "ON CONFLICT (user_id) DO UPDATE SET failed_total = excluded.failed_total, locked_at = excluded.locked_at",
    )
    .bind(convertUuidToBytes(userId), AUTH_OTP_GUESS_CEILING, lockedAt)
    .run();
}

function lockOf(userId: string) {
  return sqlite.d1.binding
    .prepare("SELECT failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?")
    .bind(convertUuidToBytes(userId))
    .first<{ failed_total: number; locked_at: number | null }>();
}

async function clearedEvents(userId: string): Promise<number> {
  const found = await sqlite.d1.binding
    .prepare("SELECT COUNT(*) AS held FROM auth_security_events WHERE user_id = ? AND type = 'locks-cleared'")
    .bind(convertUuidToBytes(userId))
    .first<{ held: number }>();
  return found?.held ?? 0;
}

const LOCKED = { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: LOCKED_AT };
const CLEARED = { failed_total: 0, locked_at: null };

describe("createOtpUnlockFlow — confirm", () => {
  it("clears the lock the link was minted against, records it once and answers whose account it was", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    expect({ confirmed: await flow.confirm(token, AT), lock: await lockOf(fixedAda), events: await clearedEvents(fixedAda) }).toEqual({
      confirmed: { ok: true, data: { userId: fixedAda } },
      lock: CLEARED,
      events: 1,
    });
  });

  it("spends the link, so a second use answers consumed and records nothing more", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    await flow.confirm(token, AT);
    await lockAt(fixedAda, LOCKED_AT);
    expect({ again: await flow.confirm(token, AT + 1), lock: await lockOf(fixedAda), events: await clearedEvents(fixedAda) }).toEqual({
      again: { ok: false, error: "consumed" },
      lock: LOCKED,
      events: 1,
    });
  });

  it("holds the link until the last millisecond of its lifetime and refuses it from then on", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    const expired = await flow.confirm(token, LOCKED_AT + AUTH_OTP_UNLOCK_TTL_MS);
    const lastMoment = await flow.confirm(token, LOCKED_AT + AUTH_OTP_UNLOCK_TTL_MS - 1);
    expect({ expired, lastMoment }).toEqual({ expired: { ok: false, error: "expired" }, lastMoment: { ok: true, data: { userId: fixedAda } } });
  });

  it("refuses a link from an earlier lock as stale once the account was unlocked and locked again", async () => {
    const earlier = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    const current = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT + 500 }, LOCKED_AT + 500);
    await flow.confirm(await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT + 1), AT);
    await lockAt(fixedAda, LOCKED_AT + 500);
    expect({ earlier: await flow.confirm(earlier, AT), lock: await lockOf(fixedAda), current: await flow.confirm(current, AT) }).toEqual({
      earlier: { ok: false, error: "stale" },
      lock: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: LOCKED_AT + 500 },
      current: { ok: true, data: { userId: fixedAda } },
    });
  });

  it("refuses an email-change link, a code token and a tampered link as unrecognized, spending nothing", async () => {
    const changeLink = await encodeAuthToken(
      keys,
      "identity",
      ["approve", fixedAda, "ada@example.test", String(LOCKED_AT), "new@example.test"].map((field) => base64urlEncode(utf8Encode(field))).join("."),
      AUTH_OTP_UNLOCK_TTL_MS,
      { now: LOCKED_AT },
    );
    const codeToken = await encodeAuthToken(keys, "verify", `${fixedAda}\u0000123456`, AUTH_OTP_UNLOCK_TTL_MS, { now: LOCKED_AT });
    const real = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    const tampered = `${real.slice(0, 20)}${real[20] === "A" ? "B" : "A"}${real.slice(21)}`;
    const outcomes = [await flow.confirm(changeLink, AT), await flow.confirm(codeToken, AT), await flow.confirm(tampered, AT)];
    expect({ outcomes, lock: await lockOf(fixedAda), real: await flow.confirm(real, AT) }).toEqual({
      outcomes: outcomes.map(() => ({ ok: false, error: "unrecognized" })),
      lock: LOCKED,
      real: { ok: true, data: { userId: fixedAda } },
    });
  });

  it("unlocks only the account the link names, and refuses a link naming another account at this one's stamp as stale", async () => {
    await lockAt(fixedBob, LOCKED_AT + 7);
    const adas = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    const bobAtAdas = await encodeAuthOtpUnlockToken(keys, { userId: fixedBob, lockedAt: LOCKED_AT }, LOCKED_AT);
    expect({
      ada: await flow.confirm(adas, AT),
      bobAfterAda: await lockOf(fixedBob),
      crossed: await flow.confirm(bobAtAdas, AT),
      bob: await lockOf(fixedBob),
      bobEvents: await clearedEvents(fixedBob),
    }).toEqual({
      ada: { ok: true, data: { userId: fixedAda } },
      bobAfterAda: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: LOCKED_AT + 7 },
      crossed: { ok: false, error: "stale" },
      bob: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: LOCKED_AT + 7 },
      bobEvents: 0,
    });
  });

  it("answers unavailable where the nonce store or the state store fails, never success", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    const outage = new AuthStoreError("unavailable", "d1");
    const state = createOtpStateStore(sqlite.client);
    const nonceDown = createOtpUnlockFlow({ keys, state, nonces: { markConsumed: async () => err(outage) } });
    const stateDown = createOtpUnlockFlow({
      keys,
      state: { ...state, unlock: async () => err(outage) },
      nonces: { markConsumed: async () => ok(true) },
    });
    expect([await nonceDown.confirm(token, AT), await stateDown.confirm(token, AT), await lockOf(fixedAda)]).toEqual([
      { ok: false, error: "unavailable" },
      { ok: false, error: "unavailable" },
      LOCKED,
    ]);
  });
});

describe("createOtpUnlockFlow — inspect", () => {
  it("reads the link without spending it, so a prefetch leaves it usable", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    expect({
      first: await flow.inspect(token, AT),
      second: await flow.inspect(token, AT),
      lock: await lockOf(fixedAda),
      confirmed: await flow.confirm(token, AT),
    }).toEqual({
      first: { ok: true, data: undefined },
      second: { ok: true, data: undefined },
      lock: LOCKED,
      confirmed: { ok: true, data: { userId: fixedAda } },
    });
  });

  it("refuses a lapsed link and a foreign one as the confirm would", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: fixedAda, lockedAt: LOCKED_AT }, LOCKED_AT);
    expect([await flow.inspect(token, LOCKED_AT + AUTH_OTP_UNLOCK_TTL_MS), await flow.inspect("garbage", AT)]).toEqual([
      { ok: false, error: "expired" },
      { ok: false, error: "unrecognized" },
    ]);
  });
});
