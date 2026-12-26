import type { RequestContext } from "@remix-run/fetch-router";

import { isBodyLost } from "../http/request-body";

/** Whether `error` came of a client that left: the signal says so, or the body it was sending stopped, which a runtime can report without the signal. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant to the request's signal
export function isClientGone(context: RequestContext<any, any>, error: unknown): boolean {
  return context.request.signal.aborted || isBodyLost(error);
}
