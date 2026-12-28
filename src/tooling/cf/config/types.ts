import type { JsonPath, JsonValue } from "../../cli/types";
import type {
  D1DatabaseConfig,
  R2BucketConfig,
  WorkflowConfig,
  WranglerAssetsConfig,
  WranglerConfig,
  WranglerEnvironmentConfig,
  WranglerRoute,
} from "../types";

/** One change write-back makes to a wrangler config: a value set at a path, or one it cannot splice and why. @public */
export type ConfigDiff = { kind: "set"; path: JsonPath; value: JsonValue } | { kind: "unsupported"; path: JsonPath; reason: string };

/** A config together with the exact bytes it was parsed from, which write-back splices its offsets against. @public */
export interface LoadedWranglerConfig {
  path: string;
  source: string;
  config: WranglerConfig;
}

/** A wrangler config edit spliced and verified but not yet written. @internal */
export interface PreparedConfigWrite {
  readonly path: string;
  /** The text the edit was spliced into, which the file must still hold when it is written. */
  readonly source: string;
  readonly text: string;
  readonly edits: number;
}

/** What writing a wrangler config back did. @public */
export interface WriteOutcome {
  path: string;
  /** False when the config was already up to date — in which case no write was attempted. */
  written: boolean;
  edits: number;
  /** Set only on a `--force` rewrite: what that rewrite destroyed. */
  lost?: { comments: number; unsupported: string[] };
}

/** The deployment keys forge reads, as wrangler resolves them for one deployment. @internal */
export interface WranglerDeployment {
  name?: string;
  account_id?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  main?: string;
  assets?: WranglerAssetsConfig;
  workers_dev?: boolean;
  preview_urls?: boolean;
  route?: WranglerRoute;
  routes?: WranglerRoute[];
  alias?: unknown;
  build?: unknown;
  rules?: unknown;
  base_dir?: unknown;
  find_additional_modules?: unknown;
  upload_source_maps?: unknown;
  define?: unknown;
  d1_databases?: D1DatabaseConfig[];
  r2_buckets?: R2BucketConfig[];
  workflows?: WorkflowConfig[];
  vars?: Record<string, unknown>;
  secrets?: { required?: string[] };
}

/** A deployment key forge reads from a wrangler config. @internal */
export type DeploymentKey = keyof WranglerDeployment;

/** How wrangler carries a top-level key into an `env.<name>` block: inherited, not inherited, suffixed, or top-level only. @internal */
export type EnvironmentInheritance = "inherited" | "not-inherited" | "suffixed" | "top-level";

/** One deployment: the block as written, the keys wrangler builds from it, and which of those it took from the top level. @internal */
export interface ResolvedDeployment {
  /** Null for the top level. */
  env: string | null;
  /** `""` for the top level, `env.<name>.` otherwise. */
  prefix: string;
  stated: WranglerEnvironmentConfig;
  effective: WranglerDeployment;
  inherited: ReadonlySet<DeploymentKey>;
}
