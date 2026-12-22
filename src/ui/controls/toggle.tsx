/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `Toggle` wrapping the core one
import { Toggle as CoreToggle } from "../core/toggle";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `Toggle` that stamps `data-field` on its checkbox. @public */
export const Toggle = createBoundControl(CoreToggle);
