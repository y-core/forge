import { createLogger } from "../../../logging/logger";
import type { Logger } from "../../../logging/types";
import { isDevBuildArmed, whenArmed } from "../../../relax/armed";
import { ok } from "../../../result/result";
import { reportMailFailure } from "../deliver";
import { readMailAddress, validateMailMessage } from "../message";
import type { MailMessage, MailResult, MailTransport } from "../types";
import type { LoggingMailTransportOptions } from "./types";

/** The sender a dev transport gives a message without `from`. @internal */
export const DEV_MAIL_FROM = "mail@forge.invalid";

/** Builds the dev transport that logs each message: the whole message when armed, only its recipient count and size when not, and flushes before `send` answers. @public */
export function createLoggingMailTransport(options: LoggingMailTransportOptions = {}): MailTransport {
  return createLoggingMailTransportWith(options, isDevBuildArmed);
}

/** `createLoggingMailTransport` with the arming check passed in. @internal */
export function createLoggingMailTransportWith(options: LoggingMailTransportOptions, isArmed: () => boolean): MailTransport {
  const logger = options.logger ?? createLogger("services/mail/dev");
  const from = options.from ?? DEV_MAIL_FROM;
  const write = whenArmed(
    isArmed,
    (message: MailMessage) => logRevealing(logger, message),
    (message: MailMessage) => logSize(logger, message),
  );

  return {
    provider: "dev",
    async send(message, sendOptions): Promise<MailResult> {
      sendOptions?.signal?.throwIfAborted();
      const validated = validateMailMessage({ ...message, from: message.from ?? from }, "dev");
      if (!validated.ok) return reportMailFailure(logger, "dev", "invalid", { code: validated.error.code });
      write(validated.data);
      await logger.flush();
      return ok({ provider: "dev", messageId: null });
    },
  };
}

function logRevealing(logger: Logger, message: MailMessage): void {
  logger.info("mail.deliver", {
    to: message.to.map(readMailAddress),
    ...(message.cc?.length ? { cc: message.cc.map(readMailAddress) } : {}),
    ...(message.bcc?.length ? { bcc: message.bcc.map(readMailAddress) } : {}),
    subject: message.subject,
    ...(message.text === undefined ? {} : { text: message.text }),
    ...(message.html === undefined ? {} : { html: message.html }),
    attachments: (message.attachments ?? []).map((attachment) => attachment.filename),
  });
}

function logSize(logger: Logger, message: MailMessage): void {
  const recipients = message.to.length + (message.cc?.length ?? 0) + (message.bcc?.length ?? 0);
  logger.info("mail.deliver", { recipients, bytes: measureMailBytes(message) });
}

/** The UTF-8 size of a message's text and html plus the bytes of its attachments. @internal */
export function measureMailBytes(message: MailMessage): number {
  const encoder = new TextEncoder();
  const textBytes = encoder.encode(message.text ?? "").byteLength + encoder.encode(message.html ?? "").byteLength;
  return (message.attachments ?? []).reduce((sum, attachment) => sum + attachment.content.byteLength, textBytes);
}
