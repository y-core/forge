import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { MailBatchError, MailDeliveryError } from "./errors";
import type { MailBatchFailure, MailMessage, MailReceipt, MailSendOptions, MailTransport } from "./types";

/** Sends each `to` address its own copy, reporting failed copies by index, never address; an empty `to`, or any `cc` or `bcc`, is refused whole. @public */
export async function sendMailToEach(
  transport: MailTransport,
  message: MailMessage,
  options?: MailSendOptions,
): Promise<Result<MailReceipt[], MailBatchError | MailDeliveryError>> {
  if (message.to.length === 0) return err(new MailDeliveryError("invalid", transport.provider, { code: "no-recipient" }));
  if (message.cc?.length || message.bcc?.length) return err(new MailDeliveryError("invalid", transport.provider, { code: "batch-copies" }));
  const receipts: MailReceipt[] = [];
  const failures: MailBatchFailure[] = [];
  for (const [index, address] of message.to.entries()) {
    const sent = await transport.send({ ...message, to: [address] }, options);
    if (sent.ok) receipts.push(sent.data);
    else failures.push({ index, error: sent.error });
  }
  return failures.length === 0 ? ok(receipts) : err(new MailBatchError(failures, message.to.length));
}
