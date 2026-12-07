import type { Route } from "@remix-run/fetch-router/routes";

import { ConfigKey, getAppContext } from "../context/types";
import { createFragmentResponse } from "../http/response";
import { createLogger } from "../logging/logger";
import { loggerFor } from "../logging/request-logger";
import { serializeError } from "../logging/serialize-error";
import { renderError } from "../render/htmx/fragment";
import { convertToError } from "../result/result";
import type { RouteParams } from "../router/types";
import { FAILURE_FRAGMENT_HEADER } from "../ui/contracts/htmx-contract";
import type { v } from "../validation/validation";
import { createSubmissionPipeline } from "./pipeline";
import type { ActionDefinition, RouteHandler } from "./types";

const fallbackLogger = createLogger("action");

function genericFailure(): Response {
  return createFragmentResponse(renderError("Something went wrong. Please try again."), 500, { [FAILURE_FRAGMENT_HEADER]: "1" });
}

/** Wires a read → guard → validate → handle pipeline into a POST handler with structured error responses. @internal */
// oxlint-disable-next-line typescript/no-explicit-any -- any method and any pattern are both route shapes
export function defineAction<R extends Route<any, any>, S extends v.GenericSchema, Bindings = Record<string, unknown>, ConfigData = unknown>(
  route: R,
  def: ActionDefinition<S, Bindings, RouteParams<R>, ConfigData>,
): RouteHandler<R> {
  const pipeline = createSubmissionPipeline<S, Bindings, RouteParams<R>, ConfigData>(def, `defineAction(${route.pattern.source})`);

  return async (context) => {
    const config = context.get(ConfigKey) as ConfigData;
    const c = getAppContext<Bindings, RouteParams<R>>(context);

    try {
      const submission = await pipeline(c, config);
      if (!submission.ok) return submission.error;

      return await def.handle(submission.data, c, config);
    } catch (err) {
      const error = convertToError(err);
      // The one case this builder rethrows: a gone client gets no fragment and no record, and the
      // boundary answers 499 (`ERROR_HANDLING.md` §5b).
      if (c.request.signal.aborted) throw error;
      const logger = loggerFor(c, "action", fallbackLogger);
      if (def.onError) {
        try {
          const recovered = await def.onError(error, c);
          // Warn, not error: the client received a normal response, so nothing failed for them.
          logger.warn("Action threw", { thrown: serializeError(error) });
          return recovered;
        } catch (hookErr) {
          logger.error("defineAction onError threw", { thrown: serializeError(hookErr), original: serializeError(error) });
          return genericFailure();
        }
      }
      logger.error("Action threw", { thrown: serializeError(error) });
      return genericFailure();
    }
  };
}
