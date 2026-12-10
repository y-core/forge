import type { Logger } from "../../logging/types";
import { err } from "../../result/result";
import { MailDeliveryError } from "./errors";
import type { MailDeliveryErrorDetails, MailFailure, MailProvider, MailResult } from "./types";

/** The deadline a transport sets when the caller names none. @internal */
export const MAIL_TIMEOUT_MS = 10_000;

/** A transport's own deadline merged with the caller's signal; clamped to >=1 ms, since 0 would abort before the call dispatched. @internal */
export function createMailDeadline(
  timeoutMs: number | undefined,
  callerSignal: AbortSignal | undefined,
): { deadline: AbortSignal; signal: AbortSignal } {
  const deadline = AbortSignal.timeout(Math.max(1, timeoutMs ?? MAIL_TIMEOUT_MS));
  return { deadline, signal: callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline };
}

/** Logs one `mail.send.failed` record of provider, failure, status, code and thrown name — never content — and flushes before it answers the error. @internal */
export async function reportMailFailure(
  logger: Logger,
  provider: MailProvider,
  failure: MailFailure,
  details: MailDeliveryErrorDetails = {},
  thrown?: unknown,
): Promise<MailResult> {
  const error = new MailDeliveryError(failure, provider, details);
  const record: Record<string, unknown> = { provider, failure, status: error.status, code: error.code };
  if (thrown !== undefined) record.thrown = thrown instanceof Error ? thrown.name : typeof thrown;
  logger.error("mail.send.failed", record);
  await logger.flush();
  return err(error);
}
