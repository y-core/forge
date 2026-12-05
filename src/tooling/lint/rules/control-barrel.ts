import type { ControlBarrel, SpecifierNode } from "../types.ts";

/** The controls `ui/controls` binds to a signal, each shadowing the `ui/core` control of the same name. @internal */
export const BOUND_CONTROL_NAMES: ReadonlySet<string> = new Set([
  "CheckboxGroup",
  "FileInput",
  "Input",
  "NumberField",
  "OtpInput",
  "RadioGroup",
  "Select",
  "Slider",
  "Switch",
  "Textarea",
  "Toggle",
  "ToggleGroup",
]);

/** Which shadowing barrel a specifier reaches, published subpath or relative source alike. @internal */
export function barrelOf(specifier: string): ControlBarrel | undefined {
  if (/(?:^|\/)ui\/core(?:\/|$)|^\.\.\/core\//.test(specifier)) return "ui/core";
  if (/(?:^|\/)ui\/controls(?:\/|$)|^\.\.\/controls\//.test(specifier)) return "ui/controls";
  return undefined;
}

/** The exported name a named import takes, before any `as` renames it locally. @internal */
export function importedName(specifier: SpecifierNode): string | undefined {
  if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") return undefined;
  const imported = specifier.imported;
  return imported?.name ?? (typeof imported?.value === "string" ? imported.value : undefined);
}
