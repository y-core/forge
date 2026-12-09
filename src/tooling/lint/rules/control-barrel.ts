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

const BARREL_DIR = /\/ui\/(core|controls)\/[^/]+$/;

/** Which shadowing barrel a specifier reaches, published subpath or relative source alike; a `./` source is read against the importing file. @internal */
export function barrelOf(specifier: string, importer = ""): ControlBarrel | undefined {
  if (specifier.startsWith("./")) {
    const dir = BARREL_DIR.exec(importer.replaceAll("\\", "/"))?.[1];
    if (dir === undefined) return undefined;
    return dir === "core" ? "ui/core" : "ui/controls";
  }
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
