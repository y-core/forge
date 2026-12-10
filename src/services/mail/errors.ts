import type { MailBatchFailure, MailDeliveryErrorDetails, MailFailure, MailProvider } from "./types";

const FAILURE_MESSAGES: Record<MailFailure, string> = {
  invalid: "mail refused before sending: the message is invalid",
  rejected: "mail delivery failed: the provider rejected the message",
  unavailable: "mail delivery failed: the provider is unavailable for now",
  unknown: "mail delivery failed: the outcome is unknown",
};

/** Why a send failed, with a fixed message per failure class that never holds provider text, an address or content. @public */
export class MailDeliveryError extends Error {
  readonly failure: MailFailure;
  readonly provider: MailProvider;
  readonly status: number | null;
  readonly code: string | null;
  readonly retryAfterMs: number | null;

  constructor(failure: MailFailure, provider: MailProvider, details: MailDeliveryErrorDetails = {}) {
    super(FAILURE_MESSAGES[failure]);
    this.name = "MailDeliveryError";
    this.failure = failure;
    this.provider = provider;
    this.status = details.status ?? null;
    this.code = details.code ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
  }
}

/** Why one or more copies in `sendMailToEach` failed; the copies not listed were sent. @public */
export class MailBatchError extends Error {
  readonly failures: readonly MailBatchFailure[];
  /** How many copies were attempted. */
  readonly attempted: number;

  constructor(failures: readonly MailBatchFailure[], attempted: number) {
    super(`mail delivery failed for ${failures.length} of ${attempted} recipients`);
    this.name = "MailBatchError";
    this.failures = failures;
    this.attempted = attempted;
  }
}
