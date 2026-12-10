import type { AppContext } from "../../../context/types";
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

/** Options for `createDevMailbox`. @public */
export interface DevMailboxOptions {
  /** How many messages the mailbox keeps, newest first; an integer of at least 1. Defaults to 50. */
  readonly capacity?: number;
  /** The clock a message's `sentAt` is read from, in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/** One message the dev mailbox kept: its recipients, subject and text, and when it was sent. @public */
export interface DevMailboxMessage {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string | null;
  /** When the send answered, as an ISO 8601 string. */
  readonly sentAt: string;
}

/** A bounded, in-memory record of the messages an armed dev build sent, for an integration suite to read. @public */
export interface DevMailbox {
  /** Wraps `inner`, recording each message it sends while the build is armed; unarmed, answers `inner` itself. */
  transport(inner: MailTransport): MailTransport;
  /** The kept messages, newest first, or those addressed to `address`, compared case-insensitively. */
  list(address?: string): readonly DevMailboxMessage[];
}

/** Options for `registerDevMailbox`. @public */
export interface DevMailboxRouteOptions<Bindings = Record<string, unknown>> {
  /** The secret a reader sends as `Authorization: Bearer <token>`, typically a declared dev secret; unset or empty, the route answers 404. */
  readonly token: (c: AppContext<Bindings>) => string | undefined;
  /** The path the mailbox answers `GET` on. Defaults to `/__dev/mail`. */
  readonly path?: string;
}
