import { beforeAll, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Encode } from "../../crypto/primitives/bytes";
import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { lateLandingLogger } from "../../testing/logs";
import { AUTH_EMAIL_CHANGE_COOLDOWN_MS } from "../config";
import { AuthStoreError } from "../errors";
import { importAuthKeyRing } from "../keys/ring";
import { encodeAuthToken } from "../keys/token";
import type { AuthMessage, AuthUser, NonceStore, UserStore } from "../types";
import { createEmailChangeFlow } from "./email-change";
import type { AuthEmailChangeOptions } from "./types";

const userId = generateUuidv7();
const otherId = generateUuidv7();
const AT = 1_700_000_000_000;
const TTL_MS = 3_600_000;

let ring: KeyRing;
let otherRing: KeyRing;

beforeAll(async () => {
  ring = await importAuthKeyRing(["0ebb4b947b8932ef8a3c1f23c024a2cdf4abcd964cc1d3d064e2c068e432f1cf"]);
  otherRing = await importAuthKeyRing(["101f3337ee51271b31e79987455885364eb5fe70e876ffaf48b6db5a18415800"]);
});

function userRow(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: userId,
    email: "person@example.com",
    emailKey: "person@example.com",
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

interface EmailWrite {
  id: string;
  email: string;
  emailKey: string;
}

function createFakeUsers(seed: readonly AuthUser[], options: { conflict?: boolean; unavailable?: boolean } = {}) {
  const rows = [...seed];
  const writes: EmailWrite[] = [];
  const verified: string[] = [];
  const store: UserStore = {
    findById: (id) => Promise.resolve(ok(rows.find((row) => row.id === id) ?? null)),
    findByEmailKey: (emailKey) => Promise.resolve(ok(rows.find((row) => row.emailKey === emailKey) ?? null)),
    findByWebAuthnId: () => Promise.resolve(ok(null)),
    create: () => Promise.reject(new Error("not used")),
    setWebAuthnIdIfAbsent: () => Promise.resolve(ok(null)),
    markEmailVerified: (id) => {
      verified.push(id);
      return Promise.resolve(ok(true));
    },
    changeEmail: (id, email, emailKey, at, held) => {
      if (options.conflict) {
        return Promise.resolve(err(new AuthStoreError("conflict", "users.changeEmail", { constraint: "auth_users.email_key" })));
      }
      if (options.unavailable) return Promise.resolve(err(new AuthStoreError("unavailable", "users.changeEmail")));
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row || row.emailKey !== held.emailKey || row.emailChangeRequestedAt !== held.requestedAt) return Promise.resolve(ok(false));
      writes.push({ id, email, emailKey });
      rows[index] = { ...row, email, emailKey, emailVerifiedAt: at, updatedAt: at };
      return Promise.resolve(ok(true));
    },
    claimEmailChange: (id, at, cooldownMs) => {
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (!row) return Promise.resolve(ok(false));
      if (row.emailChangeRequestedAt !== null && row.emailChangeRequestedAt > at - cooldownMs) return Promise.resolve(ok(false));
      rows[index] = { ...row, emailChangeRequestedAt: at };
      return Promise.resolve(ok(true));
    },
  };
  return { store, rows, writes, verified };
}

function createFakeNonces() {
  const seen = new Set<string>();
  const store: NonceStore = {
    markConsumed: (key) => {
      if (seen.has(key)) return Promise.resolve(ok(false));
      seen.add(key);
      return Promise.resolve(ok(true));
    },
  };
  return { store, seen };
}

function createFakeNotifier() {
  const sent: AuthMessage[] = [];
  const signals: AbortSignal[] = [];
  let release: () => void = () => {};
  const delivered = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    notifier: {
      send: async (message: AuthMessage, signal: AbortSignal) => {
        sent.push(message);
        signals.push(signal);
        await delivered;
        return ok();
      },
    },
    sent,
    signals,
    release,
  };
}

function scene(
  seed: readonly AuthUser[] = [userRow()],
  options: { conflict?: boolean; unavailable?: boolean } = {},
  overrides: Partial<AuthEmailChangeOptions> = {},
) {
  const users = createFakeUsers(seed, options);
  const nonces = createFakeNonces();
  const mail = createFakeNotifier();
  const scheduled: Promise<unknown>[] = [];
  const flow = createEmailChangeFlow({
    keys: ring,
    users: users.store,
    nonces: nonces.store,
    notifier: mail.notifier,
    defer: (work) => void scheduled.push(work),
    confirmUrl: (token) => `https://example.com/account/email/confirm?token=${token}`,
    ...overrides,
  });
  return { flow, users, nonces, mail, scheduled };
}

async function settle(built: ReturnType<typeof scene>): Promise<readonly unknown[]> {
  built.mail.release();
  return Promise.all(built.scheduled);
}

function capturingLogger() {
  const records: { level: string; message: string; data: Record<string, unknown> | undefined }[] = [];
  const logger = createLogger("auth/flows", {
    channels: [{ write: (record: LogRecord) => void records.push({ level: record.level, message: record.message, data: record.data }) }],
  });
  return { logger, records };
}

function payloadOf(...fields: readonly string[]): string {
  return fields.map((field) => base64urlEncode(utf8Encode(field))).join(".");
}

function tokenOf(sent: readonly AuthMessage[]): string {
  const first = sent[0];
  if (first?.kind !== "email-change") throw new Error("no confirmation mail was sent");
  return new URL(first.url).searchParams.get("token") ?? "";
}

const fixedStamp = String(AT);

