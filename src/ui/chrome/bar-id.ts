const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function nameKey(name: string): string {
  let hash = FNV_OFFSET;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), FNV_PRIME);
  return (hash >>> 0).toString(36);
}

/** The prefix a bar's generated ids share: its own `id`, else its placement keyed by its accessible name. @internal */
export function barIdBase(placement: string, id: string | undefined, name: string | undefined): string {
  if (id !== undefined) return id;
  return name === undefined ? placement : `${placement}-${nameKey(name)}`;
}
