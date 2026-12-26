import { describe, expect, it } from "bun:test";

import { ok } from "../../../result/result";
import { createD1Client } from "../../../storage/db/client";
import { convertUuidToBytes } from "../../../storage/db/uuid";
import { createFakeAuthD1 } from "../../../testing/auth-fakes";
import { captureLogs } from "../../../testing/logs";
import { importAuthKeyRing } from "../../keys/ring";
import type { AuthSessionStoreOptions } from "../../stores/types";
import { createAuthRequestServices } from "../../web/services";
import { createFakeAuthServicesResolver } from "../../web/web.fixture";
import { createFakeStoreClient, statementsOf } from "../stores/store-client.fixture";
import { createAuthBackChannelService } from "./back-channel";
import { AT, bindingService, CALL, credentials, createFakeBindingStores, PARENT_ID, registeredClient, USER_ID } from "./binding.fixture";

const NOTES_ID = "01920000-0000-7000-8000-000000000001";

async function setup() {
  const notes = await registeredClient(NOTES_ID, "notes");
  const disabled = await registeredClient("01920000-0000-7000-8000-000000000002", "old", AT);
  const memory = createFakeBindingStores([notes.client, disabled.client]);
  return { notes, disabled, memory, service: bindingService(memory.stores) };
}

describe("createAuthBackChannelService — client authentication", () => {
  it("admits the current secret", async () => {
    const { notes, service } = await setup();
    expect(await service.userExists({ ...credentials(notes), userId: USER_ID }, CALL)).toEqual({ ok: true, data: { exists: true } });
  });

  it("admits the previous secret while a rotation is deployed", async () => {
    const { notes, service } = await setup();
    expect(await service.userExists({ ...credentials(notes, notes.previousSecret), userId: USER_ID }, CALL)).toEqual({
      ok: true,
      data: { exists: true },
    });
  });

  it("refuses a wrong secret with invalid_client", async () => {
    const { notes, service } = await setup();
    const other = await registeredClient(NOTES_ID, "notes");
    expect(await service.userExists({ ...credentials(notes, other.secret), userId: USER_ID }, CALL)).toEqual({
      ok: false,
      error: "invalid_client",
    });
  });

  it.each([
    ["no input", undefined],
    ["no credentials", { userId: USER_ID }],
    ["an empty secret", { clientId: NOTES_ID, clientSecret: "", userId: USER_ID }],
    ["a secret that is not a string", { clientId: NOTES_ID, clientSecret: 7, userId: USER_ID }],
    ["a secret that is not base64url", { clientId: NOTES_ID, clientSecret: "!".repeat(43), userId: USER_ID }],
  ])("refuses %s with invalid_client", async (_label, input) => {
    const { service } = await setup();
    expect(await service.userExists(input, CALL)).toEqual({ ok: false, error: "invalid_client" });
  });

  it("refuses an unknown client and a disabled one as it refuses a wrong secret", async () => {
    const { disabled, notes, service } = await setup();
    const unknown = await service.userExists(
      { clientId: "01920000-0000-7000-8000-0000000000ff", clientSecret: notes.secret, userId: USER_ID },
      CALL,
    );
    const off = await service.userExists({ ...credentials(disabled), userId: USER_ID }, CALL);
    expect([unknown, off]).toEqual([
      { ok: false, error: "invalid_client" },
      { ok: false, error: "invalid_client" },
    ]);
  });

  it("refuses an unauthenticated call before reading its input", async () => {
    const { service } = await setup();
    expect(await service.userExists({ clientId: NOTES_ID, clientSecret: "x", userId: 7 }, CALL)).toEqual({ ok: false, error: "invalid_client" });
  });

  it("answers unavailable when the client cannot be read, logging the store failure by its kind", async () => {
    const logs = captureLogs();
    const notes = await registeredClient(NOTES_ID, "notes");
    const memory = createFakeBindingStores([notes.client]);
    memory.state.failClients = true;
    const answered = await bindingService(memory.stores, logs.logger).userExists({ ...credentials(notes), userId: USER_ID }, CALL);
    expect([answered, logs.records.map((record) => record.data)]).toEqual([
      { ok: false, error: "unavailable" },
      [{ code: "unavailable", operation: "clients.findById" }],
    ]);
  });

  it("answers server_error, never a throw, when a store throws, logging only the thrown value's type", async () => {
    const logs = captureLogs();
    const notes = await registeredClient(NOTES_ID, "notes");
    const memory = createFakeBindingStores([notes.client]);
    const service = bindingService({ ...memory.stores, users: { findById: () => Promise.reject(new TypeError("ada@example.com")) } }, logs.logger);
    const answered = await service.userExists({ ...credentials(notes), userId: USER_ID }, CALL);
    expect([answered, logs.records.map((record) => record.data)]).toEqual([
      { ok: false, error: "server_error" },
      [{ operation: "userExists", thrown: { type: "TypeError" } }],
    ]);
  });
});