const MALFORMED_PAYLOADS = [
  `move ${userId} new@example.com`,
  `approve ${userId} new@example.com`,
  payloadOf("move", userId, "person@example.com", fixedStamp),
  payloadOf("move", userId, "person@example.com", fixedStamp, "new@example.com", "extra"),
  payloadOf("move", userId, "person@example.com", fixedStamp, ""),
  payloadOf("verify", userId, "person@example.com", fixedStamp, "new@example.com"),
  payloadOf("move", userId, "person@example.com", `0${fixedStamp}`, "new@example.com"),
  payloadOf("move", userId, "person@example.com", "1.5", "new@example.com"),
  payloadOf("move", userId, "person@example.com", "", "new@example.com"),
  payloadOf("move", userId, "person@example.com", "17e11", "new@example.com"),
  payloadOf("move", userId, "person@example.com", ` ${fixedStamp}`, "new@example.com"),
  payloadOf("move", userId, "person@example.com", "Infinity", "new@example.com"),
  // "bW92ZR" decodes to "move" but sets bits the canonical "bW92ZQ" leaves clear.
  `bW92ZR.${payloadOf(userId, "person@example.com", fixedStamp, "new@example.com")}`,
  `${payloadOf("move", userId, "person@example.com", fixedStamp)}.${base64urlEncode(utf8Encode("new@example.com"))}=`,
  `${payloadOf("move", userId, "person@example.com", fixedStamp)}.new@example.com`,
];

describe("createEmailChangeFlow — requesting", () => {
  it("mails the confirmation link to the address the account already holds, off the caller's clock", async () => {
    const built = scene();
    const requested = await built.flow.request(userId, "  New@Example.com  ", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "person@example.com" } });
    expect(built.scheduled).toHaveLength(1);
    expect(await settle(built)).toEqual(["challenged"]);
    expect(built.mail.sent).toHaveLength(1);
    expect(built.mail.sent[0]?.to).toBe("person@example.com");
    expect(built.mail.sent[0]?.kind).toBe("email-change");
  });

  it("falls back to the new address when the account's own is unverified, and says so", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const requested = await built.flow.request(userId, "  New@Example.com  ", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "New@Example.com" } });
    await settle(built);
    expect(built.mail.sent[0]?.to).toBe("New@Example.com");
  });

  it("never looks the new address up, so it cannot report one as taken", async () => {
    const built = scene([userRow(), userRow({ id: otherId, email: "taken@example.com", emailKey: "taken@example.com" })]);
    const requested = await built.flow.request(userId, "taken@example.com", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "person@example.com" } });
  });

  it("refuses the address the account already holds, in any spelling", async () => {
    const built = scene();
    expect(await built.flow.request(userId, "PERSON@example.com", AT)).toEqual({ ok: false, error: "unchanged" });
    expect(built.scheduled).toHaveLength(0);
  });

  it("refuses a second request inside the cooldown and sends it no mail, then admits one the moment the cooldown lapses", async () => {
    const built = scene([userRow()], {}, { cooldownMs: AUTH_EMAIL_CHANGE_COOLDOWN_MS });
    expect((await built.flow.request(userId, "new@example.com", AT)).ok).toBe(true);
    const inside = await built.flow.request(userId, "other@example.com", AT + AUTH_EMAIL_CHANGE_COOLDOWN_MS - 1);
    expect({ inside, scheduled: built.scheduled.length }).toEqual({ inside: { ok: false, error: "too-soon" }, scheduled: 1 });
    expect((await built.flow.request(userId, "other@example.com", AT + AUTH_EMAIL_CHANGE_COOLDOWN_MS)).ok).toBe(true);
    await settle(built);
    expect(built.mail.sent).toHaveLength(2);
  });

  it("refuses an unknown account and a deactivated one", async () => {
    expect(await scene([]).flow.request(userId, "new@example.com", AT)).toEqual({ ok: false, error: "unrecognized" });
    expect(await scene([userRow({ deactivatedAt: 1_650_000_000_000 })]).flow.request(userId, "new@example.com", AT)).toEqual({
      ok: false,
      error: "deactivated",
    });
  });
});

