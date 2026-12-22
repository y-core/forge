import type { ResolvedFlags } from "../../cli/types";
import type { LoadedWranglerConfig } from "../config/types";
import type { ResolvedPrefix, SyncNote, SyncOutput, SyncResult, WranglerConfig } from "../types";
import type { SYNC_ACCOUNT_FLAGS } from "./commands";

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

/** The flags an account-scope sync reads, as parsed or as `forge cf apply` passes them, where `env: null` names the top level alone. @internal */
export type SyncAccountFlags = Partial<Omit<ResolvedFlags<typeof SYNC_ACCOUNT_FLAGS>, "env">> & { env?: string | null | undefined };
