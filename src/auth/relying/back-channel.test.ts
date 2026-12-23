import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import type { AuthBackChannelSession } from "../clients/types";
import {
  bindingService,
  CALL,
  issuedCode,
  createFakeBindingStores,
  REDIRECT_URI,
  registeredClient,
  USER_ID,
} from "../issuer/binding/binding.fixture";
import { assertAuthClientId, resolveAuthBackChannelTimeout, createAuthBackChannelClient } from "./back-channel";
import type { AuthBackChannelBinding } from "./types";

const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";
const fixedClientSecret = base64urlEncode(new Uint8Array(32).fill(9));
const CREDENTIALS = { clientId: CLIENT_ID, clientSecret: fixedClientSecret };
const fixedHash = new Uint8Array(32).fill(7);

const ANSWER: AuthBackChannelSession = {
  user: { id: "u1", email: "ada@example.com" },
  role: "member",
  session: { id: "s1", signedInAt: 1, expiresAt: 2, lastSeenAt: 1, stepUpAt: null, stepUpKind: null, device: "Firefox on Linux" },
  clientSession: { id: "c1", signedInAt: 1, lastSeenAt: 1 },
};

type Method = keyof AuthBackChannelBinding;

function clientAnswering(answer: () => unknown, timeoutMs = 1_000) {
  const sent: { method: Method; input: unknown }[] = [];
  const method =
    (name: Method) =>
    (input: unknown): Promise<never> => {
      sent.push({ method: name, input });
      return Promise.resolve().then(answer) as Promise<never>;
    };
  const binding: AuthBackChannelBinding = {
    token: method("token"),
    resolve: method("resolve"),
    revoke: method("revoke"),
    deletions: method("deletions"),
    userExists: method("userExists"),
  };
  return { client: createAuthBackChannelClient({ binding, ...CREDENTIALS, timeoutMs }), sent };
}

describe("createAuthBackChannelClient — resolveSession", () => {
  it("reads a resolved session", async () => {
    const { client } = clientAnswering(() => ok(ANSWER));
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: true, data: ANSWER });
  });

  it("calls resolve with the client's id and secret and the hash's bytes", async () => {
    const { client, sent } = clientAnswering(() => ok(ANSWER));
    await client.resolveSession(fixedHash);
    expect(sent).toEqual([{ method: "resolve", input: { ...CREDENTIALS, tokenHash: fixedHash } }]);
  });

  it("answers null when the auth host resolves no session", async () => {
    const { client } = clientAnswering(() => ok(null));
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: true, data: null });
  });

  it.each([
    ["a refused client", () => err("invalid_client"), { reason: "refused", error: "invalid_client" }],
    ["an outage", () => err("unavailable"), { reason: "refused", error: "unavailable" }],
    ["an error code the app does not know", () => err("not_found"), { reason: "malformed" }],
    ["an answer that is not a result", () => "<html>", { reason: "malformed" }],
    ["no answer at all", () => undefined, { reason: "malformed" }],
    ["a session with an unknown step-up kind", () => ok({ ...ANSWER, session: { ...ANSWER.session, stepUpKind: "sms" } }), { reason: "malformed" }],
  ])("fails on %s", async (_label, answer, failure) => {
    const { client } = clientAnswering(answer);
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: false, error: failure });
  });

  it("fails as unreachable when the call rejects, naming only the thrown value's type", async () => {
    const { client } = clientAnswering(() => {
      throw new Error("connect ECONNREFUSED 10.0.0.1 for ada@example.com");
    });
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: false, error: { reason: "unreachable", thrown: { type: "Error" } } });
  });

  it("fails as unreachable when the binding throws before it answers", async () => {
    const binding = {
      resolve: () => {
        throw new TypeError("not a binding");
      },
    } as unknown as AuthBackChannelBinding;
    const client = createAuthBackChannelClient({ binding, ...CREDENTIALS, timeoutMs: 1_000 });
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: false, error: { reason: "unreachable", thrown: { type: "TypeError" } } });
  });
});