describe("createEmailChangeFlow — confirming", () => {
  async function requested(built: ReturnType<typeof scene>, address = "new@example.com"): Promise<string> {
    await built.flow.request(userId, address, AT);
    await settle(built);
    return tokenOf(built.mail.sent);
  }

  async function approved(built: ReturnType<typeof scene>, address = "new@example.com"): Promise<string> {
    const approve = await requested(built, address);
    const forwarded = await built.flow.confirm(approve, AT + 500);
    if (!forwarded.ok || forwarded.data.status !== "forwarded") throw new Error("the approval was not forwarded");
    await Promise.all(built.scheduled);
    return tokenOf(built.mail.sent.slice(1));
  }

  it("forwards an approved change to the new address, and moves the row only when that address answers", async () => {
    const built = scene();
    const approve = await requested(built, "New@Example.com");
    expect(built.mail.sent.map((message) => message.to)).toEqual(["person@example.com"]);

    const forwarded = await built.flow.confirm(approve, AT + 500);
    expect(forwarded).toEqual({ ok: true, data: { status: "forwarded", sentTo: "New@Example.com", expiresAt: AT + 500 + TTL_MS } });
    expect(built.users.writes).toEqual([]);
    expect(await Promise.all(built.scheduled)).toEqual(["challenged", "challenged"]);
    expect(built.mail.sent.map((message) => message.to)).toEqual(["person@example.com", "New@Example.com"]);

    const move = tokenOf(built.mail.sent.slice(1));
    expect(move).not.toBe(approve);
    const moved = await built.flow.confirm(move, AT + 1_000);
    expect(moved.ok && moved.data.status).toBe("moved");
    expect(moved.ok && moved.data.status === "moved" && moved.data.user.emailVerifiedAt).toBe(AT + 1_000);
    expect(built.users.writes).toEqual([{ id: userId, email: "New@Example.com", emailKey: "new@example.com" }]);
    expect(built.users.verified).toEqual([]);
    expect(built.users.rows[0]?.emailVerifiedAt).toBe(AT + 1_000);
  });

  it("never moves the row on an approve token, whatever a caller does with it", async () => {
    const built = scene();
    const approve = await requested(built);
    await built.flow.confirm(approve, AT + 500);
    expect(await built.flow.confirm(approve, AT + 600)).toEqual({ ok: false, error: "consumed" });
    const forged = await encodeAuthToken(
      ring,
      "identity",
      payloadOf("approve", userId, "person@example.com", String(AT), "new@example.com"),
      TTL_MS,
      { now: AT },
    );
    const outcome = await built.flow.confirm(forged, AT + 700);
    expect(outcome.ok && outcome.data.status).toBe("forwarded");
    expect(built.users.writes).toEqual([]);
  });

  it("moves an unverified account in one step, from the link its new address received", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const move = await requested(built, "new@example.com");
    const moved = await built.flow.confirm(move, AT + 1_000);
    expect(moved.ok && moved.data.status).toBe("moved");
    await Promise.all(built.scheduled);
    expect(built.mail.sent.map((message) => [message.kind, message.to])).toEqual([
      ["email-change", "new@example.com"],
      ["security-event", "person@example.com"],
    ]);
    expect(built.users.writes).toEqual([{ id: userId, email: "new@example.com", emailKey: "new@example.com" }]);
  });

  it("refuses a padded spelling of a live token as unrecognized, never as consumed", async () => {
    const built = scene();
    const move = await approved(built);
    expect(await built.flow.confirm(`${move}=`, AT + 1_000)).toEqual({ ok: false, error: "unrecognized" });
    expect((await built.flow.confirm(move, AT + 1_000)).ok).toBe(true);
  });

  it("lands the token's own address, never another the caller might prefer", async () => {
    for (const address of ["one@example.com", "two@example.com"]) {
      const built = scene();
      const token = await approved(built, address);
      await built.flow.confirm(token, AT + 1_000);
      expect(`${address}: ${built.users.writes[0]?.email}`).toBe(`${address}: ${address}`);
    }
  });

  it("refuses a token whose payload was altered, and one sealed under another ring or purpose", async () => {
    const built = scene();
    const token = await requested(built);
    const flipped = `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "AB" : "AA"}`;
    expect(await built.flow.confirm(flipped, AT + 1_000)).toEqual({ ok: false, error: "unrecognized" });

    const foreign = await encodeAuthToken(
      otherRing,
      "identity",
      payloadOf("move", userId, "person@example.com", String(AT), "evil@example.com"),
      TTL_MS,
      { now: AT },
    );
    expect(await built.flow.confirm(foreign, AT + 1_000)).toEqual({ ok: false, error: "unrecognized" });

    const wrongPurpose = await encodeAuthToken(
      ring,
      "verify",
      payloadOf("move", userId, "person@example.com", String(AT), "evil@example.com"),
      TTL_MS,
      { now: AT },
    );
    expect(await built.flow.confirm(wrongPurpose, AT + 1_000)).toEqual({ ok: false, error: "unrecognized" });
    expect(built.users.writes).toEqual([]);
  });

  it("refuses the same move token a second time, so an intercepted link is spent once", async () => {
    const built = scene();
    const token = await approved(built);
    expect((await built.flow.confirm(token, AT + 1_000)).ok).toBe(true);
    expect(await built.flow.confirm(token, AT + 2_000)).toEqual({ ok: false, error: "consumed" });
    expect(built.users.writes).toHaveLength(1);
  });

  it("refuses a token past its window", async () => {
    const built = scene();
    const token = await requested(built);
    expect(await built.flow.confirm(token, AT + TTL_MS)).toEqual({ ok: false, error: "expired" });
  });

  it("moves the row only on the second link, once, answering the account exactly as the move left it", async () => {
    const built = scene();
    const approve = await requested(built);
    const forwarded = await built.flow.confirm(approve, AT + 500);
    const writesAfterApproval = [...built.users.writes];
    await Promise.all(built.scheduled);

    const moved = await built.flow.confirm(tokenOf(built.mail.sent.slice(1)), AT + 1_000);
    expect({ forwarded: forwarded.ok && forwarded.data.status, writesAfterApproval, writes: built.users.writes, moved }).toEqual({
      forwarded: "forwarded",
      writesAfterApproval: [],
      writes: [{ id: userId, email: "new@example.com", emailKey: "new@example.com" }],
      moved: {
        ok: true,
        data: {
          status: "moved",
          user: {
            ...userRow(),
            email: "new@example.com",
            emailKey: "new@example.com",
            emailVerifiedAt: AT + 1_000,
            updatedAt: AT + 1_000,
            emailChangeRequestedAt: AT,
          },
        },
      },
    });
  });

  it("names the user out of the token, so a link only ever moves the account it was issued for", async () => {
    const built = scene([userRow({ id: otherId, email: "other@example.com", emailKey: "other@example.com", emailChangeRequestedAt: AT })]);
    const token = await encodeAuthToken(
      ring,
      "identity",
      payloadOf("move", otherId, "other@example.com", String(AT), "moved@example.com"),
      TTL_MS,
      { now: AT },
    );
    const confirmed = await built.flow.confirm(token, AT + 1_000);
    expect(confirmed.ok && confirmed.data.status === "moved" && confirmed.data.user.id).toBe(otherId);
    expect(built.users.writes).toEqual([{ id: otherId, email: "moved@example.com", emailKey: "moved@example.com" }]);
  });

  it("reports a collision with a registered address as the same refusal an unknown account gets", async () => {
    const built = scene([userRow()], { conflict: true });
    const token = await approved(built, "taken@example.com");
    expect(await built.flow.confirm(token, AT + 1_000)).toEqual({ ok: false, error: "unrecognized" });
  });

  it("reports a store outage on the move as `unavailable`, so a transient failure is not a refusal", async () => {
    const built = scene([userRow()], { unavailable: true });
    const token = await approved(built, "new@example.com");
    expect(await built.flow.confirm(token, AT + 1_000)).toEqual(err("unavailable"));
  });

  it("refuses an account deleted since at either stage as `unrecognized`, writing nothing", async () => {
    for (const stage of ["approve", "move"] as const) {
      const built = scene();
      const token = stage === "approve" ? await requested(built) : await approved(built);
      built.users.rows.length = 0;
      expect([stage, await built.flow.confirm(token, AT + 1_000), built.users.writes]).toEqual([stage, err("unrecognized"), []]);
    }
  });

  it("answers `unavailable` to a request whose account, or a confirm whose spent-link record, cannot be reached, mailing nothing", async () => {
    const outage = () => Promise.resolve(err(new AuthStoreError("unavailable", "store")));
    const unread = scene();
    unread.users.store.findById = outage;
    const unspent = scene();
    const token = await requested(unspent);
    unspent.nonces.store.markConsumed = outage;
    expect([
      await unread.flow.request(userId, "new@example.com", AT),
      unread.mail.sent.length,
      await unspent.flow.confirm(token, AT + 1_000),
      unspent.mail.sent.length,
    ]).toEqual([err("unavailable"), 0, err("unavailable"), 1]);
  });

  it("reports an account lookup outage as `unavailable` at either stage, writing nothing", async () => {
    for (const stage of ["approve", "move"] as const) {
      const built = scene();
      const token = stage === "approve" ? await requested(built) : await approved(built);
      built.users.store.findById = () => Promise.resolve(err(new AuthStoreError("unavailable", "users.findById")));
      expect(`${stage}: ${JSON.stringify(await built.flow.confirm(token, AT + 1_000))}`).toBe(`${stage}: {"ok":false,"error":"unavailable"}`);
      expect(built.users.writes).toEqual([]);
    }
  });

  it("refuses a deactivated account at either stage, after spending the token rather than leaving it live", async () => {
    for (const stage of ["approve", "move"] as const) {
      const built = scene([userRow({ deactivatedAt: null })]);
      const token = stage === "approve" ? await requested(built) : await approved(built);
      built.users.rows[0] = userRow({ deactivatedAt: 1_650_000_000_000 });
      expect(await built.flow.confirm(token, AT + 1_000)).toEqual({ ok: false, error: "deactivated" });
      expect(built.nonces.seen.size).toBe(stage === "approve" ? 1 : 2);
      expect(built.users.writes).toEqual([]);
    }
  });

  it("refuses a payload with a field missing or extra, a field not in canonical base64url, a stage it did not write, a stamp that is not a whole number, or the space-separated format links carried before", async () => {
    const built = scene();
    for (const payload of MALFORMED_PAYLOADS) {
      const malformed = await encodeAuthToken(ring, "identity", payload, TTL_MS, { now: AT });
      expect(`${payload}: ${JSON.stringify(await built.flow.confirm(malformed, AT + 1_000))}`).toBe(
        `${payload}: {"ok":false,"error":"unrecognized"}`,
      );
    }
  });
});

