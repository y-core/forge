// No `node:path`: `types.ts` imports this, and a Worker app typechecks that without Node's types.
type BundlePlace = { readonly entry: string; readonly outdir: string };

/** The manifest key a bundle's entry output is filed under: `js` + `src/main.ts` becomes `js/main.js`. @internal */
export function bundleKey({ entry, outdir }: BundlePlace): string {
  const name = entry.split(/[\\/]/).at(-1) ?? "";
  return `${outdir}/${name.replace(/(?<=.)\.[^.]*$/, "")}.js`;
}

/** A sentence naming each pair of bundles that would overwrite one manifest key, or `null` when every key is distinct. @internal */
export function describeBundleKeyCollisions(bundles: readonly BundlePlace[]): string | null {
  const claimed = new Map<string, string>();
  const collisions: string[] = [];
  for (const bundle of bundles) {
    const key = bundleKey(bundle)
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".")
      .join("/");
    const holder = claimed.get(key);
    if (holder === undefined) claimed.set(key, bundle.entry);
    else collisions.push(`"${holder}" and "${bundle.entry}" both build "${key}"`);
  }
  return collisions.length === 0 ? null : `js.bundles ${collisions.join(", ")} — rename an entry or give one another outdir`;
}
