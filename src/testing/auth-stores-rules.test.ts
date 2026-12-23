import { describe, expect, it } from "bun:test";

import { AuthStoreError } from "../auth/errors";
import type { FactorStore, IdentityLinkStore, NonceStore, UserStore } from "../auth/types";
import { err, ok } from "../result/result";
import type { AuthStoreConformanceFixture } from "./auth-stores";
import { issuerRules, storeRules } from "./auth-stores-rules";
import { openD1AuthStores } from "./auth-stores.fixture";

type Edit = readonly [from: string | RegExp, to: string];

describe("the conformance kit against a store that breaks one rule", () => {
  async function verdictOf(rule: string, fixture: AuthStoreConformanceFixture): Promise<"held" | "broken" | "errored"> {
    const { issuer } = fixture;
    const store = storeRules.find((one) => one.rule.startsWith(rule));
    const host = issuerRules.find((one) => one.rule.startsWith(rule));
    if (issuer === undefined || (store === undefined) === (host === undefined)) throw new Error(`no single rule starts with ${rule}`);
    try {
      await (store?.check(fixture) ?? host?.check({ fixture, issuer }));
      return "held";
    } catch (cause) {
      return cause instanceof Error && cause.message.includes("expect(") ? "broken" : "errored";
    } finally {
      await fixture.dispose();
    }
  }

  function replacing(...[from, to]: Edit): { readonly apply: (text: string) => string; readonly applied: () => number } {
    let applied = 0;
    return {
      apply: (text) =>
        text.replace(from, () => {
          applied += 1;
          return to;
        }),
      applied: () => applied,
    };
  }

  const plainIndex = (name: string): Edit => [`CREATE UNIQUE INDEX IF NOT EXISTS ${name} `, `CREATE INDEX IF NOT EXISTS ${name} `];
  const plainHash = (table: string): Edit => [
    new RegExp(`(?<=EXISTS ${table} \\([^;]*)token_hash BLOB PRIMARY KEY NOT NULL`),
    "token_hash BLOB NOT NULL",
  ];
  const uniqueKeys = [
    { key: "a new account's email key", edit: plainIndex("auth_users_email_key"), rule: "UserStore.create conflicts" },
    { key: "a changed email key", edit: plainIndex("auth_users_email_key"), rule: "UserStore.changeEmail conflicts" },
    { key: "a WebAuthn handle", edit: plainIndex("auth_users_webauthn_id"), rule: "UserStore.setWebAuthnIdIfAbsent conflicts" },
    { key: "a user's factor kind", edit: plainIndex("auth_factors_user_kind"), rule: "FactorStore.enroll conflicts" },
    { key: "a credential id", edit: plainIndex("auth_credentials_credential_id"), rule: "CredentialStore.create conflicts" },
    { key: "a provider and subject", edit: plainIndex("auth_identity_links_provider_subject"), rule: "IdentityLinkStore.link conflicts" },
    { key: "an access-token hash", edit: plainIndex("auth_access_tokens_token_hash"), rule: "AccessTokenStore.create conflicts" },
    { key: "a session hash", edit: plainHash("auth_sessions"), rule: "AuthSessionStore.create and rotate conflict" },
    { key: "a recovery code", edit: plainIndex("auth_recovery_codes_user_hash"), rule: "RecoveryCodeStore.stage conflicts" },
    { key: "a client slug", edit: plainIndex("auth_clients_slug"), rule: "AuthClientStore.create conflicts" },
    { key: "a client-session hash", edit: plainHash("auth_client_sessions"), rule: "AuthClientSessionStore.create conflicts" },
  ];

  for (const { key, edit, rule } of uniqueKeys)
    it(`fails where nothing keeps ${key} unique`, async () => {
      const sabotage = replacing(...edit);
      const fixture = await openD1AuthStores({ schema: sabotage.apply });
      expect([await verdictOf(rule, fixture), sabotage.applied()]).toEqual(["broken", 1]);
    });

  it("fails where a second factor of one kind is refused as an outage, which its callers read as one", async () => {
    const fixture = await openD1AuthStores();
    const { enroll } = fixture.stores.factors;
    const factors: FactorStore = {
      ...fixture.stores.factors,
      async enroll(input, at) {
        const outcome = await enroll(input, at);
        return outcome.ok || outcome.error.code !== "conflict" ? outcome : err(new AuthStoreError("unavailable", "factors.enroll"));
      },
    };
    expect(await verdictOf("FactorStore.enroll conflicts", { ...fixture, stores: { ...fixture.stores, factors } })).toBe("broken");
  });

  it("fails where a store looks for the key and then writes, so two concurrent writes both land", async () => {
    const accounts = await openD1AuthStores({ schema: replacing(...plainIndex("auth_users_email_key")).apply });
    const { users } = accounts.stores;
    const checkedUsers: UserStore = {
      ...users,
      async create(input, at) {
        const held = await users.findByEmailKey(input.emailKey);
        return held.ok && held.data !== null ? err(new AuthStoreError("conflict", "users.create")) : users.create(input, at);
      },
    };
    const identities = await openD1AuthStores({ schema: replacing(...plainIndex("auth_identity_links_provider_subject")).apply });
    const { identityLinks } = identities.stores;
    const checkedLinks: IdentityLinkStore = {
      ...identityLinks,
      async link(input, at) {
        const held = await identityLinks.find(input.provider, input.subject);
        return held.ok && held.data !== null ? err(new AuthStoreError("conflict", "identityLinks.link")) : identityLinks.link(input, at);
      },
    };
    expect([
      await verdictOf("UserStore.create conflicts", { ...accounts, stores: { ...accounts.stores, users: checkedUsers } }),
      await verdictOf("IdentityLinkStore.link conflicts", { ...identities, stores: { ...identities.stores, identityLinks: checkedLinks } }),
    ]).toEqual(["broken", "broken"]);
  });

  const LIFETIME = "ChallengeStore.peek and take answer null past the lifetime";

  for (const statement of ["SELECT value FROM auth_challenges", "DELETE FROM auth_challenges"])
    it(`fails where \`${statement}\` compares no expiry`, async () => {
      const always = replacing("expires_at > ?", "(expires_at > ? OR TRUE)");
      const fixture = await openD1AuthStores({ query: (query) => (query.startsWith(statement) ? always.apply(query) : query) });
      const verdict = await verdictOf(LIFETIME, fixture);
      expect([verdict, always.applied() > 0]).toEqual(["broken", true]);
    });

  it("fails where a nonce is forgotten before its lifetime ends, as one is that reads its seconds as milliseconds", async () => {
    const fixture = await openD1AuthStores();
    const consumed = new Map<string, number>();
    let aged = 0;
    const nonces: NonceStore = {
      markConsumed(key, ttlSeconds) {
        const now = Date.now() + aged;
        if ((consumed.get(key) ?? 0) > now) return Promise.resolve(ok(false));
        consumed.set(key, now + ttlSeconds);
        return Promise.resolve(ok(true));
      },
    };
    const ageEphemera = async (ms: number): Promise<void> => {
      aged += ms;
      await fixture.ageEphemera(ms);
    };
    expect(await verdictOf(LIFETIME, { ...fixture, ageEphemera, stores: { ...fixture.stores, nonces } })).toBe("broken");
  });
});
