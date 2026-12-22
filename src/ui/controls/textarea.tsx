/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `Textarea` wrapping the core one
import { Textarea as CoreTextarea } from "../core/textarea";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `Textarea` that stamps `data-field`. @public */
export const Textarea = createBoundControl(CoreTextarea);