describe("createEmailChangeFlow — links a newer request or a completed change replaced", () => {
  const LATER = AT + AUTH_EMAIL_CHANGE_COOLDOWN_MS;

  function linkAt(built: ReturnType<typeof scene>, index: number): string {
    return tokenOf(built.mail.sent.slice(index));
  }

  async function requestAt(built: ReturnType<typeof scene>, address: string, at: number): Promise<string> {
    const sent = built.mail.sent.length;
    expect((await built.flow.request(userId, address, at)).ok).toBe(true);
    await settle(built);
    return linkAt(built, sent);
  }

  async function forwardedFrom(built: ReturnType<typeof scene>, approve: string, at: number): Promise<string> {
    const sent = built.mail.sent.length;
    const forwarded = await built.flow.confirm(approve, at);
    if (!forwarded.ok || forwarded.data.status !== "forwarded") throw new Error(`the approval was not forwarded: ${JSON.stringify(forwarded)}`);
    await Promise.all(built.scheduled);
    return linkAt(built, sent);
  }

  it("refuses an approve link from an earlier request as stale once a newer one is made, and completes the newer one", async () => {
    const built = scene();
    const earlier = await requestAt(built, "first@example.com", AT);
    const newer = await requestAt(built, "second@example.com", LATER);
    const mailed = built.mail.sent.length;

    expect(await built.flow.confirm(earlier, LATER + 1)).toEqual({ ok: false, error: "stale" });
    expect(built.mail.sent).toHaveLength(mailed);

    const move = await forwardedFrom(built, newer, LATER + 2);
    const moved = await built.flow.confirm(move, LATER + 3);
    expect(moved.ok && moved.data.status === "moved" && moved.data.user.email).toBe("second@example.com");
    expect(built.users.writes).toEqual([{ id: userId, email: "second@example.com", emailKey: "second@example.com" }]);
  });

  it("refuses a move link from an earlier request as stale once a newer one is made, leaving the row and sending no notice", async () => {
    const built = scene();
    const earlierMove = await forwardedFrom(built, await requestAt(built, "first@example.com", AT), AT + 1);
    const newer = await requestAt(built, "second@example.com", LATER);
    const mailed = built.mail.sent.length;

    expect(await built.flow.confirm(earlierMove, LATER + 1)).toEqual({ ok: false, error: "stale" });
    expect({ writes: built.users.writes, email: built.users.rows[0]?.email, mailed: built.mail.sent.length }).toEqual({
      writes: [],
      email: "person@example.com",
      mailed,
    });

    const moved = await built.flow.confirm(await forwardedFrom(built, newer, LATER + 2), LATER + 3);
    expect(moved.ok && moved.data.status === "moved" && moved.data.user.email).toBe("second@example.com");
  });

  it("refuses a move link from an earlier request as stale for an unverified account too, whose one link goes to the new address", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const earlier = await requestAt(built, "first@example.com", AT);
    const newer = await requestAt(built, "second@example.com", LATER);
    expect(await built.flow.confirm(earlier, LATER + 1)).toEqual({ ok: false, error: "stale" });
    expect((await built.flow.confirm(newer, LATER + 2)).ok).toBe(true);
    expect(built.users.rows[0]?.email).toBe("second@example.com");
  });

  it("refuses every link still outstanding as stale once a change completes, at either stage", async () => {
    const built = scene();
    const earlierApprove = await requestAt(built, "first@example.com", AT);
    const earlierMove = await forwardedFrom(built, await requestAt(built, "second@example.com", LATER), LATER + 1);
    const newer = await requestAt(built, "third@example.com", LATER + AUTH_EMAIL_CHANGE_COOLDOWN_MS);
    const newerMove = await forwardedFrom(built, newer, LATER + AUTH_EMAIL_CHANGE_COOLDOWN_MS + 1);
    expect((await built.flow.confirm(newerMove, LATER + AUTH_EMAIL_CHANGE_COOLDOWN_MS + 2)).ok).toBe(true);

    const after = LATER + AUTH_EMAIL_CHANGE_COOLDOWN_MS + 3;
    expect({
      approve: await built.flow.confirm(earlierApprove, after),
      move: await built.flow.confirm(earlierMove, after),
      writes: built.users.writes.map((write) => write.email),
    }).toEqual({ approve: { ok: false, error: "stale" }, move: { ok: false, error: "stale" }, writes: ["third@example.com"] });
  });

  it("refuses a link naming the request the row still holds, once the address it was minted against has moved", async () => {
    const built = scene();
    const move = await forwardedFrom(built, await requestAt(built, "new@example.com", AT), AT + 1);
    expect((await built.flow.confirm(move, AT + 2)).ok).toBe(true);
    expect(built.users.rows[0]?.emailChangeRequestedAt).toBe(AT);

    const sealed = (stage: string) =>
      encodeAuthToken(ring, "identity", payloadOf(stage, userId, "person@example.com", fixedStamp, "other@example.com"), TTL_MS, { now: AT });
    expect(await built.flow.confirm(await sealed("approve"), AT + 3)).toEqual({ ok: false, error: "stale" });
    expect(await built.flow.confirm(await sealed("move"), AT + 4)).toEqual({ ok: false, error: "stale" });
    expect(built.users.writes.map((write) => write.email)).toEqual(["new@example.com"]);
  });

  it("refuses an approve or a move link as stale when the account has no change request outstanding, writing and mailing nothing", async () => {
    const built = scene();
    expect(built.users.rows[0]?.emailChangeRequestedAt).toBeNull();
    const sealed = (stage: string) =>
      encodeAuthToken(ring, "identity", payloadOf(stage, userId, "person@example.com", fixedStamp, "new@example.com"), TTL_MS, { now: AT });
    expect({
      approve: await built.flow.confirm(await sealed("approve"), AT + 1),
      move: await built.flow.confirm(await sealed("move"), AT + 2),
      writes: built.users.writes,
      mailed: built.mail.sent.length + built.scheduled.length,
    }).toEqual({ approve: { ok: false, error: "stale" }, move: { ok: false, error: "stale" }, writes: [], mailed: 0 });
  });

  it("carries an address holding the separator, spaces and another field's encoding as one field, landing exactly that address", async () => {
    const address = `x ${payloadOf("move", otherId)} .y@example.com`;
    const built = scene([userRow(), userRow({ id: otherId, email: "other@example.com", emailKey: "other@example.com" })]);
    const approve = await requestAt(built, address, AT);
    expect(await built.flow.inspect(approve, AT + 1)).toEqual({ ok: true, data: { stage: "approve", address } });

    const move = await forwardedFrom(built, approve, AT + 2);
    expect(await built.flow.inspect(move, AT + 3)).toEqual({ ok: true, data: { stage: "move", address } });
    expect((await built.flow.confirm(move, AT + 4)).ok).toBe(true);
    expect(built.users.writes).toEqual([{ id: userId, email: address, emailKey: address.toLowerCase() }]);
  });

  it("sends the same mails as before: the approve link to the held address, the move link to the new one, the notice to the old", async () => {
    const built = scene();
    const move = await forwardedFrom(built, await requestAt(built, "new@example.com", AT), AT + 500);
    await built.flow.confirm(move, AT + 1_000);
    await Promise.all(built.scheduled);
    const confirmUrl = "https://example.com/account/email/confirm?token=";
    expect(
      built.mail.sent.map((message) =>
        message.kind === "email-change"
          ? { to: message.to, kind: message.kind, link: message.url.startsWith(confirmUrl), expiresAt: message.expiresAt }
          : message,
      ),
    ).toEqual([
      { to: "person@example.com", kind: "email-change", link: true, expiresAt: AT + TTL_MS },
      { to: "new@example.com", kind: "email-change", link: true, expiresAt: AT + 500 + TTL_MS },
      { to: "person@example.com", kind: "security-event", notice: { type: "email-changed", factorKind: null, at: AT + 1_000 } },
    ]);
  });
});

