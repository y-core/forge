import type { CliContext, SpawnSync } from "../../cli/types";
import type { Colorize } from "../../term/types";
import type { CfCredentialEnv, TableSection } from "../types";

export type ApplyStepName = "secrets" | "sync" | "zone" | "migrate" | "deploy";

export type ApplyStepStatus = "ready" | "blocked" | "passed" | "failed" | "skipped" | "not-run";

export interface ApplyInput {
  readonly commit: boolean;
  readonly root: string;
  readonly config: string;
  readonly secrets: string | undefined;
  /** The `--site` path as given; undefined reads the default, whose absence alone skips the zone step. */
  readonly site: string | undefined;
  readonly processEnv: CfCredentialEnv;
  readonly style: Colorize;
  readonly ctx: CliContext | undefined;
}

export type ApplyStepOutcome =
  | { readonly kind: "done"; readonly sections: TableSection[]; readonly report: unknown }
  | { readonly kind: "failing"; readonly reason: string; readonly sections: TableSection[]; readonly report: unknown }
  | { readonly kind: "skipped"; readonly reason: string };

export interface ApplyStep {
  readonly name: ApplyStepName;
  readonly command: string;
  readonly preflight?: (input: ApplyInput) => string | null;
  readonly judge?: (input: ApplyInput) => Promise<ApplyStepOutcome>;
  readonly run: (input: ApplyInput) => Promise<ApplyStepOutcome>;
}

export interface ApplyStepReport {
  readonly step: ApplyStepName;
  readonly command: string;
  readonly status: ApplyStepStatus;
  readonly detail?: string;
  readonly sections: TableSection[];
  readonly report?: unknown;
}

export interface ApplyReport {
  readonly committed: boolean;
  readonly steps: readonly ApplyStepReport[];
  readonly stoppedAt?: ApplyStepName;
}

export type ApplyJson = Omit<ApplyReport, "steps"> & { readonly steps: readonly Omit<ApplyStepReport, "sections">[] };

export interface ApplyMigrateInput {
  readonly commit: boolean;
  readonly root: string;
  readonly config: string;
  readonly ctx: CliContext | undefined;
}

export type ApplyMigrateOutcome =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "planned"; readonly database: string; readonly target: string; readonly pending: readonly string[] }
  | { readonly kind: "applied"; readonly database: string; readonly target: string; readonly applied: readonly string[] };

export type ApplyMigrate = (input: ApplyMigrateInput) => Promise<ApplyMigrateOutcome>;

export interface CfCommandDeps {
  readonly migrate?: ApplyMigrate;
}

export interface ApplyCommandDeps {
  readonly migrate?: ApplyMigrate;
  readonly steps?: readonly ApplyStep[];
  readonly spawn?: SpawnSync;
  readonly cwd?: string;
  readonly remote?: { readonly fetch?: typeof globalThis.fetch; readonly env?: CfCredentialEnv };
}
