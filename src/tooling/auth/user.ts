import { hashRecoveryCode } from "../../auth/factors/recovery-code";
import { decodeWrittenTotpSecret, deriveRecoveryCodesFromSecret } from "../../auth/factors/recovery-code-derivation";
import { sealTotpSecret } from "../../auth/factors/totp-secret";
import { normalizeEmail } from "../../auth/stores/email";
import { createFactorStore } from "../../auth/stores/factors";
import { createRecoveryCodeStore } from "../../auth/stores/recovery-codes";
import { createUserStore } from "../../auth/stores/users";
import type { AuthStoreResult } from "../../auth/types";
import { createAuthSignupSchema } from "../../auth/web/schemas";
import { v } from "../../validation/validation";
import { CliError } from "../cli/errors";
import { describeDbLocation } from "../db/context";
import type { DbRunContext } from "../db/types";
import { describeStoreFailure } from "./client";
import { openAuthHostDb } from "./d1";
import { loadTestsAuthKeyRing } from "./ring";
import type { UserRegistration, UserReport } from "./types";

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function readStored<T>(outcome: AuthStoreResult<T>, what: string, run: DbRunContext): T {
  if (!outcome.ok) throw new CliError("external", `${what} on ${describeDbLocation(run)} failed: ${describeStoreFailure(outcome.error)}`);
  return outcome.data;
}

function decodeTotpSecret(secret: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = decodeWrittenTotpSecret(secret);
  } catch {
    return refuse("the authenticator secret piped in is not base32");
  }
  return bytes.byteLength === 0 ? refuse("the authenticator secret piped in is empty") : bytes;
}

async function hashDerivedRecoveryCodes(
  totp: Uint8Array<ArrayBuffer>,
  email: string,
): Promise<[Uint8Array<ArrayBuffer>, ...Uint8Array<ArrayBuffer>[]]> {
  const [first, ...rest] = await Promise.all((await deriveRecoveryCodesFromSecret(totp)).map(hashRecoveryCode));
  if (first === undefined) throw new CliError("external", `deriving ${email}'s recovery codes gave none`);
  return [first, ...rest];
}

/** Creates a verified account on the tests state, an admin when asked, with a confirmed authenticator app sealed under the fixtures' auth root and a confirmed recovery-code set derived from it when given a secret. @internal */
export async function addTestsUser(run: DbRunContext, registration: UserRegistration): Promise<UserReport> {
  const parsed = v.safeParse(createAuthSignupSchema(), { email: registration.email });
  if (!parsed.success) refuse(`${JSON.stringify(registration.email)} is not an email address an account can hold`);
  const { email } = parsed.output;
  const totp = registration.totpSecret === undefined ? null : decodeTotpSecret(registration.totpSecret);
  const hashes = totp === null ? null : await hashDerivedRecoveryCodes(totp, email);
  const ring = totp === null ? null : await loadTestsAuthKeyRing(run.home.configPath, registration.secretsModule);
  const db = await openAuthHostDb(run);
  const at = run.io.now().getTime();
  const users = createUserStore(db);
  const emailKey = normalizeEmail(email);
  if (readStored(await users.findByEmailKey(emailKey), `reading ${email}`, run) !== null) {
    refuse(`${describeDbLocation(run)} already holds an account for ${email}`);
  }
  const user = readStored(await users.create({ email, emailKey, emailVerifiedAt: at, isAdmin: registration.admin }, at), `creating ${email}`, run);
  if (totp !== null && ring !== null && hashes !== null) {
    const factors = createFactorStore(db);
    const secret = await sealTotpSecret(ring, user.id, totp);
    readStored(
      await factors.enroll({ userId: user.id, kind: "totp-app", secret, confirmedAt: at }, at),
      `enrolling ${email}'s authenticator app`,
      run,
    );
    const factor = readStored(
      await factors.enroll({ userId: user.id, kind: "recovery-code", confirmedAt: null }, at),
      `enrolling ${email}'s recovery codes`,
      run,
    );
    const codeStore = createRecoveryCodeStore(db);
    readStored(await codeStore.stage(user.id, hashes, at), `staging ${email}'s recovery codes`, run);
    const committed = readStored(
      await codeStore.commit(user.id, factor.id, hashes[0], at, { sessionTokenHash: null }),
      `confirming ${email}'s recovery codes`,
      run,
    );
    if (!committed) throw new CliError("external", `confirming ${email}'s recovery codes on ${describeDbLocation(run)} wrote nothing`);
  }
  return { id: user.id, email, admin: registration.admin, totp: totp !== null };
}
