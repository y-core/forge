import { createContextVar } from "./accessor";
import type { RefuseHook } from "./types";

/** The refusal hook the chain declared, published for every guard on the request that has none of its own. @public */
// eslint-disable-next-line typescript/no-explicit-any -- the chain's bindings are not known to the guard reading the hook
export const refuseHookCtx = createContextVar<RefuseHook<any>>("refuseHook");