describe("createAuthBackChannelService — the host's entrypoint", () => {
  it("is a service of the five calls and no fetch handler", () => {
    const service = createAuthBackChannelService({ db: () => ({}) as never, services: createFakeAuthServicesResolver() });
    expect(Object.keys(service).toSorted()).toEqual(["deletions", "resolve", "revoke", "token", "userExists"]);
  });
});

describe("createAuthBackChannelService — the injected clock", () => {
  const TOKEN_HASH = new Uint8Array(32);

  it("holds a code's expiry against Date.now and not `now`, which the redemption's child session is stamped with", async () => {
    const notes = await registeredClient(NOTES_ID, "notes");
    const clientRow = {
      id: convertUuidToBytes(NOTES_ID),
      slug: "notes",
      name: "notes",
      redirect_uris: JSON.stringify(notes.client.redirectUris),
      post_logout_uris: "[]",
      secret_hash: notes.client.secretHash,
      previous_secret_hash: null,
      disabled_at: null,
      access_policy: "invite",
      default_role: null,
      roles: "[]",
      created_at: AT,
      updated_at: AT,
    };
    const [client, db] = createFakeStoreClient((statement) => (statement.includes("FROM auth_clients") ? [clientRow] : []));
    const service = createAuthBackChannelService({ db: () => client, services: createFakeAuthServicesResolver(), now: () => 42 });
    const before = Date.now();

    await service.token(
      { ...credentials(notes), code: "c0de", codeVerifier: "a".repeat(43), redirectUri: "https://x.test/cb", tokenHash: TOKEN_HASH },
      CALL,
    );
    const take = db.calls.find((call) => call.sql.includes("DELETE FROM auth_challenges"));
    expect({ heldAgainstWallClock: (take?.params.at(-1) as number) >= before, heldAgainstNow: take?.params.includes(42) }).toEqual({
      heldAgainstWallClock: true,
      heldAgainstNow: false,
    });
  });
});

