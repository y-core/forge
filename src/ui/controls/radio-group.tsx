/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
// warden-allow code-rules-import-alias — this module exports its own `RadioGroup` wrapping the core one
import { RadioGroup as CoreRadioGroup } from "../core/radio-group";
import { createBoundCompound, createBoundItem } from "./create-bound-control";

/** Pre-bound `RadioGroup` whose `.Item` stamps `data-field` + `data-value`. @public */
export const RadioGroup = createBoundCompound(CoreRadioGroup, { Item: createBoundItem(CoreRadioGroup.Item) });
