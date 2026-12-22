import { listRootSlots } from "../../../config/secrets";
import type { RootSecretDefinition, SecretDefinition, SecretDefinitions } from "../../../config/types";

/** The name of a key root's slot `slot`. @internal */
export function nameRootSlot(root: string, slot: "A" | "B"): string {
  return listRootSlots(root)[slot === "A" ? 0 : 1];
}

/** The declaration's own definition of `name`, never a member `Object.prototype` lends it. @internal */
export function findDefinition(definitions: SecretDefinitions, name: string): SecretDefinition | undefined {
  return Object.hasOwn(definitions, name) ? definitions[name] : undefined;
}

/** The declared key root whose slot `name` is, with its definition and the other slot's name, or `undefined` when no declared root holds it. @internal */
export function findSlotRoot(
  name: string,
  definitions: SecretDefinitions,
): { readonly root: string; readonly definition: RootSecretDefinition; readonly sibling: string } | undefined {
  for (const [root, definition] of Object.entries(definitions)) {
    if (definition.kind !== "root") continue;
    const [a, b] = listRootSlots(root);
    if (name === a) return { root, definition, sibling: b };
    if (name === b) return { root, definition, sibling: a };
  }
  return undefined;
}
