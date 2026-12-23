import { describe, expect, it } from "bun:test";

import { derivePkceChallenge } from "../auth/clients/pkce";
import type { AuthBackChannelBinding, AuthUserDeletion } from "../auth/relying/types";
import { base64urlEncode } from "../crypto/primitives/base64";
import { createFakeAuthBackChannel } from "./back-channel";
import type { FakeAuthBackChannelOptions } from "./types";

const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";
const secretOf = (fill: number): string => base64urlEncode(new Uint8Array(32).fill(fill));
const secret = secretOf(0x09);
const wrongSecret = secretOf(0x01);
const previousSecret = secretOf(0x02);
const DEFAULT_USER_ID = "01920000-0000-7000-8000-00000000000a";
const CALLBACK = "https://notes.example.test/auth/callback";
const VERIFIER = "v".repeat(43);
const CREDENTIALS = { clientId: CLIENT_ID, clientSecret: secret };

function hashOf(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill);
}

function createFakeChannel(overrides: Partial<FakeAuthBackChannelOptions> = {}) {
  return createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: secret, now: () => 1_000, ...overrides });
}

function tokenInput(code: string, fill: number, extra: Record<string, unknown> = {}) {
  return { ...CREDENTIALS, code, codeVerifier: VERIFIER, redirectUri: CALLBACK, tokenHash: hashOf(fill), ...extra };
}

function tombstonesOf(seqs: readonly number[]): AuthUserDeletion[] {
  return seqs.map((seq) => ({ seq, userId: `user-${seq}`, deletedAt: seq * 10 }));
}

type Method = keyof AuthBackChannelBinding;

const METHODS: readonly Method[] = ["token", "resolve", "revoke", "deletions", "userExists"];

function call(binding: AuthBackChannelBinding, method: Method, credentials: Record<string, unknown> = CREDENTIALS) {
  switch (method) {
    case "token":
      return binding.token({ ...tokenInput("c0de", 7), ...credentials } as never);
    case "resolve":
      return binding.resolve({ ...credentials, tokenHash: hashOf(7) } as never);
    case "revoke":
      return binding.revoke({ ...credentials, tokenHash: hashOf(7) } as never);
    case "deletions":
      return binding.deletions({ ...credentials } as never);
    case "userExists":
      return binding.userExists({ ...credentials, userId: DEFAULT_USER_ID } as never);
  }
}

describe("createFakeAuthBackChannel — construction", () => {
  it.each([
    [
      "clientSecret",
      { clientSecret: "not-a-secret" },
      "createFakeAuthBackChannel: clientSecret is not a client secret — 32 bytes as canonical base64url, as forge auth client add mints",
    ],
    [
      "previousClientSecret",
      { previousClientSecret: "CQkJ" },
      "createFakeAuthBackChannel: previousClientSecret is not a client secret — 32 bytes as canonical base64url, as forge auth client add mints",
    ],
  ])("throws on a malformed %s", (_field, overrides, message) => {
    expect(() => createFakeChannel(overrides)).toThrow(new TypeError(message));
  });
});

describe("createFakeAuthBackChannel — credentials", () => {
  it.each(METHODS)("serves %s to the right client id and secret", async (method) => {
    expect((await call(createFakeChannel().binding, method)).ok).toBe(true);
  });

  const refusals = [
    { label: "a wrong clientId", credentials: { clientId: "01920000-0000-7000-8000-0000000000c2", clientSecret: secret } },
    { label: "a wrong secret", credentials: { clientId: CLIENT_ID, clientSecret: wrongSecret } },
    { label: "a malformed secret", credentials: { clientId: CLIENT_ID, clientSecret: "not-a-secret" } },
  ];

  it.each(METHODS.flatMap((method) => refusals.map(({ label, credentials }) => ({ method, label, credentials }))))(
    "refuses $method with $label as invalid_client",
    async ({ method, credentials }) => {
      expect(await call(createFakeChannel().binding, method, credentials)).toEqual({ ok: false, error: "invalid_client" });
    },
  );

  it("accepts the previousClientSecret alongside the current one", async () => {
    const fake = createFakeChannel({ previousClientSecret: previousSecret });
    const answer = await fake.binding.userExists({ clientId: CLIENT_ID, clientSecret: previousSecret, userId: DEFAULT_USER_ID });

    expect(answer).toEqual({ ok: true, data: { exists: true } });
  });

  it("leaves a code unspent when it refuses the credentials, so the code then redeems with the right ones", async () => {
    const fake = createFakeChannel();
    const refused = await fake.binding.token(tokenInput("c0de", 7, { clientSecret: wrongSecret }));
    const redeemed = await fake.binding.token(tokenInput("c0de", 7));

    expect({ refused, redeemed: redeemed.ok }).toEqual({ refused: { ok: false, error: "invalid_client" }, redeemed: true });
  });
});

