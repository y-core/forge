import { err, ok } from "../../../result/result";
import { MailDeliveryError } from "../errors";
import { validateMailMessage } from "../message";
import type { MailMessage, MailResult } from "../types";
import { DEV_MAIL_FROM } from "./logging";
import type { RecordedMailOutcome, RecordingMailTransport } from "./types";

/** Builds a transport that records each message for a test, answering scripted outcomes and refusing what a real transport refuses. @public */
export function createRecordingMailTransport(options: { readonly from?: string } = {}): RecordingMailTransport {
  const from = options.from ?? DEV_MAIL_FROM;
  const sent: MailMessage[] = [];
  const attempts: MailMessage[] = [];
  const queued: RecordedMailOutcome[] = [];

  return {
    provider: "dev",
    sent,
    attempts,
    scriptOutcomes(...outcomes) {
      queued.push(...outcomes);
    },
    reset() {
      sent.length = 0;
      attempts.length = 0;
      queued.length = 0;
    },
    async send(message, sendOptions): Promise<MailResult> {
      sendOptions?.signal?.throwIfAborted();
      const resolved = { ...message, from: message.from ?? from };
      attempts.push(resolved);
      const validated = validateMailMessage(resolved, "dev");
      if (!validated.ok) return validated;
      const outcome = queued.shift() ?? "sent";
      if (outcome !== "sent") return err(new MailDeliveryError(outcome, "dev", { code: "scripted" }));
      sent.push(resolved);
      return ok({ provider: "dev", messageId: `recorded-${sent.length}` });
    },
  };
}
