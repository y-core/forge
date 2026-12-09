import type { KeyRing } from "../../crypto/keyring/types";
import { err, ok } from "../../result/result";
import type { AuthFactorKind, AuthStoreResult, FactorStore } from "../types";

/** Whether every stored `kind` secret is sealed under the ring's active key. @public */
export async function checkAuthKeysRetirable(factors: FactorStore, kind: AuthFactorKind, keys: KeyRing): Promise<AuthStoreResult<boolean>> {
  const held = await factors.countSecretsNotUnder(kind, keys.activeKeyId);
  return held.ok ? ok(held.data === 0) : err(held.error);
}
