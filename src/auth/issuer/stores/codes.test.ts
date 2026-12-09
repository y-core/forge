import { describe, expect, it } from "bun:test";

import type { AuthCodeGrant } from "../types";
import { AUTH_CODE_TTL_SECONDS, deriveAuthCodeKey, createAuthCodeStore } from "./codes";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const GRANT: AuthCodeGrant = {
  clientId: "01920000-0000-7000-8000-000000000001",
  userId: "01920000-0000-7000-8000-000000000002",
  sessionId: "01920000-0000-7000-8000-000000000003",
  redirectUri: "https://app.example.test/auth/callback",
  codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
};

describe("createAuthCodeStore — put", () => {
  it("stores the grant as JSON under the code's SHA-256 after the `auth:code` prefix, expiring sixty seconds from now", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const before = Date.now();
    expect(await createAuthCodeStore(client).put("c0de", GRANT)).toEqual({ ok: true, data: undefined });
    const [key, value, expiresAt] = db.calls[0]?.params ?? [];
    expect([statementsOf(db)[0]?.startsWith("INSERT INTO auth_challenges"), key, value, AUTH_CODE_TTL_SECONDS]).toEqual([
      true,
      "auth:code||OAO0dgmipGQFRlmxSgzfupKDD7Ru5wwDozbVVUuaytQ",
      JSON.stringify(GRANT),
      60,
    ]);
    expect(expiresAt as number).toBeGreaterThanOrEqual(before + 60_000);
    expect(expiresAt as number).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthCodeStore(createFakeFailingStoreClient()).put("c0de", GRANT))).toEqual(["unavailable", "codes.put"]);
  });
});

describe("createAuthCodeStore — take", () => {
  it("reads and spends the code in the one statement, holding the row against the clock", async () => {
    const [client, db] = createFakeStoreClient(() => [{ value: JSON.stringify(GRANT) }]);
    expect(await createAuthCodeStore(client).take("c0de")).toEqual({ ok: true, data: GRANT });
    expect([statementsOf(db), db.calls[0]?.params[0]]).toEqual([
      ["DELETE FROM auth_challenges WHERE key = ? AND expires_at > ? RETURNING value"],
      await deriveAuthCodeKey("c0de"),
    ]);
  });

  it("answers `null` for a code the statement did not match — spent, expired or unknown alike", async () => {
    const [client] = createFakeStoreClient(() => []);
    expect(await createAuthCodeStore(client).take("c0de")).toEqual({ ok: true, data: null });
  });

  it("reports a value that will not parse as `unavailable`, rather than throwing", async () => {
    const [client] = createFakeStoreClient(() => [{ value: "{" }]);
    expect(storeFailureOf(await createAuthCodeStore(client).take("c0de"))).toEqual(["unavailable", "codes.take"]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthCodeStore(createFakeFailingStoreClient()).take("c0de"))).toEqual(["unavailable", "codes.take"]);
  });
});
