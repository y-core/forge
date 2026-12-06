import { beforeAll, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { err, ok } from "../../result/result";
import { uuidv7 } from "../../storage/db/uuid";
import { AUTH_EMAIL_CHANGE_COOLDOWN_MS } from "../config";
import { AuthStoreError } from "../errors";
import { importAuthKeyRing } from "../keys/ring";
import { encodeAuthToken } from "../keys/token";
import type { AuthMessage, AuthUser, NonceStore, UserStore } from "../types";
import { createEmailChangeFlow } from "./email-change";
import type { AuthEmailChangeOptions } from "./types";

const USER_ID = uuidv7();
const OTHER_ID = uuidv7();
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
    id: USER_ID,
    email: "person@example.com",
    emailKey: "person@example.com",
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

interface EmailWrite {
  id: string;
  email: string;
  emailKey: string;
}

function fakeUsers(seed: readonly AuthUser[], options: { conflict?: boolean; unavailable?: boolean } = {}) {
  const rows = [...seed];
  const writes: EmailWrite[] = [];
  const verified: string[] = [];
  const claims = new Map<string, number>();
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
    changeEmail: (id, email, emailKey, at) => {
      if (options.conflict) {
        return Promise.resolve(err(new AuthStoreError("conflict", "users.changeEmail", { constraint: "auth_users.email_key" })));
      }
      if (options.unavailable) return Promise.resolve(err(new AuthStoreError("unavailable", "users.changeEmail")));
      writes.push({ id, email, emailKey });
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok(false));
      rows[index] = { ...row, email, emailKey, emailVerifiedAt: at, updatedAt: at };
      return Promise.resolve(ok(true));
    },
    claimEmailChange: (id, at, cooldownMs) => {
      const last = claims.get(id);
      if (last !== undefined && last > at - cooldownMs) return Promise.resolve(ok(false));
      claims.set(id, at);
      return Promise.resolve(ok(true));
    },
  };
  return { store, rows, writes, verified };
}

function fakeNonces() {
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

function fakeNotifier() {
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
  const users = fakeUsers(seed, options);
  const nonces = fakeNonces();
  const mail = fakeNotifier();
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

function tokenOf(sent: readonly AuthMessage[]): string {
  const first = sent[0];
  if (first?.kind !== "email-change") throw new Error("no confirmation mail was sent");
  return new URL(first.url).searchParams.get("token") ?? "";
}

describe("createEmailChangeFlow — requesting", () => {
  it("mails the confirmation link to the address the account already holds, off the caller's clock", async () => {
    const built = scene();
    const requested = await built.flow.request(USER_ID, "  New@Example.com  ", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "person@example.com" } });
    expect(built.scheduled).toHaveLength(1);
    expect(await settle(built)).toEqual(["challenged"]);
    expect(built.mail.sent).toHaveLength(1);
    expect(built.mail.sent[0]?.to).toBe("person@example.com");
    expect(built.mail.sent[0]?.kind).toBe("email-change");
  });

  it("falls back to the new address when the account's own is unverified, and says so", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    const requested = await built.flow.request(USER_ID, "  New@Example.com  ", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "New@Example.com" } });
    await settle(built);
    expect(built.mail.sent[0]?.to).toBe("New@Example.com");
  });

  it("never looks the new address up, so it cannot report one as taken", async () => {
    const built = scene([userRow(), userRow({ id: OTHER_ID, email: "taken@example.com", emailKey: "taken@example.com" })]);
    const requested = await built.flow.request(USER_ID, "taken@example.com", AT);
    expect(requested).toEqual({ ok: true, data: { expiresAt: AT + TTL_MS, sentTo: "person@example.com" } });
  });

  it("refuses the address the account already holds, in any spelling", async () => {
    const built = scene();
    expect(await built.flow.request(USER_ID, "PERSON@example.com", AT)).toEqual({ ok: false, error: "unchanged" });
    expect(built.scheduled).toHaveLength(0);
  });

  it("refuses a second request inside the cooldown and sends it no mail, then admits one the moment the cooldown lapses", async () => {
    const built = scene([userRow()], {}, { cooldownMs: AUTH_EMAIL_CHANGE_COOLDOWN_MS });
    expect((await built.flow.request(USER_ID, "new@example.com", AT)).ok).toBe(true);
    const inside = await built.flow.request(USER_ID, "other@example.com", AT + AUTH_EMAIL_CHANGE_COOLDOWN_MS - 1);
    expect({ inside, scheduled: built.scheduled.length }).toEqual({ inside: { ok: false, error: "too-soon" }, scheduled: 1 });
    expect((await built.flow.request(USER_ID, "other@example.com", AT + AUTH_EMAIL_CHANGE_COOLDOWN_MS)).ok).toBe(true);
    await settle(built);
    expect(built.mail.sent).toHaveLength(2);
  });

  it("refuses an unknown account and a deactivated one", async () => {
    expect(await scene([]).flow.request(USER_ID, "new@example.com", AT)).toEqual({ ok: false, error: "unrecognised" });
    expect(await scene([userRow({ deactivatedAt: 1_650_000_000_000 })]).flow.request(USER_ID, "new@example.com", AT)).toEqual({
      ok: false,
      error: "deactivated",
    });
  });
});

