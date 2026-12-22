import { createConsoleChannel } from "./channels";
import { LOG_REDACTION_FAILED } from "./log-clone";
import { applyLogRedaction, defaultLogRedaction } from "./redact";
import { serializeError } from "./serialize-error";
import type { LogChannel, Logger, LoggerOptions, LogLevel, LogRecord, LogRedactionOff, LogRedactionPolicy } from "./types";
import { isLevelAtLeast } from "./types";

const PENDING_CAP = 1000;
const REDACTION_OFF: LogRedactionOff = "allow-unredacted-logs";

type LoggerFailure = "log channel write failed" | "log record redaction failed";

interface LoggerCore {
  channels: LogChannel[];
  pending: Promise<void>[];
  onChannelError: ((error: unknown) => void) | undefined;
  redact: LogRedactionPolicy | null;
}

function reportLoggerFailure(error: unknown, message: LoggerFailure): void {
  const serialized = serializeError(error);
  // A redaction failure's message and stack can quote the value the pass could not mask (STRUCTURED_LOGGING.md §2f).
  const thrown = message === "log record redaction failed" ? { type: serialized.type } : serialized;
  console.error(JSON.stringify({ thrown, level: "error", prefix: "logger", message, timestamp: new Date().toISOString() }));
}

/** Creates a structured logger that dispatches log records to one or more channels. @public */
export function createLogger(prefix: string, options?: LoggerOptions): Logger {
  const core: LoggerCore = {
    channels: options?.channels ?? [createConsoleChannel()],
    pending: [],
    onChannelError: options?.onChannelError,
    redact: options?.redact === REDACTION_OFF ? null : (options?.redact ?? defaultLogRedaction),
  };
  return makeLogger(prefix, options?.bindings ?? {}, core, options?.minLevel);
}

function makeLogger(prefix: string, bindings: Record<string, unknown>, core: LoggerCore, minLevel?: LogLevel): Logger {
  const { channels, pending } = core;

  function notifyChannelError(error: unknown): void {
    notifyFailure(error, "log channel write failed");
  }

  function notifyFailure(error: unknown, message: LoggerFailure): void {
    try {
      if (core.onChannelError === undefined) reportLoggerFailure(error, message);
      else core.onChannelError(error);
    } catch {
      // A logging call never fails the work it describes (STRUCTURED_LOGGING.md §2f).
    }
  }

  // The spread runs getters and the walk runs `toJSON`, both caller code (STRUCTURED_LOGGING.md §2f).
  function safeData(data?: Record<string, unknown>): { data?: Record<string, unknown> } {
    if (Object.keys(bindings).length === 0 && !data) return {};
    try {
      const merged = { ...bindings, ...data };
      // Once, ahead of the fan-out, so no channel is dirtier than another (STRUCTURED_LOGGING.md §2h).
      return { data: core.redact === null ? merged : applyLogRedaction(merged, core.redact) };
    } catch (error) {
      notifyFailure(error, "log record redaction failed");
      return { data: { [LOG_REDACTION_FAILED]: true } };
    }
  }

  function dispatch(level: LogLevel, message: string, data?: Record<string, unknown>): void {
    if (minLevel !== undefined && !isLevelAtLeast(level, minLevel)) return;
    const record: LogRecord = { level, prefix, message, timestamp: new Date().toISOString(), ...safeData(data) };
    for (const channel of channels) {
      try {
        const result = channel.write(record);
        if (result instanceof Promise) {
          result.catch(notifyChannelError);
          if (pending.length >= PENDING_CAP) {
            // eslint-disable-next-line typescript/no-floating-promises -- splice returns the evicted promise, which already carries the .catch attached above
            pending.splice(0, 1);
          }
          pending.push(result);
        }
      } catch (error) {
        notifyChannelError(error);
      }
    }
  }

  return {
    debug: (message, data) => dispatch("debug", message, data),
    info: (message, data) => dispatch("info", message, data),
    warn: (message, data) => dispatch("warn", message, data),
    error: (message, data) => dispatch("error", message, data),
    async flush(): Promise<void> {
      const toAwait = pending.splice(0);
      await Promise.allSettled(toAwait);
    },
    child(extra: Record<string, unknown>): Logger {
      return makeLogger(prefix, { ...bindings, ...extra }, core, minLevel);
    },
  };
}
