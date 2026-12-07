import { describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { err, ok } from "../../result/result";
import { AuthStoreError } from "../errors";
import type { AuthFactorKind, AuthStoreResult, FactorStore } from "../types";
import { checkAuthKeysRetirable } from "./retirement";

const ACTIVE = "AAAAAAAA";

/** The ring the predicate takes, so no caller can name a key the deployment is not sealing under. */
const RING: KeyRing = { activeKeyId: ACTIVE, keys: {} };

function factorsHolding(held: AuthStoreResult<number>, asked: { kind?: AuthFactorKind; kid?: string } = {}): FactorStore {
  return {
    countSecretsNotUnder: (kind: AuthFactorKind, kid: string) => {
      asked.kind = kind;
      asked.kid = kid;
      return Promise.resolve(held);
    },
  } as unknown as FactorStore;
}

describe("checkAuthKeysRetirable", () => {
  it("is true exactly when nothing is left under any other key", async () => {
    expect(await checkAuthKeysRetirable(factorsHolding(ok(0)), "totp-app", RING)).toEqual({ ok: true, data: true });
    expect(await checkAuthKeysRetirable(factorsHolding(ok(1)), "totp-app", RING)).toEqual({ ok: true, data: false });
    expect(await checkAuthKeysRetirable(factorsHolding(ok(2_000)), "totp-app", RING)).toEqual({ ok: true, data: false });
  });

  it("asks about the kind and the active key it was given, and nothing else", async () => {
    const asked: { kind?: AuthFactorKind; kid?: string } = {};
    await checkAuthKeysRetirable(factorsHolding(ok(0), asked), "totp-app", RING);
    expect(asked).toEqual({ kind: "totp-app", kid: ACTIVE });
  });

  // A store outage is not an answer: reading it as "safe to drop" would retire a key on a failed read.
  it("carries a store failure rather than answering either way", async () => {
    const outage = new AuthStoreError("unavailable", "factors.countSecretsNotUnder");
    expect(await checkAuthKeysRetirable(factorsHolding(err(outage)), "totp-app", RING)).toEqual({ ok: false, error: outage });
  });
});