describe("createEmailChangeFlow — confirming", () => {
  async function requested(built: ReturnType<typeof scene>, address = "new@example.com"): Promise<string> {
    await built.flow.request(USER_ID, address, AT);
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
    expect(built.users.writes).toEqual([{ id: USER_ID, email: "New@Example.com", emailKey: "new@example.com" }]);
    expect(built.users.verified).toEqual([]);
    expect(built.users.rows[0]?.emailVerifiedAt).toBe(AT + 1_000);
  });

  it("never moves the row on an approve token, whatever a caller does with it", async () => {
    const built = scene();
    const approve = await requested(built);
    await built.flow.confirm(approve, AT + 500);
    expect(await built.flow.confirm(approve, AT + 600)).toEqual({ ok: false, error: "consumed" });
    const forged = await encodeAuthToken(ring, "identity", `approve ${USER_ID} new@example.com`, TTL_MS, { now: AT });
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
    expect(built.users.writes).toEqual([{ id: USER_ID, email: "new@example.com", emailKey: "new@example.com" }]);
  });

  it("refuses a padded spelling of a live token as unrecognised, never as consumed", async () => {
    const built = scene();
    const move = await approved(built);
    expect(await built.flow.confirm(`${move}=`, AT + 1_000)).toEqual({ ok: false, error: "unrecognised" });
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
    expect(await built.flow.confirm(flipped, AT + 1_000)).toEqual({ ok: false, error: "unrecognised" });

    const foreign = await encodeAuthToken(otherRing, "identity", `move ${USER_ID} evil@example.com`, TTL_MS, { now: AT });
    expect(await built.flow.confirm(foreign, AT + 1_000)).toEqual({ ok: false, error: "unrecognised" });

    const wrongPurpose = await encodeAuthToken(ring, "verify", `move ${USER_ID} evil@example.com`, TTL_MS, { now: AT });
    expect(await built.flow.confirm(wrongPurpose, AT + 1_000)).toEqual({ ok: false, error: "unrecognised" });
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
      writes: [{ id: USER_ID, email: "new@example.com", emailKey: "new@example.com" }],
      moved: {
        ok: true,
        data: {
          status: "moved",
          user: { ...userRow(), email: "new@example.com", emailKey: "new@example.com", emailVerifiedAt: AT + 1_000, updatedAt: AT + 1_000 },
        },
      },
    });
  });

  it("names the user out of the token, so a link only ever moves the account it was issued for", async () => {
    const built = scene([userRow({ id: OTHER_ID, email: "other@example.com", emailKey: "other@example.com" })]);
    const token = await encodeAuthToken(ring, "identity", `move ${OTHER_ID} moved@example.com`, TTL_MS, { now: AT });
    const confirmed = await built.flow.confirm(token, AT + 1_000);
    expect(confirmed.ok && confirmed.data.status === "moved" && confirmed.data.user.id).toBe(OTHER_ID);
    expect(built.users.writes).toEqual([{ id: OTHER_ID, email: "moved@example.com", emailKey: "moved@example.com" }]);
  });

  it("reports a collision with a registered address as the same refusal an unknown account gets", async () => {
    const built = scene([userRow()], { conflict: true });
    const token = await approved(built, "taken@example.com");
    expect(await built.flow.confirm(token, AT + 1_000)).toEqual({ ok: false, error: "unrecognised" });
  });

  it("still surfaces a store outage as the store's own error, so a transient failure is not a refusal", async () => {
    const built = scene([userRow()], { unavailable: true });
    const token = await approved(built, "new@example.com");
    const confirmed = await built.flow.confirm(token, AT + 1_000);
    if (confirmed.ok) throw new Error("the outage was accepted");
    expect(confirmed.error).toBeInstanceOf(AuthStoreError);
    expect((confirmed.error as AuthStoreError).code).toBe("unavailable");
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

  it("refuses a payload with no stage, no address, or a stage it did not write", async () => {
    const built = scene();
    for (const payload of [USER_ID, `${USER_ID} new@example.com`, `move ${USER_ID}`, `move ${USER_ID} `, `verify ${USER_ID} new@example.com`]) {
      const malformed = await encodeAuthToken(ring, "identity", payload, TTL_MS, { now: AT });
      expect(`${payload}: ${JSON.stringify(await built.flow.confirm(malformed, AT + 1_000))}`).toBe(
        `${payload}: {"ok":false,"error":"unrecognised"}`,
      );
    }
  });
});