describe("createEmailChangeFlow — delivery", () => {
  it("hands the notifier a live abort signal at both the approve and the forward send", async () => {
    const built = scene();
    await built.flow.request(userId, "new@example.com", AT);
    await settle(built);
    await built.flow.confirm(tokenOf(built.mail.sent), AT + 500);
    await Promise.all(built.scheduled);
    expect(built.mail.signals.map((signal) => [signal instanceof AbortSignal, signal.aborted])).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  const outage = new Error("SMTP relay refused the connection");
  const expectedRecord = { level: "error", message: "auth.email-change.deliver.failed", data: { thrown: { type: "Error" } } };

  for (const { name, seed } of [
    { name: "the approve link to a verified account's own address", seed: userRow() },
    { name: "the move link to an unverified account's new address", seed: userRow({ emailVerifiedAt: null }) },
  ]) {
    it(`settles to unavailable and logs the error when the notifier rejects ${name}`, async () => {
      const captured = capturingLogger();
      const built = scene([seed], {}, { notifier: { send: () => Promise.reject(outage) }, logger: captured.logger });
      expect((await built.flow.request(userId, "new@example.com", AT)).ok).toBe(true);
      expect(await Promise.all(built.scheduled)).toEqual(["unavailable"]);
      expect(captured.records).toEqual([expectedRecord]);
    });
  }

  it("settles the deferred delivery only once its failure's log write has landed on an asynchronous channel", async () => {
    const late = lateLandingLogger();
    const built = scene([userRow()], {}, { notifier: { send: () => Promise.reject(outage) }, logger: late.logger });
    await built.flow.request(userId, "new@example.com", AT);
    await Promise.all(built.scheduled);
    expect(late.landed).toEqual(["auth.email-change.deliver.failed"]);
  });

  it("settles to unavailable and logs the error when the notifier answers an error rather than throwing", async () => {
    const captured = capturingLogger();
    const refusal = err(new AuthStoreError("unavailable", "notifier.send"));
    const built = scene([userRow()], {}, { notifier: { send: () => Promise.resolve(refusal) }, logger: captured.logger });
    expect((await built.flow.request(userId, "new@example.com", AT)).ok).toBe(true);
    expect(await Promise.all(built.scheduled)).toEqual(["unavailable"]);
    expect(captured.records).toEqual([
      { level: "error", message: "auth.email-change.deliver.failed", data: { thrown: { type: "AuthStoreError" } } },
    ]);
  });

  it("logs a notifier error naming the recipient by event and type alone, the address nowhere in the record", async () => {
    class ProviderError extends Error {}
    const captured = capturingLogger();
    const echoing = new ProviderError("550 5.1.1 <person@example.com>: recipient mailbox unavailable; new address new@example.com");
    const built = scene([userRow()], {}, { notifier: { send: () => Promise.reject(echoing) }, logger: captured.logger });
    await built.flow.request(userId, "new@example.com", AT);
    expect(await Promise.all(built.scheduled)).toEqual(["unavailable"]);
    const serialized = JSON.stringify(captured.records);
    expect({
      records: captured.records,
      addressed: ["person@example.com", "new@example.com"].filter((address) => serialized.includes(address)),
    }).toEqual({
      records: [{ level: "error", message: "auth.email-change.deliver.failed", data: { thrown: { type: "ProviderError" } } }],
      addressed: [],
    });
  });

  it("settles to unavailable and logs the error when the notifier rejects the link a confirmed approval forwards", async () => {
    const captured = capturingLogger();
    let sends = 0;
    const approvals: AuthMessage[] = [];
    const built = scene(
      [userRow()],
      {},
      {
        notifier: {
          send: (message) => {
            sends += 1;
            if (sends > 1) return Promise.reject(outage);
            approvals.push(message);
            return Promise.resolve(ok());
          },
        },
        logger: captured.logger,
      },
    );
    await built.flow.request(userId, "new@example.com", AT);
    expect(await Promise.all(built.scheduled)).toEqual(["challenged"]);
    expect(captured.records).toEqual([]);

    const forwarded = await built.flow.confirm(tokenOf(approvals), AT + 500);
    expect(forwarded).toEqual({ ok: true, data: { status: "forwarded", sentTo: "new@example.com", expiresAt: AT + 500 + TTL_MS } });
    expect(await Promise.all(built.scheduled)).toEqual(["challenged", "unavailable"]);
    expect(captured.records).toEqual([expectedRecord]);
  });
});

describe("createEmailChangeFlow — the notice a completed move sends", () => {
  async function moveLink(built: ReturnType<typeof scene>): Promise<string> {
    await built.flow.request(userId, "new@example.com", AT);
    await settle(built);
    await built.flow.confirm(tokenOf(built.mail.sent), AT + 500);
    await Promise.all(built.scheduled);
    return tokenOf(built.mail.sent.slice(1));
  }

  it("tells the old address the account moved, once the row has moved, naming neither address in the notice", async () => {
    const built = scene();
    const moved = await built.flow.confirm(await moveLink(built), AT + 1_000);
    await Promise.all(built.scheduled);
    expect({ moved: moved.ok && moved.data.status, notices: built.mail.sent.filter((message) => message.kind === "security-event") }).toEqual({
      moved: "moved",
      notices: [{ to: "person@example.com", kind: "security-event", notice: { type: "email-changed", factorKind: null, at: AT + 1_000 } }],
    });
  });

  it("sends no notice when the move is refused", async () => {
    const built = scene([userRow()], { conflict: true });
    const moved = await built.flow.confirm(await moveLink(built), AT + 1_000);
    await Promise.all(built.scheduled);
    expect({ moved, notices: built.mail.sent.filter((message) => message.kind === "security-event") }).toEqual({
      moved: { ok: false, error: "unrecognized" },
      notices: [],
    });
  });

  it("still answers the move when the notice cannot be delivered, logging the failure without the address", async () => {
    const captured = capturingLogger();
    const sent: AuthMessage[] = [];
    const outage = new Error("SMTP relay refused the connection");
    const notifier = {
      send: (message: AuthMessage) => (message.kind === "security-event" ? Promise.reject(outage) : (sent.push(message), Promise.resolve(ok()))),
    };
    const built = scene([userRow()], {}, { notifier, logger: captured.logger });
    await built.flow.request(userId, "new@example.com", AT);
    await Promise.all(built.scheduled);
    await built.flow.confirm(tokenOf(sent), AT + 500);
    await Promise.all(built.scheduled);
    const moved = await built.flow.confirm(tokenOf(sent.slice(1)), AT + 1_000);
    await Promise.all(built.scheduled);
    expect({ moved: moved.ok && moved.data.status, records: captured.records }).toEqual({
      moved: "moved",
      records: [{ level: "error", message: "auth.security-notice.failed", data: { type: "email-changed", thrown: { type: "Error" } } }],
    });
  });
});

describe("createEmailChangeFlow — the link lifetime it holds at construction", () => {
  const FLOOR =
    "createEmailChangeFlow: ttlMs is 1000, below the 60000-millisecond floor — below a minute a mailed link can lapse before it arrives and is opened.";
  const CEILING =
    "createEmailChangeFlow: ttlMs is 172800000, above the 86400000-millisecond ceiling — a change-of-address link that outlives a day is a standing takeover primitive.";

  it("refuses a lifetime below the nonce store's own floor", () => {
    expect(() => scene([userRow()], {}, { ttlMs: 1_000 })).toThrow(FLOOR);
  });

  it("refuses a link that would stay live for longer than a day", () => {
    expect(() => scene([userRow()], {}, { ttlMs: 172_800_000 })).toThrow(CEILING);
  });

  it("refuses a fraction", () => {
    expect(() => scene([userRow()], {}, { ttlMs: 60_000.5 })).toThrow("createEmailChangeFlow: ttlMs is 60000.5, which is not a whole number.");
  });

  it("accepts both bounds themselves, and the knob omitted", () => {
    expect(() => scene([userRow()], {}, { ttlMs: 60_000 })).not.toThrow();
    expect(() => scene([userRow()], {}, { ttlMs: 86_400_000 })).not.toThrow();
    expect(() => scene()).not.toThrow();
  });
});

describe("createEmailChangeFlow — the request cooldown it holds at construction", () => {
  it("refuses a cooldown a millisecond under a minute, which leaves the mail one account can send unbounded", () => {
    expect(() => scene([userRow()], {}, { cooldownMs: 59_999 })).toThrow(
      "createEmailChangeFlow: cooldownMs is 59999, below the 60000-millisecond floor — the cooldown is the only bound on how much mail one account can send to an address it names.",
    );
  });

  it("refuses a cooldown a millisecond over a day, which keeps a user from correcting a mistyped address", () => {
    expect(() => scene([userRow()], {}, { cooldownMs: 86_400_001 })).toThrow(
      "createEmailChangeFlow: cooldownMs is 86400001, above the 86400000-millisecond ceiling — a wait longer than a day keeps a user from correcting a mistyped address.",
    );
  });

  it("accepts both cooldown bounds themselves", () => {
    expect(() => scene([userRow()], {}, { cooldownMs: 60_000 })).not.toThrow();
    expect(() => scene([userRow()], {}, { cooldownMs: 86_400_000 })).not.toThrow();
  });
});

describe("createEmailChangeFlow — the request cooldown", () => {
  it("spaces requests five minutes apart when no cooldown is configured", async () => {
    const built = scene();
    await built.flow.request(userId, "new@example.com", AT);
    expect({
      inside: await built.flow.request(userId, "new@example.com", AT + 300_000 - 1),
      lapsed: (await built.flow.request(userId, "new@example.com", AT + 300_000)).ok,
      scheduled: built.scheduled.length,
    }).toEqual({ inside: { ok: false, error: "too-soon" }, lapsed: true, scheduled: 2 });
  });

  it("holds an account with an unverified address to the cooldown too, mailing the new address once", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    await built.flow.request(userId, "new@example.com", AT);
    const second = await built.flow.request(userId, "new@example.com", AT + 1);
    await settle(built);
    expect({ second, to: built.mail.sent.map((message) => message.to) }).toEqual({
      second: { ok: false, error: "too-soon" },
      to: ["new@example.com"],
    });
  });

  it("spends no cooldown on a request for the address the account already holds", async () => {
    const built = scene();
    expect(await built.flow.request(userId, "person@example.com", AT)).toEqual({ ok: false, error: "unchanged" });
    expect((await built.flow.request(userId, "new@example.com", AT)).ok).toBe(true);
  });

  it("spends no cooldown on an account it does not hold or one that is deactivated", async () => {
    const claimed: string[] = [];
    const users = createFakeUsers([userRow({ deactivatedAt: 1_650_000_000_000 })]).store;
    const recording: UserStore = {
      ...users,
      claimEmailChange: (id, at, cooldownMs) => (claimed.push(id), users.claimEmailChange(id, at, cooldownMs)),
    };
    const built = scene([], {}, { users: recording });
    await built.flow.request(userId, "new@example.com", AT);
    await built.flow.request(otherId, "new@example.com", AT);
    expect(claimed).toEqual([]);
  });

  it("answers unavailable and mails nothing when the cooldown cannot be claimed", async () => {
    const users = createFakeUsers([userRow()]).store;
    const down: UserStore = { ...users, claimEmailChange: () => Promise.resolve(err(new AuthStoreError("unavailable", "users.claimEmailChange"))) };
    const built = scene([], {}, { users: down });
    expect({ requested: await built.flow.request(userId, "new@example.com", AT), scheduled: built.scheduled.length }).toEqual({
      requested: { ok: false, error: "unavailable" },
      scheduled: 0,
    });
  });
});

describe("createEmailChangeFlow — inspecting a link", () => {
  async function linkFor(built: ReturnType<typeof scene>): Promise<string> {
    await built.flow.request(userId, "new@example.com", AT);
    await settle(built);
    return tokenOf(built.mail.sent);
  }

  it("reads an approve link without forwarding it, spending it or touching the account, and a later confirm still answers it once", async () => {
    const built = scene();
    const approve = await linkFor(built);

    expect(await built.flow.inspect(approve, AT + 500)).toEqual({ ok: true, data: { stage: "approve", address: "new@example.com" } });
    expect(built.nonces.seen.size).toBe(0);
    expect(built.users.writes).toEqual([]);
    expect(built.scheduled).toHaveLength(1);
    expect(built.mail.sent.map((message) => message.to)).toEqual(["person@example.com"]);

    expect(await built.flow.confirm(approve, AT + 600)).toEqual({
      ok: true,
      data: { status: "forwarded", sentTo: "new@example.com", expiresAt: AT + 600 + TTL_MS },
    });
    expect(built.nonces.seen.size).toBe(1);
    expect(await built.flow.confirm(approve, AT + 700)).toEqual({ ok: false, error: "consumed" });
  });

  it("reads a move link without moving the address or signing anyone out, and a later confirm moves it once", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const move = await linkFor(built);

    expect(await built.flow.inspect(move, AT + 500)).toEqual({ ok: true, data: { stage: "move", address: "new@example.com" } });
    expect(built.users.rows[0]?.email).toBe("person@example.com");
    expect(built.users.writes).toEqual([]);
    expect(built.nonces.seen.size).toBe(0);
    expect(built.scheduled).toHaveLength(1);

    const moved = await built.flow.confirm(move, AT + 1_000);
    expect(moved.ok && moved.data.status).toBe("moved");
    expect(built.users.rows[0]?.email).toBe("new@example.com");
    expect(built.nonces.seen.size).toBe(1);
    expect(await built.flow.confirm(move, AT + 2_000)).toEqual({ ok: false, error: "consumed" });
  });

  it("leaves a link live however many times a scanner, a prefetcher and the owner open it", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const move = await linkFor(built);
    for (const at of [AT + 100, AT + 200, AT + 300]) {
      expect(await built.flow.inspect(move, at)).toEqual({ ok: true, data: { stage: "move", address: "new@example.com" } });
    }
    expect((await built.flow.confirm(move, AT + 400)).ok).toBe(true);
    expect(built.users.writes).toHaveLength(1);
  });

  it("answers a valid link while every store, the notifier and the deferral refuse to be reached", async () => {
    const unreachable = () => Promise.reject(new Error("inspect reached a store"));
    const built = scene(
      [],
      {},
      {
        users: {
          findById: unreachable,
          findByEmailKey: unreachable,
          findByWebAuthnId: unreachable,
          create: unreachable,
          setWebAuthnIdIfAbsent: unreachable,
          markEmailVerified: unreachable,
          claimEmailChange: unreachable,
          changeEmail: unreachable,
        },
        nonces: { markConsumed: unreachable },
        notifier: { send: unreachable },
        defer: () => {
          throw new Error("inspect deferred work");
        },
      },
    );
    const token = await encodeAuthToken(
      ring,
      "identity",
      payloadOf("approve", userId, "person@example.com", String(AT), "new@example.com"),
      TTL_MS,
      { now: AT },
    );
    expect(await built.flow.inspect(token, AT + 500)).toEqual({ ok: true, data: { stage: "approve", address: "new@example.com" } });
  });

  it("refuses a link at the end of its window as expired", async () => {
    const built = scene();
    const approve = await linkFor(built);
    expect(await built.flow.inspect(approve, AT + TTL_MS)).toEqual({ ok: false, error: "expired" });
    expect(await built.flow.inspect(approve, AT + TTL_MS - 1)).toEqual({ ok: true, data: { stage: "approve", address: "new@example.com" } });
  });

  it("refuses an altered token, a padded spelling, and one sealed under another ring or purpose", async () => {
    const built = scene();
    const token = await linkFor(built);
    const cases = [
      { name: "altered", token: `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "AB" : "AA"}` },
      { name: "padded", token: `${token}=` },
      {
        name: "foreign ring",
        token: await encodeAuthToken(
          otherRing,
          "identity",
          payloadOf("move", userId, "person@example.com", String(AT), "evil@example.com"),
          TTL_MS,
          { now: AT },
        ),
      },
      {
        name: "wrong purpose",
        token: await encodeAuthToken(ring, "verify", payloadOf("move", userId, "person@example.com", String(AT), "evil@example.com"), TTL_MS, {
          now: AT,
        }),
      },
      { name: "empty", token: "" },
    ];
    for (const { name, token: candidate } of cases) {
      expect(`${name}: ${JSON.stringify(await built.flow.inspect(candidate, AT + 1_000))}`).toBe(`${name}: {"ok":false,"error":"unrecognized"}`);
    }
  });

  it("refuses a payload with a field missing or extra, a field not in canonical base64url, a stage it did not write, a stamp that is not a whole number, or the space-separated format links carried before", async () => {
    const built = scene();
    for (const payload of MALFORMED_PAYLOADS) {
      const malformed = await encodeAuthToken(ring, "identity", payload, TTL_MS, { now: AT });
      expect(`${payload}: ${JSON.stringify(await built.flow.inspect(malformed, AT + 1_000))}`).toBe(
        `${payload}: {"ok":false,"error":"unrecognized"}`,
      );
    }
  });

  it("cannot tell a spent link from a live one, so the confirm that follows is what refuses it", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const move = await linkFor(built);
    expect((await built.flow.confirm(move, AT + 500)).ok).toBe(true);
    expect(await built.flow.inspect(move, AT + 600)).toEqual({ ok: true, data: { stage: "move", address: "new@example.com" } });
    expect(await built.flow.confirm(move, AT + 700)).toEqual({ ok: false, error: "consumed" });
  });
});
