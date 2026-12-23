import { createLogger } from "../logging/logger";
import { serializeError } from "../logging/serialize-error";
import type { Logger } from "../logging/types";

/** The logger `resolve` answers, or forge's console one once a call on it throws, so a failing logger never replaces the error page. @internal */
export function createErrorLog(resolve: () => Logger): Pick<Logger, "error" | "flush"> {
  let log: Logger;
  const standIn = (thrown: unknown): Logger => {
    const fallback = createLogger("app");
    fallback.error("app logger threw", { thrown: serializeError(thrown) });
    return fallback;
  };
  try {
    log = resolve();
  } catch (thrown) {
    log = standIn(thrown);
  }
  return {
    error(message, data) {
      try {
        log.error(message, data);
      } catch (thrown) {
        log = standIn(thrown);
        log.error(message, data);
      }
    },
    async flush() {
      try {
        await log.flush();
      } catch (thrown) {
        standIn(thrown);
      }
    },
  };
}
