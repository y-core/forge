import { createLogger } from "../../logging/logger";
import { err, ok } from "../../result/result";
import type { MailTransport } from "../../services/mail/types";
import { AuthStoreError } from "../errors";
import type { AuthNotifier } from "../types";
import { createAuthTimeFormatter, renderAuthMailCopy } from "./copy";
import type { MailAuthNotifierOptions } from "./types";

/** Builds the `AuthNotifier` that mails each code, link and notice through `transport` as plain text, plus the html `render` returns, flushing its logger before a failure answers. @public */
export function createMailAuthNotifier(transport: MailTransport, options: MailAuthNotifierOptions = {}): AuthNotifier {
  const formatTime = createAuthTimeFormatter(options.timeZone ?? "UTC");
  const logger = options.logger ?? createLogger("auth/notify");

  return {
    async send(message, signal) {
      const defaults = renderAuthMailCopy(message, formatTime);
      const copy = options.copy ? options.copy(message, defaults) : defaults;
      const html = options.render?.(message, copy);
      const sent = await transport.send({ to: [message.to], ...copy, ...(html === undefined ? {} : { html }) }, { signal });
      if (sent.ok) return ok();
      logger.error("auth.notify.failed", { kind: message.kind, failure: sent.error.failure });
      await logger.flush();
      return err(new AuthStoreError("unavailable", "notifier.send", { cause: sent.error }));
    },
  };
}
