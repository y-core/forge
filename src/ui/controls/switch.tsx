/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `Switch` wrapping the core one
import { Switch as CoreSwitch } from "../core/switch";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `Switch` that stamps `data-field`. @public */
export const Switch = createBoundControl(CoreSwitch);
