import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../../crypto/primitives/base64";
import { err } from "../../../result/result";
import { AuthStoreError } from "../../errors";
import {
  bindingService,
  CALL,
  credentials,
  freshTokenHash,
  issuedCode,
  createFakeBindingStores,
  PARENT_ID,
  REDIRECT_URI,
  registeredClient,
  USER_ID,
} from "./binding.fixture";

const NOTES_ID = "01920000-0000-7000-8000-000000000001";
const BOOKS_ID = "01920000-0000-7000-8000-000000000002";

async function setup() {
  const notes = await registeredClient(NOTES_ID, "notes");
  const books = await registeredClient(BOOKS_ID, "books");
  const memory = createFakeBindingStores([notes.client, books.client]);
  return { notes, books, memory, service: bindingService(memory.stores) };
}

describe("token", () => {
  it("redeems the code, writes the child under the code's parent and answers the owner, role and step-up", async () => {
    const { notes, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const answered = await service.token(
      { ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    const data = answered.ok ? answered.data : null;
    expect([data?.user, data?.role, data?.session.id, data?.session.stepUpAt]).toEqual([
      { id: USER_ID, email: "ada@example.test" },
      "member",
      PARENT_ID,
      1_700_000_000_000,
    ]);
    expect([memory.codes.size, [...memory.children.values()]]).toEqual([0, [{ clientId: NOTES_ID, parentId: PARENT_ID }]]);
  });

  it("leaves the auth host's own admin flag out of the answer", async () => {
    const { notes, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const answered = await service.token(
      { ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect(answered.ok && "isAdmin" in answered.data.user).toBe(false);
  });

  it.each([
    ["a wrong verifier", { codeVerifier: "a".repeat(43) }],
    ["another redirect URI", { redirectUri: "https://notes.example.test/other" }],
  ])("refuses %s with invalid_grant and burns the code", async (_label, change) => {
    const { notes, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const good = { ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() };
    const failed = await service.token({ ...good, ...change }, CALL);
    const retried = await service.token(good, CALL);
    expect([failed, retried, memory.children.size]).toEqual([{ ok: false, error: "invalid_grant" }, { ok: false, error: "invalid_grant" }, 0]);
  });

  it("refuses a code issued to another client, spending it", async () => {
    const { books, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const answered = await service.token(
      { ...credentials(books), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect([answered, memory.codes.size]).toEqual([{ ok: false, error: "invalid_grant" }, 0]);
  });

  it("refuses an unknown or spent code", async () => {
    const { notes, service } = await setup();
    const answered = await service.token(
      { ...credentials(notes), code: "never-issued", codeVerifier: "a".repeat(43), redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect(answered).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("answers invalid_grant when the parent is gone by redemption, removing the child it wrote", async () => {
    const { notes, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    memory.state.parentLive = false;
    const answered = await service.token(
      { ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect([answered, memory.children.size]).toEqual([{ ok: false, error: "invalid_grant" }, 0]);
  });

  it("answers invalid_grant when the code's parent session resolves to a user other than the one it was issued to, removing the child", async () => {
    const { notes, memory, service } = await setup();
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const grant = memory.codes.get(code);
    if (grant !== undefined) memory.codes.set(code, { ...grant, userId: "01920000-0000-7000-8000-0000000000ff" });
    const answered = await service.token(
      { ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect([answered, memory.children.size]).toEqual([{ ok: false, error: "invalid_grant" }, 0]);
  });

  it.each([
    ["the parent row is gone", "reference", "invalid_grant"],
    ["the token hash is already held", "conflict", "invalid_request"],
    ["D1 is down", "unavailable", "unavailable"],
  ] as const)("maps a failed write where %s", async (_label, code, error) => {
    const { notes, memory, service } = await setup();
    const issued = await issuedCode(memory.codes, NOTES_ID);
    memory.state.createFailure = new AuthStoreError(code, "clientSessions.create");
    const answered = await service.token(
      { ...credentials(notes), code: issued.code, codeVerifier: issued.verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() },
      CALL,
    );
    expect(answered).toEqual({ ok: false, error });
  });

  it.each([
    ["a missing field", { code: "c0de", codeVerifier: "a".repeat(43), redirectUri: REDIRECT_URI }],
    ["a short token hash", { code: "c0de", codeVerifier: "a".repeat(43), redirectUri: REDIRECT_URI, tokenHash: new Uint8Array(31) }],
    ["a token hash as text", { code: "c0de", codeVerifier: "a".repeat(43), redirectUri: REDIRECT_URI, tokenHash: "A".repeat(43) }],
    ["an overlong code", { code: "c".repeat(257), codeVerifier: "a".repeat(43), redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() }],
  ])("refuses %s with invalid_request, leaving the code unspent", async (_label, input) => {
    const { notes, memory, service } = await setup();
    await issuedCode(memory.codes, NOTES_ID);
    expect([await service.token({ ...credentials(notes), ...input }, CALL), memory.codes.size]).toEqual([
      { ok: false, error: "invalid_request" },
      1,
    ]);
  });
});

describe("resolve and revoke", () => {
  async function signedInTo(context: Awaited<ReturnType<typeof setup>>) {
    const { notes, memory, service } = context;
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    const tokenHash = freshTokenHash();
    await service.token({ ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash }, CALL);
    return tokenHash;
  }

  it("resolves the child for the client that holds it", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const answered = await context.service.resolve({ ...credentials(context.notes), tokenHash }, CALL);
    expect(answered.ok && answered.data?.role).toBe("member");
  });

  it("resolves no session for a hash another client holds", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    expect(await context.service.resolve({ ...credentials(context.books), tokenHash }, CALL)).toEqual({ ok: true, data: null });
  });

  it("revokes only the client's own child, answering whether one went", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const byBooks = await context.service.revoke({ ...credentials(context.books), tokenHash }, CALL);
    const byNotes = await context.service.revoke({ ...credentials(context.notes), tokenHash }, CALL);
    const resolved = await context.service.resolve({ ...credentials(context.notes), tokenHash }, CALL);
    expect([byBooks, byNotes, resolved]).toEqual([
      { ok: true, data: { revoked: false } },
      { ok: true, data: { revoked: true } },
      { ok: true, data: null },
    ]);
  });

  it("revokes the parent of the client's child under scope parent, and every child of it, at the call's instant", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const sibling = freshTokenHash();
    context.memory.children.set(base64urlEncode(sibling), { clientId: BOOKS_ID, parentId: PARENT_ID });
    const answered = await context.service.revoke({ ...credentials(context.notes), tokenHash, scope: "parent" }, CALL);

    expect([answered, context.memory.children.size, context.memory.revokedParents]).toEqual([
      { ok: true, data: { revoked: true } },
      0,
      [{ parentId: PARENT_ID, at: 1_700_000_000_000 }],
    ]);
  });

  it("ends no parent through a child another client holds", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const answered = await context.service.revoke({ ...credentials(context.books), tokenHash, scope: "parent" }, CALL);

    expect([answered, context.memory.children.size, context.memory.revokedParents]).toEqual([{ ok: true, data: { revoked: false } }, 1, []]);
  });

  it("revokes the child alone under scope child, leaving its parent", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const answered = await context.service.revoke({ ...credentials(context.notes), tokenHash, scope: "child" }, CALL);

    expect([answered, context.memory.revokedParents]).toEqual([{ ok: true, data: { revoked: true } }, []]);
  });

  it("refuses an unknown scope with invalid_request, revoking nothing", async () => {
    const context = await setup();
    const tokenHash = await signedInTo(context);
    const answered = await context.service.revoke({ ...credentials(context.notes), tokenHash, scope: "user" }, CALL);

    expect([answered, context.memory.children.size]).toEqual([{ ok: false, error: "invalid_request" }, 1]);
  });

  it("refuses a call carrying no hash with invalid_request", async () => {
    const { notes, service } = await setup();
    expect(await service.resolve(credentials(notes), CALL)).toEqual({ ok: false, error: "invalid_request" });
  });
});

describe("deletions", () => {
  it("pages by cursor, saying whether a full page came back", async () => {
    const { notes, memory, service } = await setup();
    for (const seq of [1, 2, 3]) memory.tombstones.push({ seq, userId: `user-${seq}`, deletedAt: seq });
    const first = await service.deletions({ ...credentials(notes), after: 0, limit: 2 }, CALL);
    const second = await service.deletions({ ...credentials(notes), after: first.ok ? first.data.cursor : -1, limit: 2 }, CALL);
    const after = await service.deletions({ ...credentials(notes), after: 3 }, CALL);
    expect([first.ok && first.data.cursor, first.ok && first.data.more, first.ok && first.data.deletions.length]).toEqual([2, true, 2]);
    expect(second).toEqual({
      ok: true,
      data: { deletions: [{ seq: 3, userId: "user-3", deletedAt: 3 }], cursor: 3, more: false, oldest: 1, reset: false },
    });
    expect(after).toEqual({ ok: true, data: { deletions: [], cursor: 3, more: false, oldest: 1, reset: false } });
  });

  it("answers the oldest seq still held, so a cursor below a purged range can tell", async () => {
    const { notes, memory, service } = await setup();
    for (const seq of [5, 6]) memory.tombstones.push({ seq, userId: `user-${seq}`, deletedAt: seq });
    const behind = await service.deletions({ ...credentials(notes), after: 2 }, CALL);
    const empty = await setup();
    expect([
      behind.ok && behind.data.oldest,
      behind.ok && behind.data.cursor,
      await empty.service.deletions(credentials(empty.notes), CALL),
    ]).toEqual([5, 6, { ok: true, data: { deletions: [], cursor: 0, more: false, oldest: 0, reset: false } }]);
  });

  it.each([
    ["the instant its tombstone carries", { after: 6, afterDeletedAt: 6 }, false],
    ["another instant than its tombstone carries", { after: 6, afterDeletedAt: 9 }, true],
    ["no instant, as an app that has not upgraded sends it", { after: 6 }, false],
    ["the newest seq", { after: 7, afterDeletedAt: 7 }, false],
    ["a seq past the newest", { after: 8 }, true],
    ["the purged seq just below the oldest", { after: 4, afterDeletedAt: 4 }, false],
  ])("answers whether the feed continues a cursor naming %s", async (_label, cursor, reset) => {
    const { notes, memory, service } = await setup();
    for (const seq of [5, 6, 7]) memory.tombstones.push({ seq, userId: `user-${seq}`, deletedAt: seq });
    const answered = await service.deletions({ ...credentials(notes), ...cursor }, CALL);
    expect(answered.ok && answered.data.reset).toBe(reset);
  });

  it("answers a cursor over an emptied feed as reset, and a first pull over an empty one as not", async () => {
    const { notes, service } = await setup();
    const answers = [await service.deletions({ ...credentials(notes), after: 3 }, CALL), await service.deletions(credentials(notes), CALL)];
    expect(answers.map((answered) => answered.ok && [answered.data.reset, answered.data.oldest])).toEqual([
      [true, 0],
      [false, 0],
    ]);
  });

  it("reads from the start when no cursor is given", async () => {
    const { notes, memory, service } = await setup();
    memory.tombstones.push({ seq: 7, userId: "user-7", deletedAt: 7 });
    const answered = await service.deletions(credentials(notes), CALL);
    expect(answered.ok && answered.data.cursor).toBe(7);
  });

  it.each([[-1], [1.5], ["3"], [Number.MAX_SAFE_INTEGER + 1]])("refuses after=%p with invalid_request", async (after) => {
    const { notes, service } = await setup();
    expect(await service.deletions({ ...credentials(notes), after }, CALL)).toEqual({ ok: false, error: "invalid_request" });
  });
});

describe("userExists", () => {
  it("answers whether the account exists", async () => {
    const { notes, service } = await setup();
    const known = await service.userExists({ ...credentials(notes), userId: USER_ID }, CALL);
    const unknown = await service.userExists({ ...credentials(notes), userId: "01920000-0000-7000-8000-0000000000cc" }, CALL);
    expect([known, unknown]).toEqual([
      { ok: true, data: { exists: true } },
      { ok: true, data: { exists: false } },
    ]);
  });

  it("refuses a call with no user id", async () => {
    const { notes, service } = await setup();
    expect(await service.userExists(credentials(notes), CALL)).toEqual({ ok: false, error: "invalid_request" });
  });
});

describe("a store that fails once", () => {
  const down = async () => err(new AuthStoreError("unavailable", "store"));

  type Setup = Awaited<ReturnType<typeof setup>>;
  const redeem = async ({ notes, memory, service }: Setup) => {
    const { code, verifier } = await issuedCode(memory.codes, NOTES_ID);
    return service.token({ ...credentials(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: freshTokenHash() }, CALL);
  };

  it.each<[string, string, string, (context: Setup) => Promise<unknown>]>([
    ["token", "codes", "take", redeem],
    ["token", "clientSessions", "resolveForClient", redeem],
    [
      "token, its parent gone,",
      "clientSessions",
      "remove",
      (context) => {
        context.memory.state.parentLive = false;
        return redeem(context);
      },
    ],
    [
      "resolve",
      "clientSessions",
      "resolveForClient",
      ({ notes, service }) => service.resolve({ ...credentials(notes), tokenHash: freshTokenHash() }, CALL),
    ],
    [
      "revoke",
      "clientSessions",
      "remove",
      ({ notes, service }) => service.revoke({ ...credentials(notes), tokenHash: freshTokenHash(), scope: "child" }, CALL),
    ],
    [
      "revoke of the parent",
      "clientSessions",
      "removeParent",
      ({ notes, service }) => service.revoke({ ...credentials(notes), tokenHash: freshTokenHash(), scope: "parent" }, CALL),
    ],
    ["deletions", "tombstones", "listAfter", ({ notes, service }) => service.deletions({ ...credentials(notes), after: 0 }, CALL)],
    ["deletions", "tombstones", "locate", ({ notes, service }) => service.deletions({ ...credentials(notes), after: 0 }, CALL)],
    ["userExists", "users", "findById", ({ notes, service }) => service.userExists({ ...credentials(notes), userId: USER_ID }, CALL)],
  ])("answers unavailable from %s when %s.%s fails", async (_call, store, method, call) => {
    const context = await setup();
    Object.assign(context.memory.stores[store as keyof typeof context.memory.stores], { [method]: down });
    expect(await call(context)).toEqual({ ok: false, error: "unavailable" });
  });
});