describe("createAuthBackChannelClient — redeemCode", () => {
  const REDEMPTION = { code: "c0de", codeVerifier: "v".repeat(43), redirectUri: "https://notes.example.test/auth/callback", tokenHash: fixedHash };

  it("calls token with the code, verifier, redirect URI and hash, and reads the child session", async () => {
    const { client, sent } = clientAnswering(() => ok(ANSWER));
    expect([await client.redeemCode(REDEMPTION), sent]).toEqual([
      { ok: true, data: ANSWER },
      [{ method: "token", input: { ...CREDENTIALS, ...REDEMPTION } }],
    ]);
  });

  it("fails as refused with `invalid_grant` for a spent code", async () => {
    const { client } = clientAnswering(() => err("invalid_grant"));
    expect(await client.redeemCode(REDEMPTION)).toEqual({ ok: false, error: { reason: "refused", error: "invalid_grant" } });
  });

  it.each([
    ["a result that is not a session", () => ok({ revoked: true })],
    ["no session where one is owed", () => ok(null)],
  ])("fails as malformed on %s", async (_label, answer) => {
    const { client } = clientAnswering(answer);
    expect(await client.redeemCode(REDEMPTION)).toEqual({ ok: false, error: { reason: "malformed" } });
  });
});

describe("createAuthBackChannelClient — revokeSession", () => {
  it("calls revoke with the hash, scoped to the child by default, and reads whether a child went", async () => {
    const { client, sent } = clientAnswering(() => ok({ revoked: true }));
    expect([await client.revokeSession(fixedHash), sent]).toEqual([
      { ok: true, data: true },
      [{ method: "revoke", input: { ...CREDENTIALS, tokenHash: fixedHash, scope: "child" } }],
    ]);
  });

  it.each([
    ["a refusal", () => err("invalid_client"), { reason: "refused", error: "invalid_client" }],
    ["an answer that is not one", () => ok({ revoked: "yes" }), { reason: "malformed" }],
  ])("fails on %s", async (_label, answer, failure) => {
    const { client } = clientAnswering(answer);
    expect(await client.revokeSession(fixedHash)).toEqual({ ok: false, error: failure });
  });
});

describe("createAuthBackChannelClient — listDeletions", () => {
  const PAGE = {
    deletions: [
      { seq: 4, userId: "u4", deletedAt: 10 },
      { seq: 9, userId: "u9", deletedAt: 11 },
    ],
    cursor: 9,
    more: false,
    oldest: 1,
    reset: false,
  };

  it("calls deletions with the cursor and reads the page after it", async () => {
    const { client, sent } = clientAnswering(() => ok(PAGE));
    expect([await client.listDeletions(3, null), sent]).toEqual([
      { ok: true, data: PAGE },
      [{ method: "deletions", input: { ...CREDENTIALS, after: 3 } }],
    ]);
  });

  it("sends when the cursor's deletion happened beside its seq", async () => {
    const { client, sent } = clientAnswering(() => ok(PAGE));
    await client.listDeletions(3, 9);
    expect(sent).toEqual([{ method: "deletions", input: { ...CREDENTIALS, after: 3, afterDeletedAt: 9 } }]);
  });

  it("reads an empty page whose cursor stays where it was", async () => {
    const { client } = clientAnswering(() => ok({ deletions: [], cursor: 9, more: false, oldest: 1, reset: false }));
    expect(await client.listDeletions(9, null)).toEqual({ ok: true, data: { deletions: [], cursor: 9, more: false, oldest: 1, reset: false } });
  });

  it.each([
    ["a tombstone at or before the cursor", { ...PAGE, deletions: [{ seq: 3, userId: "u3", deletedAt: 9 }], cursor: 3 }],
    ["a page out of order", { ...PAGE, deletions: [PAGE.deletions[1], PAGE.deletions[0]] }],
    ["a cursor past the last tombstone", { ...PAGE, cursor: 12 }],
    ["a cursor behind the last tombstone", { ...PAGE, cursor: 4 }],
    ["no oldest seq", { ...PAGE, oldest: undefined }],
    ["no reset, as a host older than the field answers", { ...PAGE, reset: undefined }],
    ["a seq that is not a whole number", { ...PAGE, deletions: [{ seq: 4.5, userId: "u4", deletedAt: 10 }], cursor: 4.5 }],
  ])("fails as malformed on %s", async (_label, page) => {
    const { client } = clientAnswering(() => ok(page));
    expect(await client.listDeletions(3, null)).toEqual({ ok: false, error: { reason: "malformed" } });
  });
});

describe("createAuthBackChannelClient — timeout", () => {
  it("fails as a timeout when the call never settles", async () => {
    const { client } = clientAnswering(() => new Promise(() => {}), 20);
    expect(await client.resolveSession(fixedHash)).toEqual({ ok: false, error: { reason: "timeout" } });
  });

  it("answers in time a call that settles before the deadline", async () => {
    const { client } = clientAnswering(() => new Promise((resolve) => setTimeout(() => resolve(ok({ revoked: false })), 5)), 1_000);
    expect(await client.revokeSession(fixedHash)).toEqual({ ok: true, data: false });
  });
});