describe("createAuthBackChannelService — the parent is held to the host's session limits", () => {
  const MINUTE_MS = 60_000;
  const CHILD_ID = "01920000-0000-7000-8000-0000000000cc";
  const TOKEN_HASH = new Uint8Array(32).fill(7);
  const PARENT_TOUCH_SQL = "UPDATE auth_sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at <= ?";

  function hostServices(sessionOptions?: AuthSessionStoreOptions) {
    return createAuthRequestServices({
      auth: { ring: () => importAuthKeyRing(["d4536f2555836b0b1bdc536c56e6f7245a2e89dd20ff8df68ade3cf0e7f39a65"]) },
      db: () => createD1Client(createFakeAuthD1([]) as never),
      notifier: () => ({ send: () => Promise.resolve(ok()) }),
      defer: () => () => {},
      confirmUrl: (_c, token) => `https://auth.example.test/confirm?t=${token}`,
      unlockUrl: (_c, token) => `https://auth.example.test/auth/unlock?token=${token}`,
      ...(sessionOptions === undefined ? {} : { sessionOptions }),
    });
  }

  async function resolveIdleSince(lastSeenAt: number, sessionOptions?: AuthSessionStoreOptions) {
    const notes = await registeredClient(NOTES_ID, "notes");
    const clientRow = {
      id: convertUuidToBytes(NOTES_ID),
      slug: "notes",
      name: "notes",
      redirect_uris: JSON.stringify(notes.client.redirectUris),
      post_logout_uris: "[]",
      secret_hash: notes.client.secretHash,
      previous_secret_hash: notes.client.previousSecretHash,
      disabled_at: null,
      access_policy: "invite",
      default_role: null,
      roles: "[]",
      created_at: AT,
      updated_at: AT,
    };
    const childRow = {
      id: convertUuidToBytes(USER_ID),
      email: "ada@example.test",
      is_admin: 0,
      session_id: convertUuidToBytes(PARENT_ID),
      signed_in_at: AT - 60 * MINUTE_MS,
      expires_at: AT + 60 * MINUTE_MS,
      step_up_at: null,
      step_up_kind: null,
      last_seen_at: lastSeenAt,
      device: null,
      client_session_id: convertUuidToBytes(CHILD_ID),
      client_signed_in_at: AT - 60 * MINUTE_MS,
      client_last_seen_at: lastSeenAt,
      role: "member",
    };
    // Answers the child only while its parent was seen after the idle cutoff, the read's last bound parameter.
    const [client, db] = createFakeStoreClient((statement, params) => {
      if (statement.startsWith("SELECT * FROM auth_clients")) return [clientRow];
      if (statement.includes("FROM auth_client_sessions")) return (params.at(-1) as number) < lastSeenAt ? [childRow] : [];
      return [];
    });
    const service = createAuthBackChannelService({ db: () => client, services: hostServices(sessionOptions), now: () => AT });
    const answered = await service.resolve({ ...credentials(notes), tokenHash: TOKEN_HASH }, CALL);
    const resolveCall = db.calls.find((call) => call.sql.includes("FROM auth_client_sessions"));
    return { answered, cutoff: resolveCall?.params.at(-1), statements: statementsOf(db) };
  }

  it("refuses a child whose parent sat idle 31 minutes under the host's 30-minute limit, leaving the parent's last_seen_at unmoved", async () => {
    const { answered, cutoff, statements } = await resolveIdleSince(AT - 31 * MINUTE_MS, { idleTimeoutMs: 30 * MINUTE_MS });
    expect([answered, cutoff, statements.filter((statement) => statement.startsWith("UPDATE"))]).toEqual([
      { ok: true, data: null },
      AT - 30 * MINUTE_MS,
      [],
    ]);
  });

  it("resolves a child whose parent sat idle 29 minutes under the host's 30-minute limit, moving the parent's last_seen_at on", async () => {
    const { answered, statements } = await resolveIdleSince(AT - 29 * MINUTE_MS, { idleTimeoutMs: 30 * MINUTE_MS });
    expect([answered, statements.includes(PARENT_TOUCH_SQL)]).toEqual([
      {
        ok: true,
        data: {
          user: { id: USER_ID, email: "ada@example.test" },
          role: "member",
          session: {
            id: PARENT_ID,
            signedInAt: AT - 60 * MINUTE_MS,
            expiresAt: AT + 60 * MINUTE_MS,
            lastSeenAt: AT - 29 * MINUTE_MS,
            stepUpAt: null,
            stepUpKind: null,
            device: null,
          },
          clientSession: { id: CHILD_ID, signedInAt: AT - 60 * MINUTE_MS, lastSeenAt: AT - 29 * MINUTE_MS },
        },
      },
      true,
    ]);
  });

  it("holds the parent to the host's default 24-hour idle limit when the host sets none", async () => {
    const { cutoff } = await resolveIdleSince(AT - MINUTE_MS);
    expect(cutoff).toBe(AT - 24 * 60 * MINUTE_MS);
  });
});
