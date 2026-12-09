import { createLogger } from "../../logging/logger";
import { err, ok } from "../../result/result";
import { summarizeAuthFailure } from "../errors";
import type { AuthFactorCaller } from "../factors/types";
import { normalizeEmail } from "../stores/email";
import type { AuthStoreResult, AuthUser } from "../types";
import type { AuthIssueOutcome } from "./types";
import type { AuthSignupFlow, AuthSignupOptions } from "./types";

/** Builds the signup flow. @public */
export function createSignupFlow(options: AuthSignupOptions): AuthSignupFlow {
  const logger = options.logger ?? createLogger("auth/flows");

  async function settled(work: Promise<AuthIssueOutcome>): Promise<AuthIssueOutcome> {
    const outcome = await work.catch((error: unknown) => {
      logger.error("auth.signup.issue.failed", { thrown: summarizeAuthFailure(error) });
      return "unavailable" as const;
    });
    await logger.flush();
    return outcome;
  }

  async function accountFor(email: string, at: number): Promise<AuthStoreResult<AuthUser>> {
    const emailKey = normalizeEmail(email);
    const found = await options.users.findByEmailKey(emailKey);
    if (!found.ok) return err(found.error);
    if (found.data) return ok(found.data);
    const created = await options.users.create({ email: email.trim(), emailKey }, at);
    if (created.ok || created.error.code !== "conflict") return created;
    const raced = await options.users.findByEmailKey(emailKey);
    if (!raced.ok) return err(raced.error);
    return raced.data ? ok(raced.data) : created;
  }

  async function issue(email: string, at: number, caller: AuthFactorCaller): Promise<AuthIssueOutcome> {
    const account = await accountFor(email, at);
    if (!account.ok) {
      logger.error("auth.signup.issue.failed", { thrown: summarizeAuthFailure(account.error) });
      return "unavailable";
    }
    const challenge = await options.factors.primary.createChallenge(account.data.id, at, caller);
    return challenge.ok ? "challenged" : "unavailable";
  }

  return {
    request(email, at, caller) {
      options.defer(settled(issue(email, at, caller)));
      return { kind: options.factors.primary.kind, expiresAt: at + options.factors.primary.challengeTtlMs };
    },
  };
}
