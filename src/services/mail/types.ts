import type { Logger } from "../../logging/types";
import type { Result } from "../../result/types";
import type { MailDeliveryError } from "./errors";

/** A mailbox: a bare address, or an address with the display name a mail client shows for it. @public */
export type MailAddress = string | { readonly email: string; readonly name: string };

/** One file carried by a message, as bytes; a transport encodes it as its provider needs. An attachment with a `contentId` is inline. @public */
export interface MailAttachment {
  readonly filename: string;
  /** The MIME type, such as `application/pdf`. */
  readonly type: string;
  readonly content: Uint8Array | ArrayBuffer;
  /** Makes the attachment inline, referenced from the html as `cid:{contentId}`. */
  readonly contentId?: string;
}

/** One envelope, sent as written: every recipient in `to`, `cc` and `bcc` receives the same message in one delivery. @public */
export interface MailMessage {
  /** Overrides the sender the transport was built with. */
  readonly from?: MailAddress;
  readonly to: readonly MailAddress[];
  readonly cc?: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly replyTo?: MailAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly attachments?: readonly MailAttachment[];
  /** Extra headers; only `List-Unsubscribe`, `List-Unsubscribe-Post` and `X-*` names are accepted. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Why a send failed: `invalid` (forge refused it), `rejected` (provider refused it), `unavailable` (retry later) or `unknown` (may have been sent). @public */
export type MailFailure = "invalid" | "rejected" | "unavailable" | "unknown";

/** The provider a transport delivers through; `dev` is a stand-in from `@y-core/forge/services/mail/dev`. @public */
export type MailProvider = "cloudflare" | "mailchannels" | "dev";

/** What a successful send answers: the provider, and its message id where it gives one. @public */
export interface MailReceipt {
  readonly provider: MailProvider;
  readonly messageId: string | null;
}

/** What a send answers. @public */
export type MailResult = Result<MailReceipt, MailDeliveryError>;

/** Per-send options. An aborted `signal` makes the send reject rather than answer. @public */
export interface MailSendOptions {
  readonly signal?: AbortSignal;
}

/** Delivers a message through one provider, answering a `Result` rather than throwing. @public */
export interface MailTransport {
  readonly provider: MailProvider;
  send(message: MailMessage, options?: MailSendOptions): Promise<MailResult>;
}

/** The bounds a message is checked against before any provider sees it. @public */
export interface MailLimits {
  readonly maxRecipients: number;
  readonly maxAttachments: number;
  /** The combined size of every attachment, in bytes, before encoding. */
  readonly maxAttachmentBytes: number;
}

/** The fetch an HTTP transport posts through, injectable so a test captures the request. @public */
export type MailFetch = (input: string, init: RequestInit) => Promise<Response>;

/** The MailChannels settings a transport sends with; `createMailChannelsConfigSchema` validates them from the environment. @public */
export interface MailChannelsConfig {
  readonly apiKey: string;
  /** Defaults to MailChannels' `tx/v1/send` endpoint. */
  readonly apiUrl?: string;
  /** The default sender's address. */
  readonly from: string;
  /** The default sender's display name. */
  readonly senderName?: string;
}

/** Options for an HTTP transport. @public */
export interface MailChannelsTransportOptions {
  readonly fetch?: MailFetch;
  /** Receives one `mail.send.failed` record per failure. Defaults to `createLogger("services/mail")`. */
  readonly logger?: Logger;
  /** The transport's own deadline, in milliseconds; defaults to 10 000. */
  readonly timeoutMs?: number;
}

/** Details a `MailDeliveryError` carries beside its failure class. @public */
export interface MailDeliveryErrorDetails {
  /** The provider's HTTP status, where one arrived. */
  readonly status?: number | null;
  /** A machine-readable reason: forge's own for `invalid`, the binding's `E_*` code for `cloudflare`, `timeout` for a transport's deadline, `aborted` for a `sendMailToEach` copy the caller's abort cut short, `scripted` from `dev`, else `null`. */
  readonly code?: string | null;
  /** How long the provider asked the caller to wait, from `Retry-After`. */
  readonly retryAfterMs?: number | null;
}

/** One recipient's failure in `sendMailToEach`, named by its index in `to`, never by its address. @public */
export interface MailBatchFailure {
  readonly index: number;
  readonly error: MailDeliveryError;
}

/** The settings `createMailChannelsConfigSchema` validates; the sender's display name is the app's to set in code. @public */
export interface MailChannelsEnvConfig {
  readonly apiKey: string;
  readonly apiUrl: string;
  readonly from: string;
}

/** The Cloudflare Email Service `send_email` binding, typed structurally so no workers-types dependency is needed. @public */
export interface SendEmailBinding {
  send(message: CloudflareEmailMessage): Promise<{ readonly messageId: string }>;
}

/** An address as the binding takes it: a bare string, or an object whose `name` is non-empty. @public */
export type CloudflareEmailAddress = string | { readonly email: string; readonly name: string };

/** The structured message the binding's `send()` takes. @public */
export interface CloudflareEmailMessage {
  readonly from: CloudflareEmailAddress;
  readonly to: readonly CloudflareEmailAddress[];
  readonly cc?: readonly CloudflareEmailAddress[];
  readonly bcc?: readonly CloudflareEmailAddress[];
  readonly replyTo?: CloudflareEmailAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly attachments?: readonly {
    readonly content: Uint8Array;
    readonly filename: string;
    readonly type: string;
    readonly disposition: "attachment" | "inline";
    readonly contentId?: string;
  }[];
}

/** Options for `createCloudflareEmailTransport`. @public */
export interface CloudflareEmailTransportOptions {
  /** Receives one `mail.send.failed` record per failure. Defaults to `createLogger("services/mail")`. */
  readonly logger?: Logger;
  /** The transport's own deadline, in milliseconds; defaults to 10 000. */
  readonly timeoutMs?: number;
  /** Keeps a send the deadline or the caller's abort cut short alive — pass `ctx.waitUntil.bind(ctx)`; the promise never rejects. */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
}
