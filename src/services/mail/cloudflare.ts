import { createLogger } from "../../logging/logger";
import { ok } from "../../result/result";
import { convertContentToBytes } from "./base64";
import { createMailDeadline, reportMailFailure } from "./deliver";
import { readMailAddress, readMailName, validateMailMessage } from "./message";
import type {
  CloudflareEmailAddress,
  CloudflareEmailMessage,
  CloudflareEmailTransportOptions,
  MailAddress,
  MailFailure,
  MailMessage,
  MailTransport,
  SendEmailBinding,
} from "./types";

const UNAVAILABLE_CODES = new Set(["E_RATE_LIMIT_EXCEEDED", "E_DAILY_LIMIT_EXCEEDED", "E_EMAIL_SENDING_NOT_READY"]);
const UNKNOWN_CODES = new Set(["E_INTERNAL_SERVER_ERROR", "E_DELIVERY_FAILED"]);
const REJECTED_CODE = /^E_(?:VALIDATION_ERROR|FIELD_MISSING|TOO_MANY_\w+|SENDER_\w+|RECIPIENT_\w+|HEADER\w*|CONTENT_TOO_LARGE|ACCOUNT_SUSPENDED)$/;
const BINDING_CODE = /^E_[A-Z0-9_]+$/;

type Settled = { kind: "sent"; messageId: string } | { kind: "thrown"; thrown: unknown } | { kind: "aborted" };

/** Builds the transport that sends each message through a Cloudflare Email Service `send_email` binding, mapping each `E_*` code to a `MailFailure`. @public */
export function createCloudflareEmailTransport(
  binding: SendEmailBinding,
  config: { readonly from: MailAddress },
  options: CloudflareEmailTransportOptions = {},
): MailTransport {
  const logger = options.logger ?? createLogger("services/mail");

  return {
    provider: "cloudflare",
    async send(message, sendOptions) {
      const resolved = { ...message, from: message.from ?? config.from };
      const validated = validateMailMessage(resolved, "cloudflare");
      if (!validated.ok) return reportMailFailure(logger, "cloudflare", "invalid", { code: validated.error.code });

      const callerSignal = sendOptions?.signal;
      callerSignal?.throwIfAborted();
      const { deadline, signal } = createMailDeadline(options.timeoutMs, callerSignal);

      // The binding takes no signal, so the send is raced against the deadline; a send that loses may still be delivered.
      const sending = settleSend(binding.send(createCloudflareEmailMessage(resolved)));
      const settled = await raceAbort(sending, signal);
      if (settled.kind === "sent") return ok({ provider: "cloudflare", messageId: settled.messageId });
      if (settled.kind === "aborted") {
        options.waitUntil?.(sending);
        if (callerSignal?.aborted) throw callerSignal.reason;
        return reportMailFailure(logger, "cloudflare", "unknown", { code: deadline.aborted ? "timeout" : null });
      }
      const { failure, code } = classifyCloudflareError(settled.thrown);
      return reportMailFailure(logger, "cloudflare", failure, { code }, settled.thrown);
    },
  };
}

/** The failure class and recorded code for what the binding threw; a code that is not an `E_*` constant is never recorded. @internal */
export function classifyCloudflareError(thrown: unknown): { failure: MailFailure; code: string | null } {
  const raw = thrown !== null && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  if (raw === undefined && thrown instanceof TypeError) return { failure: "invalid", code: "malformed" };
  const code = typeof raw === "string" && BINDING_CODE.test(raw) ? raw : null;
  if (code === null) return { failure: "unknown", code: null };
  if (UNAVAILABLE_CODES.has(code)) return { failure: "unavailable", code };
  if (UNKNOWN_CODES.has(code)) return { failure: "unknown", code };
  return { failure: REJECTED_CODE.test(code) ? "rejected" : "unknown", code };
}

/** The binding's message for a validated message with its sender resolved. @internal */
export function createCloudflareEmailMessage(message: MailMessage & { readonly from: MailAddress }): CloudflareEmailMessage {
  return {
    from: convertAddress(message.from),
    to: message.to.map(convertAddress),
    ...(message.cc?.length ? { cc: message.cc.map(convertAddress) } : {}),
    ...(message.bcc?.length ? { bcc: message.bcc.map(convertAddress) } : {}),
    ...(message.replyTo === undefined ? {} : { replyTo: convertAddress(message.replyTo) }),
    subject: message.subject,
    ...(message.text ? { text: message.text } : {}),
    ...(message.html ? { html: message.html } : {}),
    ...(message.headers !== undefined && Object.keys(message.headers).length > 0 ? { headers: { ...message.headers } } : {}),
    ...(message.attachments?.length
      ? {
          attachments: message.attachments.map((attachment) => ({
            content: convertContentToBytes(attachment.content),
            filename: attachment.filename,
            type: attachment.type,
            disposition: attachment.contentId === undefined ? ("attachment" as const) : ("inline" as const),
            ...(attachment.contentId === undefined ? {} : { contentId: attachment.contentId }),
          })),
        }
      : {}),
  };
}

function convertAddress(address: MailAddress): CloudflareEmailAddress {
  // The binding refuses an object address without a name, so a nameless one goes as a bare string.
  const name = readMailName(address);
  return name === undefined ? readMailAddress(address) : { email: readMailAddress(address), name };
}

function settleSend(sending: Promise<{ readonly messageId: string }>): Promise<Settled> {
  return sending.then(
    (result): Settled => ({ kind: "sent", messageId: result.messageId }),
    (thrown: unknown): Settled => ({ kind: "thrown", thrown }),
  );
}

async function raceAbort(settling: Promise<Settled>, signal: AbortSignal): Promise<Settled> {
  let onAbort = (): void => {};
  const aborted = new Promise<Settled>((resolve) => {
    onAbort = () => resolve({ kind: "aborted" });
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([settling, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
