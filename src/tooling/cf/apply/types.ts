import type { CliContext, SpawnSync } from "../../cli/types";
import type { Colorize, TableSection } from "../../term/types";
import type { CfCredentialEnv } from "../types";

/** The steps `forge cf apply` runs, by name. @internal */
export type ApplyStepName = "secrets" | "sync" | "zone" | "migrate" | "deploy";

/** Where one apply step stands in a plan or a committed run. @internal */
export type ApplyStepStatus = "ready" | "blocked" | "passed" | "failed" | "skipped" | "not-run";

/** What every apply step reads: whether to commit, the project paths, the credentials and the output style. @internal */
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

/** What running or judging one apply step found: done, failing with a reason, or skipped with a reason. @internal */
export type ApplyStepOutcome =
  | { readonly kind: "done"; readonly sections: TableSection[]; readonly report: unknown }
  | { readonly kind: "failing"; readonly reason: string; readonly sections: TableSection[]; readonly report: unknown }
  | { readonly kind: "skipped"; readonly reason: string };

/** One apply step: its command, an optional preflight, bundle judgment and release, and how it runs. @internal */
export interface ApplyStep {
  readonly name: ApplyStepName;
  readonly command: string;
  readonly preflight?: (input: ApplyInput) => string | null;
  readonly judge?: (input: ApplyInput) => Promise<ApplyStepOutcome>;
  /** Frees what `judge` kept for `run`, called once the run ends however it ends. */
  readonly release?: () => void;
  readonly run: (input: ApplyInput) => Promise<ApplyStepOutcome>;
}

/** One apply step's line in the report: its status, detail, tables and machine-readable report. @internal */
export interface ApplyStepReport {
  readonly step: ApplyStepName;
  readonly command: string;
  readonly status: ApplyStepStatus;
  readonly detail?: string;
  readonly sections: TableSection[];
  readonly report?: unknown;
}

/** A whole apply run: whether it committed, every step's report, and the step it stopped at. @internal */
export interface ApplyReport {
  readonly committed: boolean;
  readonly steps: readonly ApplyStepReport[];
  readonly stoppedAt?: ApplyStepName;
}

/** An apply report as `--json` prints it, without each step's rendered tables. @internal */
export type ApplyJson = Omit<ApplyReport, "steps"> & { readonly steps: readonly Omit<ApplyStepReport, "sections">[] };

/** What the apply migrate step hands a migration runner: whether to commit, the project root and the wrangler config. @public */
export interface ApplyMigrateInput {
  readonly commit: boolean;
  readonly root: string;
  readonly config: string;
  readonly ctx: CliContext | undefined;
}

/** What a migration runner did: skipped with a reason, planned the pending migrations, or applied them. @public */
export type ApplyMigrateOutcome =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "planned"; readonly database: string; readonly target: string; readonly pending: readonly string[] }
  | { readonly kind: "applied"; readonly database: string; readonly target: string; readonly applied: readonly string[] };

/** Plans or applies the D1 migrations within `forge cf apply`. @public */
export type ApplyMigrate = (input: ApplyMigrateInput) => Promise<ApplyMigrateOutcome>;

/** What an app wires into the `forge cf` commands, such as the migration runner apply calls. @public */
export interface CfCommandDeps {
  readonly migrate?: ApplyMigrate;
}

/** What the apply command can be given in place of its defaults: migrate, the steps, a spawner, a cwd and remote access. @internal */
export interface ApplyCommandDeps {
  readonly migrate?: ApplyMigrate;
  readonly steps?: readonly ApplyStep[];
  readonly spawn?: SpawnSync;
  readonly cwd?: string;
  readonly remote?: { readonly fetch?: typeof globalThis.fetch; readonly env?: CfCredentialEnv };
}
