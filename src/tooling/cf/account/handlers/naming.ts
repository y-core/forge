import type { D1DatabaseConfig, ResolvedPrefix } from "../../types";

/** The identifier form of a name: every character that is not a word character becomes `_`. @internal */
export function sanitizeName(value: string): string {
  return value.replace(/[^\w]/g, "_");
}

/** Derives the default resource-name prefix from a Worker script name: uppercased, with every non-word character as `_`. @internal */
export function deriveProjectPrefix(scriptName: string): ResolvedPrefix {
  return sanitizeName(scriptName.toUpperCase());
}

/** The `PREFIX_BINDING` name a remote resource is created under. @internal */
export function derivePrefixedName(prefix: ResolvedPrefix, binding: string): string {
  const safe = sanitizeName(binding);
  return prefix ? `${sanitizeName(prefix)}_${safe}` : safe;
}

/** The name of an entry's preview database: its `database_name`, else the prefixed name the D1 handler creates under, with `-preview`. @internal */
export function previewName(entry: D1DatabaseConfig, prefix: ResolvedPrefix): string {
  return `${entry.database_name ?? derivePrefixedName(prefix, entry.binding)}-preview`;
}

/** The leading part every KV and D1 name created under a prefix shares, by which an orphan is recognized. @internal */
export function prefixedNameHead(prefix: ResolvedPrefix): string {
  return derivePrefixedName(prefix, "");
}

/** The leading part every R2 and Queues name created under a prefix shares, by which an orphan is recognized. @internal */
export function dnsNameHead(prefix: ResolvedPrefix): string {
  return `${deriveDnsName(prefix, "")}-`;
}

/** The prefixed name in the DNS shape R2 and Queues enforce: lowercase alphanumerics and single interior hyphens. @internal */
export function deriveDnsName(prefix: ResolvedPrefix, binding: string): string {
  return derivePrefixedName(prefix, binding)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
