import type { MailBatchFailure, MailDeliveryErrorDetails, MailFailure, MailProvider, MailReceipt } from "./types";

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

/** Why one or more copies in `sendMailToEach` failed, or why it stopped on an abort; the copies below `attempted` not listed were sent, and `receipts` holds theirs. @public */
export class MailBatchError extends Error {
  readonly failures: readonly MailBatchFailure[];
  /** How many copies were attempted, in `to` order; fewer than `recipients` only when the caller aborted. */
  readonly attempted: number;
  /** How many copies the message held; the copies from index `attempted` on were never sent. */
  readonly recipients: number;
  /** The receipts of the copies that were sent, in `to` order. */
  readonly receipts: readonly MailReceipt[];

  constructor(failures: readonly MailBatchFailure[], attempted: number, recipients: number, receipts: readonly MailReceipt[]) {
    super(
      attempted < recipients
        ? `mail delivery stopped after ${attempted} of ${recipients} recipients, ${failures.length} failed`
        : `mail delivery failed for ${failures.length} of ${attempted} recipients`,
    );
    this.name = "MailBatchError";
    this.failures = failures;
    this.attempted = attempted;
    this.recipients = recipients;
    this.receipts = receipts;
  }
}