describe("createFakeAuthBackChannel — token", () => {
  it("redeems a code into a child session for the configured user, role and step-up", async () => {
    const fake = createFakeChannel({ role: "editor", stepUpAt: 7, stepUpKind: "totp-app" });
    const answer = await fake.binding.token(tokenInput("c0de", 7));
    if (!answer.ok) throw new Error(`token refused: ${answer.error}`);

    expect({
      user: answer.data.user,
      role: answer.data.role,
      stepUp: [answer.data.session.stepUpAt, answer.data.session.stepUpKind],
      child: [answer.data.clientSession.signedInAt, answer.data.clientSession.lastSeenAt],
      held: [...fake.sessions],
    }).toEqual({
      user: { id: DEFAULT_USER_ID, email: "ada@example.com" },
      role: "editor",
      stepUp: [7, "totp-app"],
      child: [1_000, 1_000],
      held: ["BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"],
    });
  });

  it("defaults to a member whose step-up is the clock at construction, by passkey", async () => {
    const answer = await createFakeChannel().binding.token(tokenInput("c0de", 7));
    if (!answer.ok) throw new Error(`token refused: ${answer.error}`);

    expect([answer.data.role, answer.data.session.stepUpAt, answer.data.session.stepUpKind]).toEqual(["member", 1_000, "passkey"]);
  });

  it("refuses a second redemption of the same code as invalid_grant", async () => {
    const fake = createFakeChannel();
    const first = await fake.binding.token(tokenInput("c0de", 7));
    const second = await fake.binding.token(tokenInput("c0de", 8));

    expect({ first: first.ok, second }).toEqual({ first: true, second: { ok: false, error: "invalid_grant" } });
  });

  it("spends a code it refuses for its redirectUri, so a retry with the registered URI is invalid_grant", async () => {
    const fake = createFakeChannel({ redirectUris: [CALLBACK] });
    const wrongUri = await fake.binding.token(tokenInput("c0de", 7, { redirectUri: "https://evil.example.test/callback" }));
    const retried = await fake.binding.token(tokenInput("c0de", 7));
    const fresh = await fake.binding.token(tokenInput("c0de-2", 7));

    expect({ wrongUri, retried, fresh: fresh.ok }).toEqual({
      wrongUri: { ok: false, error: "invalid_grant" },
      retried: { ok: false, error: "invalid_grant" },
      fresh: true,
    });
  });

  it("redeems for any redirectUri when redirectUris is unset", async () => {
    const answer = await createFakeChannel().binding.token(tokenInput("c0de", 7, { redirectUri: "https://elsewhere.example.test/cb" }));

    expect(answer.ok).toBe(true);
  });
});

describe("createFakeAuthBackChannel — the PKCE verifier", () => {
  const REFUSED = { ok: false, error: "invalid_grant" } as const;

  it.each([
    ["42 characters", "v".repeat(42)],
    ["a character outside RFC 7636's", `${"v".repeat(43)}!`],
  ])("refuses a verifier of %s as invalid_grant, spending the code", async (_label, codeVerifier) => {
    const fake = createFakeChannel();
    const malformed = await fake.binding.token(tokenInput("c0de", 7, { codeVerifier }));
    const retried = await fake.binding.token(tokenInput("c0de", 7));

    expect({ malformed, retried }).toEqual({ malformed: REFUSED, retried: REFUSED });
  });

  it("holds a code whose challenge it was given to the verifier behind that challenge", async () => {
    const fake = createFakeChannel();
    const challenge = await derivePkceChallenge(VERIFIER);
    fake.state.codeChallenges.set("c0de", challenge).set("c0de-2", challenge);
    const wrong = await fake.binding.token(tokenInput("c0de", 7, { codeVerifier: "w".repeat(43) }));
    const right = await fake.binding.token(tokenInput("c0de-2", 7));

    expect({ wrong, right: right.ok }).toEqual({ wrong: REFUSED, right: true });
  });
});

