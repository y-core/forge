import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { MailDeliveryError } from "./errors";
import type { MailAddress, MailAttachment, MailLimits, MailMessage, MailProvider } from "./types";

/** The bounds every transport holds a message to, attachment bytes counted before encoding. @public */
export const MAIL_LIMITS: MailLimits = { maxRecipients: 50, maxAttachments: 32, maxAttachmentBytes: 16 * 1024 * 1024 };

// A CR or LF in a header-borne field would let it write a header of its own; a NUL is refused with them.
const LINE_BREAK = /[\r\n\0]/;
// One `@`, a non-empty local part and domain, and nothing a header parser would split on, control characters included.
// eslint-disable-next-line eslint/no-control-regex -- a control character is what the pattern refuses
const ADDRESS = /^[^\s\u0000-\u001F\u007F-\u009F@<>()",;:\\[\]]+@[^\s\u0000-\u001F\u007F-\u009F@<>()",;:\\[\]]+$/;
// MailChannels' `content_id` grammar (RFC 2392): printable ASCII without `<` or `>`, up to 255 characters.
const CONTENT_ID = /^[\x21-\x3B\x3D\x3F-\x7E]{1,255}$/;
const HEADER_NAME = /^(?:List-Unsubscribe|List-Unsubscribe-Post|X-[A-Za-z0-9-]+)$/i;

type ValidatedMessage = Result<MailMessage, MailDeliveryError>;

/** The display-free address of a mailbox. @internal */
export function readMailAddress(address: MailAddress): string {
  return typeof address === "string" ? address : address.email;
}

/** The display name of a mailbox, where it has one. @internal */
export function readMailName(address: MailAddress): string | undefined {
  return typeof address === "string" || address.name === "" ? undefined : address.name;
}

/** Checks a message against `limits` and the header-injection rules, answering it or an `invalid` error whose `code` names the reason. @internal */
export function validateMailMessage(message: MailMessage, provider: MailProvider, limits: MailLimits = MAIL_LIMITS): ValidatedMessage {
  const refuse = (code: string): ValidatedMessage => err(new MailDeliveryError("invalid", provider, { code }));

  if (message.from === undefined || !isValidAddress(message.from)) return refuse("from");
  if (message.replyTo !== undefined && !isValidAddress(message.replyTo)) return refuse("reply-to");

  const recipients = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])];
  if (message.to.length === 0) return refuse("no-recipient");
  if (recipients.length > limits.maxRecipients) return refuse("too-many-recipients");
  if (!recipients.every(isValidAddress)) return refuse("recipient");

  if (message.subject.trim() === "") return refuse("no-subject");
  if (LINE_BREAK.test(message.subject)) return refuse("subject");
  if (!message.text && !message.html) return refuse("no-content");

  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (!HEADER_NAME.test(name)) return refuse("header-not-allowed");
    if (LINE_BREAK.test(value)) return refuse("header");
  }

  const attachments = message.attachments ?? [];
  if (attachments.length > limits.maxAttachments) return refuse("too-many-attachments");
  let bytes = 0;
  for (const attachment of attachments) {
    if (!isValidAttachment(attachment)) return refuse("attachment");
    bytes += attachment.content.byteLength;
  }
  if (bytes > limits.maxAttachmentBytes) return refuse("attachments-too-large");

  return ok(message);
}

function isValidAddress(address: MailAddress): boolean {
  const email = readMailAddress(address);
  if (typeof email !== "string" || !ADDRESS.test(email)) return false;
  return typeof address === "string" || (typeof address.name === "string" && !LINE_BREAK.test(address.name));
}

function isValidAttachment(attachment: MailAttachment): boolean {
  if (attachment.filename.trim() === "" || LINE_BREAK.test(attachment.filename) || /[/\\"]/.test(attachment.filename)) return false;
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(attachment.type)) return false;
  if (attachment.contentId !== undefined && !CONTENT_ID.test(attachment.contentId)) return false;
  return attachment.content instanceof Uint8Array || attachment.content instanceof ArrayBuffer;
}