describe("resolveAuthBackChannelTimeout", () => {
  it.each([
    [undefined, 5_000],
    [100, 100],
    [10_000, 10_000],
  ])("resolves %p to %p", (requested, resolved) => {
    expect(resolveAuthBackChannelTimeout("op", requested)).toBe(resolved);
  });

  it.each([99, 10_001, 1.5])("refuses %p", (requested) => {
    expect(() => resolveAuthBackChannelTimeout("op", requested)).toThrow(/^op: timeoutMs is /);
  });
});

describe("assertAuthClientId", () => {
  it.each([
    [CLIENT_ID, true],
    ["notes", false],
    [`${CLIENT_ID}:x`, false],
  ])("client id %p is accepted: %p", (clientId, accepted) => {
    const assert = () => assertAuthClientId("op", clientId);
    if (accepted) expect(assert).not.toThrow();
    else expect(assert).toThrow(/^op: /);
  });
});

describe("createAuthBackChannelClient — against the auth host's own back channel", () => {
  async function connected(secret?: "previous" | "wrong") {
    const registered = await registeredClient(CLIENT_ID, "notes");
    const memory = createFakeBindingStores([registered.client]);
    const service = bindingService(memory.stores);
    const binding: AuthBackChannelBinding = {
      token: (input) => service.token(input, CALL),
      resolve: (input) => service.resolve(input, CALL),
      revoke: (input) => service.revoke(input, CALL),
      deletions: (input) => service.deletions(input, CALL),
      userExists: (input) => service.userExists(input, CALL),
    };
    const clientSecret =
      secret === "previous" ? registered.previousSecret : secret === "wrong" ? (await registeredClient(CLIENT_ID, "x")).secret : registered.secret;
    return { client: createAuthBackChannelClient({ binding, clientId: CLIENT_ID, clientSecret, timeoutMs: 1_000 }), memory };
  }

  it("redeems a code, resolves and revokes the child it wrote, and then resolves none", async () => {
    const { client, memory } = await connected();
    const { code, verifier } = await issuedCode(memory.codes, CLIENT_ID);
    const redeemed = await client.redeemCode({ code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: fixedHash });
    const resolved = await client.resolveSession(fixedHash);
    const revoked = await client.revokeSession(fixedHash);

    expect({
      redeemed: redeemed.ok && redeemed.data.role,
      resolved: resolved.ok && resolved.data?.user.id,
      revoked,
      after: await client.resolveSession(fixedHash),
      again: await client.revokeSession(fixedHash),
    }).toEqual({
      redeemed: "member",
      resolved: USER_ID,
      revoked: { ok: true, data: true },
      after: { ok: true, data: null },
      again: { ok: true, data: false },
    });
  });

  it("is refused `invalid_grant` for a code redeemed twice", async () => {
    const { client, memory } = await connected();
    const { code, verifier } = await issuedCode(memory.codes, CLIENT_ID);
    const redemption = { code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: fixedHash };
    await client.redeemCode(redemption);

    expect(await client.redeemCode(redemption)).toEqual({ ok: false, error: { reason: "refused", error: "invalid_grant" } });
  });

  it("is admitted on the previous secret and refused `invalid_client` on a wrong one", async () => {
    const previous = await connected("previous");
    const wrong = await connected("wrong");
    expect([await previous.client.resolveSession(fixedHash), await wrong.client.resolveSession(fixedHash)]).toEqual([
      { ok: true, data: null },
      { ok: false, error: { reason: "refused", error: "invalid_client" } },
    ]);
  });

  it("reads the deletion feed page by page", async () => {
    const { client, memory } = await connected();
    memory.tombstones.push({ seq: 3, userId: "u3", deletedAt: 30 }, { seq: 7, userId: "u7", deletedAt: 70 });

    expect([await client.listDeletions(0, null), await client.listDeletions(7, null)]).toEqual([
      {
        ok: true,
        data: {
          deletions: [
            { seq: 3, userId: "u3", deletedAt: 30 },
            { seq: 7, userId: "u7", deletedAt: 70 },
          ],
          cursor: 7,
          more: false,
          oldest: 3,
          reset: false,
        },
      },
      { ok: true, data: { deletions: [], cursor: 7, more: false, oldest: 3, reset: false } },
    ]);
  });
});