describe("createFakeAuthBackChannel — a deleted user", () => {
  it("answers as the host does once the user's sessions went with the account", async () => {
    const fake = createFakeChannel();
    await fake.binding.token(tokenInput("c0de", 7));
    fake.state.tombstones.push({ seq: 1, userId: DEFAULT_USER_ID, deletedAt: 10 });
    const resolved = await fake.binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) });
    const revoked = await fake.binding.revoke({ ...CREDENTIALS, tokenHash: hashOf(7) });
    const redeemed = await fake.binding.token(tokenInput("c0de-2", 8));

    expect({ resolved, revoked, redeemed }).toEqual({
      resolved: { ok: true, data: null },
      revoked: { ok: true, data: { revoked: false } },
      redeemed: { ok: false, error: "invalid_grant" },
    });
  });

  it("keeps the sessions of a user another account's tombstone names", async () => {
    const fake = createFakeChannel({ tombstones: tombstonesOf([1]) });
    await fake.binding.token(tokenInput("c0de", 7));
    const resolved = await fake.binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) });

    expect(resolved.ok && resolved.data?.user.id).toBe(DEFAULT_USER_ID);
  });
});

describe("createFakeAuthBackChannel — invalid_request", () => {
  it("refuses a token whose hash it already holds", async () => {
    const fake = createFakeChannel();
    fake.sessions.add("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");

    expect(await fake.binding.token(tokenInput("c0de", 7))).toEqual({ ok: false, error: "invalid_request" });
  });

  it("refuses deletions after a negative cursor", async () => {
    expect(await createFakeChannel().binding.deletions({ ...CREDENTIALS, after: -1 })).toEqual({ ok: false, error: "invalid_request" });
  });

  it("refuses resolve without a tokenHash", async () => {
    expect(await createFakeChannel().binding.resolve({ ...CREDENTIALS } as never)).toEqual({ ok: false, error: "invalid_request" });
  });
});

describe("createFakeAuthBackChannel — state", () => {
  it("answers resolve with the role and step-up the state holds at the time of the call", async () => {
    const fake = createFakeChannel();
    await fake.binding.token(tokenInput("c0de", 7));
    fake.state.role = "admin";
    fake.state.stepUpAt = 5_000;
    const answer = await fake.binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) });
    if (!answer.ok || answer.data === null) throw new Error("resolve answered no session");

    expect([answer.data.role, answer.data.session.stepUpAt]).toEqual(["admin", 5_000]);
  });
});

describe("createFakeAuthBackChannel — sessions", () => {
  it("resolves a hash it does not hold to null", async () => {
    expect(await createFakeChannel().binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) })).toEqual({ ok: true, data: null });
  });

  it("revokes a held child once, after which it resolves to null", async () => {
    const fake = createFakeChannel();
    await fake.binding.token(tokenInput("c0de", 7));
    const first = await fake.binding.revoke({ ...CREDENTIALS, tokenHash: hashOf(7) });
    const second = await fake.binding.revoke({ ...CREDENTIALS, tokenHash: hashOf(7) });
    const resolved = await fake.binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) });

    expect({ first, second, resolved }).toEqual({
      first: { ok: true, data: { revoked: true } },
      second: { ok: true, data: { revoked: false } },
      resolved: { ok: true, data: null },
    });
  });

  it("revokes every child it holds under scope parent, as they share its one parent", async () => {
    const fake = createFakeChannel();
    await fake.binding.token(tokenInput("c0de", 7));
    await fake.binding.token(tokenInput("c0d3", 8));
    const revoked = await fake.binding.revoke({ ...CREDENTIALS, tokenHash: hashOf(7), scope: "parent" });

    expect([revoked, fake.sessions.size]).toEqual([{ ok: true, data: { revoked: true } }, 0]);
  });

  it("keeps its children when scope parent names a hash it does not hold", async () => {
    const fake = createFakeChannel();
    await fake.binding.token(tokenInput("c0de", 7));
    const revoked = await fake.binding.revoke({ ...CREDENTIALS, tokenHash: hashOf(9), scope: "parent" });

    expect([revoked, fake.sessions.size]).toEqual([{ ok: true, data: { revoked: false } }, 1]);
  });

  it("resolves a hash added to sessions directly", async () => {
    const fake = createFakeChannel();
    fake.sessions.add("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    const answer = await fake.binding.resolve({ ...CREDENTIALS, tokenHash: hashOf(7) });
    if (!answer.ok || answer.data === null) throw new Error("resolve answered no session");

    expect([answer.data.user.id, answer.data.role]).toEqual([DEFAULT_USER_ID, "member"]);
  });
});

