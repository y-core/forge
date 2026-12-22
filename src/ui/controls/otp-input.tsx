/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `OtpInput` wrapping the core one
import { OtpInput as CoreOtpInput } from "../core/otp-input";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `OtpInput` that stamps `data-field`. @public */
export const OtpInput = createBoundControl(CoreOtpInput);
