import { afterEach, beforeEach, describe, it } from "bun:test";

import type {
  AuthClientEventStore,
  AuthClientGrantStore,
  AuthClientInvitationStore,
  AuthClientSessionStore,
  AuthClientStore,
} from "../auth/issuer/types";
import type { AuthSessionStoreOptions } from "../auth/stores/types";
import type {
  AccessTokenStore,
  AdminUserStore,
  AuthSecurityEventStore,
  AuthSessionStore,
  ChallengeStore,
  CredentialStore,
  FactorStore,
  IdentityLinkStore,
  NonceStore,
  OtpStateStore,
  RecoveryCodeStore,
  UserStore,
} from "../auth/types";
import { issuerRules, storeRules } from "./auth-stores-rules";

/** Every embedded-mode auth store a conformance run holds to its rules, all over one backend. @public */
export interface AuthStoreConformanceStores {
  readonly users: UserStore;
  readonly adminUsers: AdminUserStore;
  readonly sessions: AuthSessionStore;
  readonly securityEvents: AuthSecurityEventStore;
  readonly factors: FactorStore;
  readonly credentials: CredentialStore;
  readonly recoveryCodes: RecoveryCodeStore;
  readonly accessTokens: AccessTokenStore;
  readonly identityLinks: IdentityLinkStore;
  readonly challenges: ChallengeStore;
  readonly nonces: NonceStore;
  readonly otpState: OtpStateStore;
}

/** The auth host's client, grant, invitation and child-session stores, over the backend the embedded stores share. @public */
export interface AuthIssuerConformanceStores {
  readonly clients: AuthClientStore;
  readonly clientGrants: AuthClientGrantStore;
  readonly clientInvitations: AuthClientInvitationStore;
  readonly clientEvents: AuthClientEventStore;
  readonly clientSessions: AuthClientSessionStore;
}

/** One empty backend and the stores over it, opened afresh for every conformance case. @public */
export interface AuthStoreConformanceFixture {
  readonly stores: AuthStoreConformanceStores;
  /** Required where `describeAuthStoreConformance` was given `issuer: true`. */
  readonly issuer?: AuthIssuerConformanceStores;
  /** The bounds `stores.sessions` and `issuer.clientSessions` were built with. */
  readonly sessionOptions: Required<AuthSessionStoreOptions>;
  /** While `true`, every write fails at the backend and every read still answers. */
  failWrites(failing: boolean): void;
  /** Makes a row outside the auth tables refer to the user, so a constraint refuses deleting them. */
  referenceUser(userId: string): Promise<void>;
  /** Moves every stored challenge and nonce `ms` nearer its expiry, as if that much time had passed. */
  ageEphemera(ms: number): Promise<void>;
  dispose(): Promise<void>;
}

/** Which rule sets `describeAuthStoreConformance` registers beyond the embedded stores'. @public */
export interface AuthStoreConformanceOptions {
  /** Also holds the auth host's stores to their rules; each fixture then carries `issuer`. */
  readonly issuer?: boolean;
}

/** Registers one `bun:test` case per auth store rule, each against a fixture `open` makes afresh. @public */
export function describeAuthStoreConformance(
  name: string,
  open: () => Promise<AuthStoreConformanceFixture>,
  options: AuthStoreConformanceOptions = {},
): void {
  describe(name, () => {
    let opened: AuthStoreConformanceFixture | null = null;
    const fixture = (): AuthStoreConformanceFixture => {
      if (opened === null) throw new Error("describeAuthStoreConformance: no fixture is open — `open` threw or has not resolved");
      return opened;
    };
    const issuerSubject = () => {
      const { issuer } = fixture();
      if (issuer === undefined) throw new Error("describeAuthStoreConformance: `issuer: true` needs a fixture carrying `issuer` stores");
      return { fixture: fixture(), issuer };
    };

    beforeEach(async () => {
      opened = await open();
    });
    afterEach(async () => {
      await opened?.dispose();
      opened = null;
    });

    for (const { rule, check } of storeRules) it(rule, () => check(fixture()));
    if (options.issuer === true) for (const { rule, check } of issuerRules) it(rule, () => check(issuerSubject()));
  });
}
