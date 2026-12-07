import type { BindingDef } from "../gen/types";
import type { WranglerConfig } from "../types";
import type { RESOURCE_KINDS } from "./kinds";

/** What `forge cf sync` does with one resource kind beyond its handler (`account/handlers/registry.ts`): where its write-back lands in the config. */
export interface SyncPart {
  readonly merge?: (config: WranglerConfig, entries: unknown[]) => WranglerConfig;
}

/** How `forge cf gen env` types one binding kind: its place in the schema, and the config path under the kind's key it reads. */
export interface GenPart extends Readonly<Omit<BindingDef, "configKey">> {
  readonly order: number;
  readonly path?: string;
}

/** One Cloudflare resource kind, keyed by its wrangler config key, with what sync and gen each do with it. */
export interface ResourceKind {
  readonly key: string;
  readonly sync?: SyncPart;
  readonly gen?: GenPart;
}

/** A resource kind `forge cf sync` reconciles. */
export interface SyncKind<TKey extends string = string> {
  readonly key: TKey;
  readonly sync: SyncPart;
}

/** A binding kind `forge cf gen env` types. */
export interface GenKind {
  readonly key: string;
  readonly gen: GenPart;
}

/** The key of a `RESOURCE_KINDS` row with a `sync` part: a resource type `forge cf sync` reconciles. */
export type SyncKey = Extract<(typeof RESOURCE_KINDS)[number], { readonly sync: object }>["key"];
