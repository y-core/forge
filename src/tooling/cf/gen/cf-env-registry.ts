import { genKinds } from "../kinds/kinds";
import type { GenPart } from "../kinds/types";
import type { BindingDef, GenOptions } from "./types";

/** Default policy used when no `--config` module is supplied: nothing optional, no refinements, and the presence/shape binding floor. @internal */
export const DEFAULT_OPTIONS: GenOptions = {
  optional: new Set<string>(),
  refinements: {},
  bindingCheck: '(x) => typeof x === "object" && x !== null',
};

function toBindingDef(key: string, gen: GenPart): BindingDef {
  const { nameField, tsType, shape, label, message } = gen;
  return { configKey: gen.path === undefined ? key : `${key}.${gen.path}`, nameField, tsType, shape, label, message };
}

/** Every binding kind `forge cf gen env` types, one row each. @internal */
export const bindingRegistry: readonly BindingDef[] = genKinds.map((kind) => toBindingDef(kind.key, kind.gen));
