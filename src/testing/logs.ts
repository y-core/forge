import { createLogger } from "../logging/logger";
import type { LogChannel, Logger, LogRecord } from "../logging/types";
import type { CapturedLogs } from "./types";

/** Builds a logger whose records land in memory, redacted exactly as a production logger's are. @public */
export function captureLogs(): CapturedLogs {
  const records: LogRecord[] = [];
  const channel: LogChannel = {
    write: (record) => {
      records.push(record);
    },
  };
  return { logger: createLogger("test", { channels: [channel] }), channel, records };
}

/** Builds a channel that drops every record. @public */
export function createQuietChannel(): LogChannel {
  return { write: () => {} };
}

/** A logger whose channel lands each write a macrotask later, as a KV channel does, listing the message of every write that has landed. @internal */
export function lateLandingLogger(): { readonly logger: Logger; readonly landed: string[] } {
  const landed: string[] = [];
  const logger = createLogger("test", {
    channels: [{ write: (record) => new Promise<void>((resolve) => setTimeout(() => resolve(void landed.push(record.message)), 0)) }],
  });
  return { logger, landed };
}