describe("createFakeAuthBackChannel — faults", () => {
  const codes = ["invalid_client", "invalid_grant", "invalid_request", "server_error", "unavailable"] as const;

  it.each(METHODS.flatMap((method) => codes.map((code) => ({ method, code }))))(
    "answers $method with the scripted $code, still recording the call",
    async ({ method, code }) => {
      const fake = createFakeChannel();
      fake.state.faults[method] = code;
      const answer = await call(fake.binding, method);

      expect({ answer, recorded: fake.calls.map((recorded) => recorded.method) }).toEqual({
        answer: { ok: false, error: code },
        recorded: [method],
      });
    },
  );

  it.each(METHODS)("leaves %s unsettled under hang, still recording the call", async (method) => {
    const fake = createFakeChannel();
    fake.state.faults[method] = "hang";
    const later = new Promise<string>((resolve) => setTimeout(() => resolve("still pending"), 0));
    const settled = await Promise.race([call(fake.binding, method).then(() => "settled"), later]);

    expect({ settled, recorded: fake.calls.map((recorded) => recorded.method) }).toEqual({ settled: "still pending", recorded: [method] });
  });

  it("serves normally again once the fault is set back to undefined", async () => {
    const fake = createFakeChannel();
    fake.state.faults.userExists = "unavailable";
    const faulted = await call(fake.binding, "userExists");
    fake.state.faults.userExists = undefined;
    const restored = await call(fake.binding, "userExists");

    expect({ faulted, restored }).toEqual({ faulted: { ok: false, error: "unavailable" }, restored: { ok: true, data: { exists: true } } });
  });
});

