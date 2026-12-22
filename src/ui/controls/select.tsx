/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `Select` wrapping the core one
import { Select as CoreSelect } from "../core/select";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `Select` that stamps `data-field`. @public */
export const Select = createBoundControl(CoreSelect);
