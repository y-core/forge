import type { Logger } from "../../logging/types";
import type { AuthMessage } from "../types";

/** The plain-text copy of one auth mail. @public */
export interface AuthMailCopy {
  readonly subject: string;
  readonly text: string;
}

/** Options for `createMailAuthNotifier`. @public */
export interface MailAuthNotifierOptions {
  /** Replaces the subject and text forge writes; switch on `message.kind` and return `defaults` for a kind you keep. */
  readonly copy?: (message: AuthMessage, defaults: AuthMailCopy) => AuthMailCopy;
  /** Adds an html part, which is only ever yours: `auth` renders no markup. */
  readonly render?: (message: AuthMessage, copy: AuthMailCopy) => string;
  /** The IANA time zone expiry and notice times are written in; defaults to `UTC`. */
  readonly timeZone?: string;
  /** Receives one `auth.notify.failed` record per failed send. Defaults to `createLogger("auth/notify")`. */
  readonly logger?: Logger;
}
