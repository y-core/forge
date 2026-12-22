/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `FileInput` wrapping the core one
import { FileInput as CoreFileInput } from "../core/file-input";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `FileInput` that stamps `data-field`. @public */
export const FileInput = createBoundControl(CoreFileInput);
