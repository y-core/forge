import type { LoadedWranglerConfig } from "../config/types";
import type { ResolvedPrefix, SyncNote, SyncOutput, SyncResult, WranglerConfig } from "../types";

/** What `--json` prints: the whole run. @public */
export interface SyncReport {
  scriptName: SyncOutput["scriptName"];
  prefix: ResolvedPrefix;
  committed: boolean;
  results: SyncResult[];
  notes: SyncNote[];
  pending: number;
  configWrite?: { path: string; edits: number; rewritten: boolean };
}

/** One account sync, reconciled but not yet written: its report, the loaded config and the config to write back. @internal */
export interface SyncPass {
  readonly report: SyncReport;
  readonly loaded: LoadedWranglerConfig;
  readonly updated: WranglerConfig;
  readonly changed: boolean;
}
