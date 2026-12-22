import { createLogger } from "../../logging/logger";
import { ok } from "../../result/result";
import { convertContentToBytes, encodeBase64 } from "./base64";
import { createMailDeadline, reportMailFailure } from "./deliver";
import { readMailAddress, readMailName, validateMailMessage } from "./message";
import type { MailAddress, MailChannelsConfig, MailChannelsTransportOptions, MailFetch, MailMessage, MailTransport } from "./types";

/** MailChannels' send endpoint, the default `apiUrl`. @public */
export const MAILCHANNELS_API_URL = "https://api.mailchannels.net/tx/v1/send";

const fetchGlobal: MailFetch = (input, init) => fetch(input, init);

/** Builds the transport that posts each message to MailChannels as one request, mapping each outcome to a `MailFailure` without reading the body. @public */
// warden-allow namespace-design-behaviour-suffix — `MailChannelsConfig` is validated data, not behavior knobs
export function createMailChannelsTransport(config: MailChannelsConfig, options: MailChannelsTransportOptions = {}): MailTransport {
  const send = options.fetch ?? fetchGlobal;
  const logger = options.logger ?? createLogger("services/mail");
  const apiUrl = config.apiUrl ?? MAILCHANNELS_API_URL;
  const sender: MailAddress = config.senderName ? { email: config.from, name: config.senderName } : config.from;

  return {
    provider: "mailchannels",
    async send(message, sendOptions) {
      const resolved = { ...message, from: message.from ?? sender };
      const validated = validateMailMessage(resolved, "mailchannels");
      if (!validated.ok) return reportMailFailure(logger, "mailchannels", "invalid", { code: validated.error.code });

      const callerSignal = sendOptions?.signal;
      callerSignal?.throwIfAborted();
      const { deadline, signal } = createMailDeadline(options.timeoutMs, callerSignal);

      let res: Response;
      try {
        res = await send(apiUrl, {
          method: "POST",
          redirect: "manual",
          signal,
          headers: { "content-type": "application/json", "x-api-key": config.apiKey },
          body: JSON.stringify(createMailChannelsPayload(resolved)),
        });
      } catch (thrown) {
        if (callerSignal?.aborted) throw thrown;
        return reportMailFailure(logger, "mailchannels", "unknown", { code: deadline.aborted ? "timeout" : null }, thrown);
      }
      // Released unread: a rejection's body echoes the addresses and content it refused (BOUNDARIES.md §4a).
      await res.body?.cancel().catch(() => {});

      if (res.ok) return ok({ provider: "mailchannels", messageId: null });
      const status = res.status;
      if (status === 429) {
        return reportMailFailure(logger, "mailchannels", "unavailable", { status, retryAfterMs: parseRetryAfter(res.headers.get("retry-after")) });
      }
      return reportMailFailure(logger, "mailchannels", status >= 400 && status < 500 ? "rejected" : "unknown", { status });
    },
  };
}

/** The MailChannels request body for a message already validated with its sender resolved. @internal */
export function createMailChannelsPayload(message: MailMessage & { readonly from: MailAddress }): Record<string, unknown> {
  const personalization: Record<string, unknown> = { to: message.to.map(convertAddress) };
  if (message.cc?.length) personalization.cc = message.cc.map(convertAddress);
  if (message.bcc?.length) personalization.bcc = message.bcc.map(convertAddress);

  const content: { type: string; value: string }[] = [];
  if (message.text) content.push({ type: "text/plain", value: message.text });
  if (message.html) content.push({ type: "text/html", value: message.html });

  const payload: Record<string, unknown> = {
    personalizations: [personalization],
    from: convertAddress(message.from),
    subject: message.subject,
    content,
  };
  if (message.replyTo !== undefined) payload.reply_to = convertAddress(message.replyTo);
  if (message.headers !== undefined && Object.keys(message.headers).length > 0) payload.headers = { ...message.headers };
  if (message.attachments?.length) {
    payload.attachments = message.attachments.map((attachment) => ({
      content: encodeBase64(convertContentToBytes(attachment.content)),
      filename: attachment.filename,
      type: attachment.type,
      ...(attachment.contentId === undefined ? {} : { content_id: attachment.contentId }),
    }));
  }
  return payload;
}

function convertAddress(address: MailAddress): { email: string; name?: string } {
  const name = readMailName(address);
  return name === undefined ? { email: readMailAddress(address) } : { email: readMailAddress(address), name };
}

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date; `null` when absent or unreadable. @internal */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null || value.trim() === "") return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
