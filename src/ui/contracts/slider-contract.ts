// Lazy on purpose: the readout can only go stale once the input has been moved, and that same
// `input` event is what resumes the scope — so a page of untouched sliders pays nothing.
/** Resumable-scope name an unbound `Slider` with an `<output>` readout stamps. Lazy. @public */
export const SLIDER_SCOPE = "slider";

/** The `data-slot` of the `<output>` a `Slider` mirrors its value into. @public */
export const SLIDER_OUTPUT_SLOT = "slider-output";
