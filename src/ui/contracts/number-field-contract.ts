/** Resumable-scope name the NumberField root stamps and the client scope registers. @public */
export const NUMBER_FIELD_SCOPE = "number-field";

/** The `data-slot` of each stepper button `NumberField` renders and the client steps the input by. @public */
export const NUMBER_FIELD_STEPPER_SLOTS: Readonly<Record<"increment" | "decrement", string>> = {
  increment: "number-field-increment",
  decrement: "number-field-decrement",
};

/** The `data-slot` of the input `NumberField` renders and its steppers change. @internal */
export const NUMBER_FIELD_INPUT_SLOT = "number-field-input";
