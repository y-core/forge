/** The constant a generated assets module holds a sprite group's viewBoxes under: `ui-x` becomes `UI_X_META`. @internal */
export function spriteMetaName(key: string): string {
  return `${key.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase()}_META`;
}

/** The PascalCase stem of a sprite group's generated exports: `ui-x` becomes `UiX`, exported as `UiXIcon` and `UiXIconName`. @internal */
export function spriteExportStem(key: string): string {
  return key
    .split(/[^a-zA-Z0-9]+/)
    .map((seg) => (seg ? seg.charAt(0).toUpperCase() + seg.slice(1) : ""))
    .join("");
}

/** The pairs of sprite group keys that would generate the same export name. @internal */
export function findSpriteNameCollisions(keys: readonly string[]): [string, string][] {
  const collisions: [string, string][] = [];
  const claimed = new Map<string, string>();
  for (const key of keys) {
    for (const name of new Set([spriteMetaName(key), spriteExportStem(key)])) {
      const holder = claimed.get(name);
      if (holder === undefined) claimed.set(name, key);
      else if (holder !== key && !collisions.some(([a, b]) => a === holder && b === key)) collisions.push([holder, key]);
    }
  }
  return collisions;
}