describe("createEmailChangeFlow — delivery", () => {
  it("hands the notifier a live abort signal at both the approve and the forward send", async () => {
    const built = scene();
    await built.flow.request(USER_ID, "new@example.com", AT);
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
      expect((await built.flow.request(USER_ID, "new@example.com", AT)).ok).toBe(true);
      expect(await Promise.all(built.scheduled)).toEqual(["unavailable"]);
      expect(captured.records).toEqual([expectedRecord]);
    });
  }

  it("logs a notifier error naming the recipient by event and type alone, the address nowhere in the record", async () => {
    class ProviderError extends Error {}
    const captured = capturingLogger();
    const echoing = new ProviderError("550 5.1.1 <person@example.com>: recipient mailbox unavailable; new address new@example.com");
    const built = scene([userRow()], {}, { notifier: { send: () => Promise.reject(echoing) }, logger: captured.logger });
    await built.flow.request(USER_ID, "new@example.com", AT);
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
    await built.flow.request(USER_ID, "new@example.com", AT);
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
    await built.flow.request(USER_ID, "new@example.com", AT);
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
      moved: { ok: false, error: "unrecognised" },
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
    await built.flow.request(USER_ID, "new@example.com", AT);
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
    "createEmailChangeFlow: ttlMs is 1000, below the 60000-millisecond floor — the shortest expiration the nonce store accepts, below which the link outlives its own replay guard.";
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
    await built.flow.request(USER_ID, "new@example.com", AT);
    expect({
      inside: await built.flow.request(USER_ID, "new@example.com", AT + 300_000 - 1),
      lapsed: (await built.flow.request(USER_ID, "new@example.com", AT + 300_000)).ok,
      scheduled: built.scheduled.length,
    }).toEqual({ inside: { ok: false, error: "too-soon" }, lapsed: true, scheduled: 2 });
  });

  it("holds an account with an unverified address to the cooldown too, mailing the new address once", async () => {
    const built = scene([userRow({ emailVerifiedAt: null })]);
    await built.flow.request(USER_ID, "new@example.com", AT);
    const second = await built.flow.request(USER_ID, "new@example.com", AT + 1);
    await settle(built);
    expect({ second, to: built.mail.sent.map((message) => message.to) }).toEqual({
      second: { ok: false, error: "too-soon" },
      to: ["new@example.com"],
    });
  });

  it("spends no cooldown on a request for the address the account already holds", async () => {
    const built = scene();
    expect(await built.flow.request(USER_ID, "person@example.com", AT)).toEqual({ ok: false, error: "unchanged" });
    expect((await built.flow.request(USER_ID, "new@example.com", AT)).ok).toBe(true);
  });

  it("spends no cooldown on an account it does not hold or one that is deactivated", async () => {
    const claimed: string[] = [];
    const users = fakeUsers([userRow({ deactivatedAt: 1_650_000_000_000 })]).store;
    const recording: UserStore = {
      ...users,
      claimEmailChange: (id, at, cooldownMs) => (claimed.push(id), users.claimEmailChange(id, at, cooldownMs)),
    };
    const built = scene([], {}, { users: recording });
    await built.flow.request(USER_ID, "new@example.com", AT);
    await built.flow.request(OTHER_ID, "new@example.com", AT);
    expect(claimed).toEqual([]);
  });

  it("answers unavailable and mails nothing when the cooldown cannot be claimed", async () => {
    const users = fakeUsers([userRow()]).store;
    const down: UserStore = { ...users, claimEmailChange: () => Promise.resolve(err(new AuthStoreError("unavailable", "users.claimEmailChange"))) };
    const built = scene([], {}, { users: down });
    expect({ requested: await built.flow.request(USER_ID, "new@example.com", AT), scheduled: built.scheduled.length }).toEqual({
      requested: { ok: false, error: "unavailable" },
      scheduled: 0,
    });
  });
});

describe("createEmailChangeFlow — inspecting a link", () => {
  async function linkFor(built: ReturnType<typeof scene>): Promise<string> {
    await built.flow.request(USER_ID, "new@example.com", AT);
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
    const token = await encodeAuthToken(ring, "identity", `approve ${USER_ID} new@example.com`, TTL_MS, { now: AT });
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
      { name: "foreign ring", token: await encodeAuthToken(otherRing, "identity", `move ${USER_ID} evil@example.com`, TTL_MS, { now: AT }) },
      { name: "wrong purpose", token: await encodeAuthToken(ring, "verify", `move ${USER_ID} evil@example.com`, TTL_MS, { now: AT }) },
      { name: "empty", token: "" },
    ];
    for (const { name, token: candidate } of cases) {
      expect(`${name}: ${JSON.stringify(await built.flow.inspect(candidate, AT + 1_000))}`).toBe(`${name}: {"ok":false,"error":"unrecognised"}`);
    }
  });

  it("refuses a payload with no stage, no address, or a stage it did not write", async () => {
    const built = scene();
    for (const payload of [USER_ID, `${USER_ID} new@example.com`, `move ${USER_ID}`, `move ${USER_ID} `, `verify ${USER_ID} new@example.com`]) {
      const malformed = await encodeAuthToken(ring, "identity", payload, TTL_MS, { now: AT });
      expect(`${payload}: ${JSON.stringify(await built.flow.inspect(malformed, AT + 1_000))}`).toBe(
        `${payload}: {"ok":false,"error":"unrecognised"}`,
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
