import type { Logger } from "../../../logging/types";
import type { MailFailure, MailMessage, MailTransport } from "../types";

/** Options for `createLoggingMailTransport`. @public */
export interface LoggingMailTransportOptions {
  /** Receives one `mail.deliver` record per message. Defaults to `createLogger("services/mail/dev")`. */
  readonly logger?: Logger;
  /** The sender a message without `from` is given. Defaults to `mail@forge.invalid`. */
  readonly from?: string;
}

/** What a scripted send answers: `sent`, or a failure class. @public */
export type RecordedMailOutcome = "sent" | MailFailure;

/** A transport that keeps every message it is handed, for a test to assert on. @public */
export interface RecordingMailTransport extends MailTransport {
  /** Every message answered `sent`, in send order, with its sender resolved. */
  readonly sent: readonly MailMessage[];
  /** Every message the transport was handed, valid or not, in call order. */
  readonly attempts: readonly MailMessage[];
  /** Queues the outcomes of the next sends, one per call; a send with none queued answers `sent`. */
  scriptOutcomes(...outcomes: readonly RecordedMailOutcome[]): void;
  /** Empties `sent`, `attempts` and the queued outcomes. */
  reset(): void;
}
