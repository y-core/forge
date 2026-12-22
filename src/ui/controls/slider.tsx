/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `Slider` wrapping the core one
import { Slider as CoreSlider } from "../core/slider";
import { createBoundControl } from "./create-bound-control";

/** Pre-bound `Slider` that stamps `data-field`. @public */
export const Slider = createBoundControl(CoreSlider);