describe("createFakeAuthBackChannel — deletions", () => {
  const seqs = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

  it("pages 51 tombstones as 50 with more, then the last one without", async () => {
    const fake = createFakeChannel({ tombstones: tombstonesOf(seqs(51)) });
    const first = await fake.binding.deletions({ ...CREDENTIALS, after: 0 });
    const next = await fake.binding.deletions({ ...CREDENTIALS, after: 50 });

    expect({ first, next }).toEqual({
      first: { ok: true, data: { deletions: tombstonesOf(seqs(50)), cursor: 50, more: true, oldest: 1, reset: false } },
      next: { ok: true, data: { deletions: tombstonesOf([51]), cursor: 51, more: false, oldest: 1, reset: false } },
    });
  });

  it.each([
    { label: "raises a limit of 0 to a page of 1", seeded: 51, limit: 0, page: 1 },
    { label: "caps a limit of 500 at a page of 200", seeded: 250, limit: 500, page: 200 },
  ])("$label", async ({ seeded, limit, page }) => {
    const answer = await createFakeChannel({ tombstones: tombstonesOf(seqs(seeded)) }).binding.deletions({ ...CREDENTIALS, after: 0, limit });

    expect(answer).toEqual({ ok: true, data: { deletions: tombstonesOf(seqs(page)), cursor: page, more: true, oldest: 1, reset: false } });
  });

  it("lists an unsorted feed in seq order", async () => {
    const answer = await createFakeChannel({ tombstones: tombstonesOf([3, 1, 2]) }).binding.deletions({ ...CREDENTIALS, after: 0 });

    expect(answer).toEqual({ ok: true, data: { deletions: tombstonesOf([1, 2, 3]), cursor: 3, more: false, oldest: 1, reset: false } });
  });

  it("answers an empty feed with oldest 0, the cursor it was given and a reset", async () => {
    const answer = await createFakeChannel().binding.deletions({ ...CREDENTIALS, after: 9 });

    expect(answer).toEqual({ ok: true, data: { deletions: [], cursor: 9, more: false, oldest: 0, reset: true } });
  });

  it("answers oldest from the least seq the feed holds, raised when the first tombstones leave state", async () => {
    const fake = createFakeChannel({ tombstones: tombstonesOf([7, 5, 6]) });
    const before = await fake.binding.deletions({ ...CREDENTIALS, after: 7 });
    fake.state.tombstones = fake.state.tombstones.filter((tombstone) => tombstone.seq > 6);
    const after = await fake.binding.deletions({ ...CREDENTIALS, after: 7 });

    expect([before.ok && before.data.oldest, after.ok && after.data.oldest]).toEqual([5, 7]);
  });

  it.each([
    ["the instant its tombstone carries", { after: 3, afterDeletedAt: tombstonesOf([3])[0]?.deletedAt }, false],
    ["another instant than its tombstone carries", { after: 3, afterDeletedAt: 1 }, true],
    ["no instant", { after: 3 }, false],
    ["a seq past the newest", { after: 5 }, true],
    ["a purged seq", { after: 1, afterDeletedAt: 1 }, false],
  ])("answers reset as the host does for a cursor naming %s", async (_label, cursor, reset) => {
    const answer = await createFakeChannel({ tombstones: tombstonesOf([2, 3, 4]) }).binding.deletions({ ...CREDENTIALS, ...cursor });
    expect(answer.ok && answer.data.reset).toBe(reset);
  });
});

describe("createFakeAuthBackChannel — userExists", () => {
  it.each([
    { label: "holds the default user", seed: {}, userId: DEFAULT_USER_ID, exists: true },
    { label: "does not hold an unknown id", seed: {}, userId: "01920000-0000-7000-8000-0000000000ff", exists: false },
    {
      label: "does not hold a tombstoned id",
      seed: { tombstones: [{ seq: 1, userId: DEFAULT_USER_ID, deletedAt: 10 }] },
      userId: DEFAULT_USER_ID,
      exists: false,
    },
  ])("$label", async ({ seed, userId, exists }) => {
    expect(await createFakeChannel(seed).binding.userExists({ ...CREDENTIALS, userId })).toEqual({ ok: true, data: { exists } });
  });

  it("holds an id added to accounts", async () => {
    const fake = createFakeChannel();
    fake.state.accounts.add("01920000-0000-7000-8000-0000000000b2");

    expect(await fake.binding.userExists({ ...CREDENTIALS, userId: "01920000-0000-7000-8000-0000000000b2" })).toEqual({
      ok: true,
      data: { exists: true },
    });
  });
});

describe("createFakeAuthBackChannel — calls", () => {
  it("records each call's method, its tokenHash as base64url or null, and its input as sent", async () => {
    const fake = createFakeChannel();
    const inputs = {
      token: tokenInput("c0de", 7),
      resolve: { ...CREDENTIALS, tokenHash: hashOf(1) },
      revoke: { clientId: CLIENT_ID, clientSecret: wrongSecret, tokenHash: hashOf(2) },
      deletions: { ...CREDENTIALS, after: 3 },
      userExists: { ...CREDENTIALS, userId: DEFAULT_USER_ID },
    };
    await fake.binding.token(inputs.token);
    await fake.binding.resolve(inputs.resolve);
    await fake.binding.revoke(inputs.revoke);
    await fake.binding.deletions(inputs.deletions);
    await fake.binding.userExists(inputs.userExists);

    expect(fake.calls).toEqual([
      { method: "token", tokenHash: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc", input: inputs.token },
      { method: "resolve", tokenHash: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE", input: inputs.resolve },
      { method: "revoke", tokenHash: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI", input: inputs.revoke },
      { method: "deletions", tokenHash: null, input: inputs.deletions },
      { method: "userExists", tokenHash: null, input: inputs.userExists },
    ]);
  });
});
