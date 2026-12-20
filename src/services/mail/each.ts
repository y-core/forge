import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { MailBatchError, MailDeliveryError } from "./errors";
import type { MailBatchFailure, MailMessage, MailReceipt, MailResult, MailSendOptions, MailTransport } from "./types";

/** Sends each `to` address its own copy; an abort after the first copy answers a `MailBatchError` holding the receipts sent so far. @public */
export async function sendMailToEach(
  transport: MailTransport,
  message: MailMessage,
  options?: MailSendOptions,
): Promise<Result<MailReceipt[], MailBatchError | MailDeliveryError>> {
  if (message.to.length === 0) return err(new MailDeliveryError("invalid", transport.provider, { code: "no-recipient" }));
  if (message.cc?.length || message.bcc?.length) return err(new MailDeliveryError("invalid", transport.provider, { code: "batch-copies" }));
  const signal = options?.signal;
  signal?.throwIfAborted();
  const receipts: MailReceipt[] = [];
  const failures: MailBatchFailure[] = [];
  for (const [index, address] of message.to.entries()) {
    if (signal?.aborted) return err(new MailBatchError(failures, index, message.to.length, receipts));
    const sent = await sendCopy(transport, { ...message, to: [address] }, options);
    if (sent === "aborted") {
      failures.push({ index, error: new MailDeliveryError("unknown", transport.provider, { code: "aborted" }) });
      return err(new MailBatchError(failures, index + 1, message.to.length, receipts));
    }
    if (sent.ok) receipts.push(sent.data);
    else failures.push({ index, error: sent.error });
  }
  return failures.length === 0 ? ok(receipts) : err(new MailBatchError(failures, message.to.length, message.to.length, receipts));
}

async function sendCopy(transport: MailTransport, copy: MailMessage, options: MailSendOptions | undefined): Promise<MailResult | "aborted"> {
  try {
    return await transport.send(copy, options);
  } catch (thrown) {
    // A transport rejects on the caller's abort; the copy may still have been sent, so it is reported, not rethrown.
    if (options?.signal?.aborted) return "aborted" as const;
    throw thrown;
  }
}
