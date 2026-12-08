import { createLogger } from "../../logging/logger";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { summarizeAuthFailure } from "../errors";
import type { AuthFactorCaller, AuthFactorService } from "../factors/types";
import { normalizeEmail } from "../stores/email";
import type { AuthFactorKind, AuthUser } from "../types";
import { issueAuthDecoy, verifyAuthDecoy } from "./decoy";
import type { AuthDecoyStores, AuthIssueOutcome } from "./types";
import type { AuthSigninFlow, AuthSigninNotice, AuthSigninOptions, AuthSigninReason } from "./types";

/** Folds an operator's refusal to the one a visitor may see. @public */
export function redactSigninReason(reason: AuthSigninReason): AuthSigninNotice {
  if (reason === "unavailable") return "unavailable";
  if (reason === "unusable") return "unusable";
  if (reason === "locked" || reason === "lock-started") return "locked";
  if (reason === "too-many-attempts" || reason === "too-soon") return "throttled";
  return "unrecognized";
}

// A known-but-throttled address answering `too-many-attempts` where an unknown one answers
// `unrecognized` is an enumeration oracle; `stepUp` keeps the true reason, being already identified.
function redactMembership(reason: AuthSigninReason): AuthSigninReason {
  const tells = reason === "too-many-attempts" || reason === "too-soon" || reason === "locked" || reason === "lock-started";
  return tells ? "unrecognized" : reason;
}

/** Builds the signin flow. It produces no `Response` and touches no `Session` — `auth/web` owns both. @public */
export function createSigninFlow(options: AuthSigninOptions): AuthSigninFlow {
  const decoy: AuthDecoyStores = { keys: options.keys, state: options.state };
  const logger = options.logger ?? createLogger("auth/flows");

  // The flush is inside the deferred promise, so `defer` keeps the context alive until the failure's log write lands.
  async function settled(work: Promise<AuthIssueOutcome>): Promise<AuthIssueOutcome> {
    const outcome = await work.catch((error: unknown) => {
      logger.error("auth.signin.issue.failed", { thrown: summarizeAuthFailure(error) });
      return "unavailable" as const;
    });
    await logger.flush();
    return outcome;
  }

  async function issue(email: string, at: number, caller: AuthFactorCaller): Promise<AuthIssueOutcome> {
    const found = await options.users.findByEmailKey(normalizeEmail(email));
    if (!found.ok) {
      logger.error("auth.signin.issue.failed", { thrown: summarizeAuthFailure(found.error) });
      return "unavailable";
    }
    if (!found.data) return issueAuthDecoy(decoy, at);
    const challenge = await options.factors.primary.createChallenge(found.data.id, at, caller);
    return challenge.ok ? "challenged" : "unavailable";
  }

  async function loadActive(userId: string): Promise<Result<AuthUser, AuthSigninReason>> {
    const found = await options.users.findById(userId);
    if (!found.ok) return err("unavailable");
    if (!found.data) return err("unrecognized");
    if (found.data.deactivatedAt !== null) return err("deactivated");
    return ok(found.data);
  }

  // The primary factor steps up only a user whose resolution owes no second one: offered to anyone
  // else, a mailbox would be enough to pass the factor that exists to be more than a mailbox.
  async function stepUpService(user: AuthUser, kind: AuthFactorKind): Promise<Result<AuthFactorService, AuthSigninReason>> {
    if (kind !== options.factors.primary.kind) {
      const second = options.factors.find(kind);
      return second ? ok(second) : err("not-enrolled");
    }
    const resolution = await options.factors.resolve(user.id);
    if (!resolution.ok) return err("unavailable");
    return resolution.data.status === "satisfied" ? ok(options.factors.primary) : err("not-enrolled");
  }

  return {
    request(email, at, caller) {
      // Nothing about the address is read before this returns, and both branches hand one promise to
      // the same deferral, so a registered address and an unknown one differ in neither shape nor time.
      options.defer(settled(issue(email, at, caller)));
      return { kind: options.factors.primary.kind, expiresAt: at + options.factors.primary.challengeTtlMs };
    },

    async complete(email, presented, at, caller) {
      const found = await options.users.findByEmailKey(normalizeEmail(email));
      if (!found.ok) return err("unavailable");
      const user = found.data;
      // Both refusals below cost what verifying a real code costs. Returning here on the lookup
      // alone bins an address list by latency, which is the enumeration `request` already refuses.
      if (!user || user.deactivatedAt !== null) {
        await verifyAuthDecoy(decoy, at);
        return err(user ? "deactivated" : "unrecognized");
      }

      const verified = await options.factors.primary.verifyChallenge(user.id, presented, at, caller);
      if (!verified.ok) return err(redactMembership(verified.error));

      let signedIn = user;
      if (user.emailVerifiedAt === null) {
        const marked = await options.users.markEmailVerified(user.id, at);
        if (!marked.ok) return err("unavailable");
        signedIn = { ...user, emailVerifiedAt: at, updatedAt: at };
      }

      const resolution = await options.factors.resolve(user.id);
      if (!resolution.ok) return err("unavailable");
      const { guessed } = verified.data;
      return ok({ user: signedIn, kind: options.factors.primary.kind, resolution: resolution.data, ...(guessed === undefined ? {} : { guessed }) });
    },

    async requestStepUp(userId, kind, at, caller) {
      const active = await loadActive(userId);
      if (!active.ok) return err(active.error);
      const service = await stepUpService(active.data, kind);
      if (!service.ok) return err(service.error);
      const challenge = await service.data.createChallenge(userId, at, caller);
      return challenge.ok ? ok({ kind, expiresAt: challenge.data.expiresAt }) : err(challenge.error);
    },

    async stepUp(userId, kind, presented, at, caller) {
      const active = await loadActive(userId);
      if (!active.ok) return err(active.error);
      const service = await stepUpService(active.data, kind);
      if (!service.ok) return err(service.error);
      return service.data.verifyChallenge(userId, presented, at, caller);
    },
  };
}
