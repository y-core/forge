import type { ValidationResult } from "../../result/types";
import type { PlaywrightServerStatus } from "./checks/types";
import type { ClassOrderCheckConfig } from "./checks/types";
import type { ConsumerCssSourcesCheckConfig } from "./checks/types";
import type { AcceptedRow, ContrastCheckConfig, ContrastPairInput } from "./checks/types";
import type { DeferredFinding } from "./checks/types";
import type { ExportsCheckConfig } from "./checks/types";
import type { CompatibilityCheckConfig, ExposureCheckConfig } from "./checks/types";
import type { ExportsMap } from "./checks/types";
import type { ImportBoundaryCheckConfig } from "./checks/types";
import type { JsxCheckConfig } from "./checks/types";
import type { MarkdownCheckConfig } from "./checks/types";
import type { SsrBoundaryCheckConfig } from "./checks/types";

export type { ImportBoundaryCheckConfig } from "./checks/types";

/** Overrides every pre-built step accepts; each builder documents the default it applies. @public */
export interface StepOptions {
  /** Replaces the step's default dependency, or dependencies when it is a list; `null` drops it, so a project that vendors one is not gated on probing it. */
  requires?: StepRequirement | readonly StepRequirement[] | null;
  /** Replaces the step's derived `watches`; `null` drops it, so the step runs on every change. */
  watches?: readonly string[] | null;
}

/** A Playwright row's options: no `watches`, because a spec exercises the whole app and no path list bounds what it reaches. @public */
export type PlaywrightStepOptions = Omit<StepOptions, "watches">;

/** Sources a tool step is pointed at. @public */
export interface SourceStepOptions extends StepOptions {
  /** Paths passed to the tool, relative to the runner's `cwd`. */
  sources?: readonly string[];
}

/** A released version heading, as it appears in the document. @public */
export interface VersionHeading {
  /** Bare semver, no brackets — `"0.0.83"`. */
  version: string;
  /** ISO calendar date — `"2026-08-11"`. */
  date: string;
  /** Zero-indexed line the heading sits on. */
  line: number;
  /** The section's prose, with the trailing rule, blank lines and link definitions dropped. */
  body: readonly string[];
}

/** The `[Unreleased]` section: where it sits, what it holds, and whether that amounts to anything. @public */
export interface UnreleasedSection {
  /** Zero-indexed line of the `## [Unreleased]` heading. */
  line: number;
  /** Verbatim body lines, from just after the heading up to the next `## ` heading or EOF. */
  body: readonly string[];
  /** True when the body carries no content — see {@link parseChangelog} for the exact rule. */
  empty: boolean;
}

/** A changelog's structure: the editable section, the released headings, and the link definitions. @public */
export interface ChangelogDocument {
  unreleased: UnreleasedSection;
  /** Released headings in document order — newest first, if the document is well-formed. */
  versions: readonly VersionHeading[];
  /** Versions named by a link reference definition, in document order. */
  linkRefs: readonly string[];
}

/** The outcome of reading a changelog: its structure, or every reason the document could not be read. @public */
export type ChangelogParse = ValidationResult<ChangelogDocument>;

/** Inputs to {@link promoteUnreleased}. @public */
export interface PromoteOptions {
  /** The version the section is being promoted to — bare semver, no leading `v`. */
  version: string;
  /** Release date, already formatted — see {@link formatReleaseDate}. */
  date: string;
  /** Tag prefix used when building the compare URL. Defaults to `"v"`. */
  tagPrefix?: string;
  /** Repository base URL, e.g. `https://github.com/y-core/forge`. Omit to skip the link definition. */
  compareUrlBase?: string;
}

/** What the runner needs to know about the project it is gating. @public */
export interface GateCommandConfig {
  /** Repository root. Every step is spawned here, so a step's relative paths resolve. */
  cwd: string;
  /** The project's table, resolved each run. */
  tiers: StepTiers;
  /** Prepended to `PATH` so bare tool names resolve. Defaults to `${cwd}/node_modules/.bin`. */
  binDir?: string;
  /** Globs whose change selects every step under `--affected`, appended to `DEFAULT_GATE_INPUTS`. */
  gateInputs?: readonly string[];
  /** Whether an unscoped run records or clears the verify receipt; `false` for a table whose verdict is not the gate's. Defaults to `true`. */
  receipt?: boolean;
}

/** The severity of a finding: `fail` fails the check, `warn` is reported and does not. */
export type FindingLevel = "fail" | "warn";

/** One thing a check has to say about the tree it walked. @public */
export interface Finding {
  level: FindingLevel;
  message: string;
  /** Repository-relative path, when the finding is about one file. */
  file?: string;
  /** 1-indexed line within `file`. */
  line?: number;
  /** Evidence lines shown indented beneath `message`. */
  detail?: readonly string[];
  /** The register id of the rule the finding breaks, printed as `[rule]` before `message`. */
  rule?: string;
}

/** What a check returns: its verdict, its findings, and one line naming what it covered. @public */
export interface CheckResult {
  ok: boolean;
  findings: readonly Finding[];
  summary: string;
}

/** The design rows a Worker app opts into, and the paths they read. @public */
export interface CloudflareWorkerDesignOptions {
  /** The stylesheet the design system compiles from. */
  stylesheet: string;
  /** Directory of stylesheets the token check reads; omit to skip `validate-css-tokens`. */
  cssDir?: string;
  /** Sources the class rules scan. Defaults to `["src/"]` — deliberately not the table's `sources`. */
  sources?: readonly string[];
  /** Platform-CSS findings this app defers. Defaults to `[]`, never forge's own list. */
  deferred?: readonly DeferredFinding[];
}

/** Options for the shared Cloudflare Worker step table. @public */
export interface CloudflareWorkerStepOptions {
  /** Directories linted and type-checked. Defaults to `["src/", "tests/"]`. */
  sources?: readonly string[];
  /** Test paths passed to `bun test`. Defaults to `["tests/"]`. Ignored when `testSets` is set. */
  tests?: readonly string[];
  testSets?: readonly { label: string; sources: readonly string[] }[];
  /** Asset config path; omit to skip the asset-types step entirely. */
  assetConfig?: string;
  /** What the consumer-css-sources row scans; omit to scan `["src"]`. Read only when `assetConfig` is set. */
  consumerCssSources?: Omit<ConsumerCssSourcesCheckConfig, "root" | "assetConfig" | "packageName">;
  /** Where the asset-types emitter writes. Defaults to `.forge/assets.ts`. */
  assetOut?: string;
  /** Whether to emit the `types:cf-runtime` step. Defaults to `true`. */
  wranglerTypes?: boolean;
  /** `false` to emit no env-schema drift row; otherwise where `forge cf gen env` writes and which host-policy module it reads. */
  envSchema?: false | { out?: string; config?: string };
  /** `false` to emit no secrets rows; otherwise which module declares the app's secrets, `src/app/secrets.ts` by default. */
  secrets?: false | { module?: string };
  /** The wrangler config every row that reads one is pointed at, `--config` on `types:cf-runtime` included. */
  workerConfig?: string;
  /** How the exposure row judges each deployment; omit to take `require: "stated"`. Read only when `workerConfig` is set. */
  exposure?: Omit<ExposureCheckConfig, "root" | "workerConfig">;
  /** Overrides the flag set the compatibility row demands, and names Worker configs judged beside `workerConfig`. Read only when `workerConfig` is set. */
  compatibility?: Omit<CompatibilityCheckConfig, "root" | "workerConfigs"> & { extraWorkerConfigs?: readonly string[] };
  /** Whether to emit the config-files row, which fails a `config/` holding no `*.config.ts`. Defaults to `true`. */
  configFiles?: boolean;
  /** Whether to check the synced `.claude/` trees against the installed corpus. Defaults to `false`. */
  warden?: boolean;
  /** Application root every row reads. Defaults to the app forge is installed into, and throws when forge is installed under none. */
  root?: string;
  /** Whether to emit the `forge db` rows: the digests in `static`, the lint and the replay in `runtime`. Defaults to `false`. */
  db?: boolean;
  /** Whether to emit the `scheduled`-tier `test:browser` row on Chromium. Defaults to `false`. */
  browser?: boolean;
  /** Whether to emit the scheduled-tier `test:workerd` row. Defaults to `false`. */
  workerd?: boolean;
  /** Omit to emit no JSX-pragma row. */
  jsx?: Omit<Partial<JsxCheckConfig>, "root">;
  /** Omit to emit no SSR-boundary row: which directories are browser-only is a repository's own rule. */
  ssrBoundary?: Omit<SsrBoundaryCheckConfig, "root"> & {
    /** Omit to emit no client-boundary row; nothing under `clientDirs` may import these at value. */
    serverDirs?: readonly string[];
  };
  /** Omit to emit no import-boundary row: which trees are one-way is a repository's own rule. `features: true` also reads `config/features.config.ts`. */
  importBoundary?: Omit<ImportBoundaryCheckConfig, "root" | "features"> & { features?: boolean };
  /** Omit to emit no vendor-boundary row; its modules may import nothing beside it under its parent directory. */
  vendorDir?: string;
  /** Omit to emit no contrast row; `createAppContrastConfig` builds the usual one. */
  contrast?: Omit<ContrastCheckConfig, "root">;
  /** Omit to emit no design rows, so an app that does not use `ui/*` needs no `tailwindcss` peer. */
  design?: CloudflareWorkerDesignOptions;
  /** The markdown conventions to hold prose to; omit to emit no row. */
  markdown?: Omit<MarkdownCheckConfig, "root">;
}

/** The fields `createLibrarySteps` reads from the consuming package's `package.json`. @public */
export interface GatePackage {
  name: string;
  version: string;
  exports: ExportsMap;
  files: readonly string[];
}

/** Options for the shared library step table. @public */
export interface LibraryStepOptions {
  /** Repository root. Every check resolves and reports its paths against it. */
  root: string;
  /** The consuming package's `package.json`, read for its name, version, `exports`, and `files`. */
  pkg: GatePackage;
  /** Directories linted. Defaults to `["src/"]`. */
  sources?: readonly string[];
  /** Test paths passed to `bun test`. Defaults to the whole project. */
  tests?: readonly string[];
  /** Merged over the exports config derived from `pkg`. */
  exports?: Omit<Partial<ExportsCheckConfig>, "root">;
  /** Merged over the jsx config derived from `root`. */
  jsx?: Omit<Partial<JsxCheckConfig>, "root">;
  /** Merged over the class-order config derived from `root`; `sources` defaults to `["src"]`. */
  classOrder?: Omit<Partial<ClassOrderCheckConfig>, "root">;
  /** Whether to emit the config-files row, which fails a `config/` holding no `*.config.ts`. Defaults to `true`. */
  configFiles?: boolean;
}

/** The counts and outcome a closing summary line is rendered from. @internal */
export interface SummaryInput {
  /** Gate verb, used verbatim in the line so `check` and `verify` are distinguishable. */
  gate: string;
  /** Steps that ran and passed — the only number a green line may be built from. */
  passed: number;
  /** Steps whose dependency was absent below the `runtime` tier. */
  skipped: number;
  /** Steps the selection resolved to. */
  selected: number;
  /** Steps the gate holds in total. */
  total: number;
  /** True when the selection was narrowed, so a green here is not the gate's. */
  scoped: boolean;
  /** The failing step and its position in the selection; absent when nothing failed. */
  failedAt?: { label: string; at: number };
  /** Wall-clock duration of the whole run. */
  ms: number;
}

/** A passing unscoped run, recorded against the tree it judged. @internal */
export interface GateReceipt {
  /** `git write-tree` over the working tree, untracked files in and ignored ones out. */
  tree: string;
  tier: GateTier;
  /** The `HEAD` commit the run's pending changes were read against; absent in a repository with no commit. */
  base?: string;
  /** Every step the run executed. */
  labels: readonly string[];
  /** Each stamped step's stamp, by label; absent when no step recorded one. */
  stamps?: Readonly<Record<string, string>>;
}

/** How a step ended in a reported run: `setup` when the suite never reached a test, `skipped` when a dependency absent below `runtime` excused it, `unreached` when an earlier step failed first. @public */
export type StepStatus = "passed" | "failed" | "setup" | "skipped" | "untouched" | "unreached";

/** One failing test, as a step's results file records it. @public */
export interface TestFailure {
  /** The Playwright project the test ran under. */
  engine: string;
  /** As the runner names it, relative to its test directory. */
  spec: string;
  /** Every enclosing `describe` and then the test, joined by ` › `. */
  title: string;
  /** The first line of the first error, bounded. */
  error: string;
}

/** One step's line in `report.json`. @public */
export interface StepReport {
  label: string;
  status: StepStatus;
  durationMs: number;
  /** The step's whole output, as a file name inside the report directory; absent for a step that never ran. */
  log?: string;
  /** Present only on a step that declares `results` and whose file recorded a test result. */
  failures?: readonly TestFailure[];
}

/** One failure `verify --json` prints: a finding, a located compiler or linter error, or a step's output tail. @public */
export interface GateFailure {
  step: string;
  rule?: string;
  file?: string;
  line?: number;
  message: string;
}

/** What `--report <dir>` writes as `report.json`, whatever the verdict. @public */
export interface GateRunReport {
  tier: GateTier;
  /** The `HEAD` commit; absent in a repository with no commit. */
  head?: string;
  /** `git write-tree` over the working tree; absent outside a git work tree. */
  tree?: string;
  /** ISO 8601. */
  startedAt: string;
  durationMs: number;
  verdict: "pass" | "fail";
  steps: readonly StepReport[];
}

/** A parsed `major.minor.patch` version. @public */
export interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

/** Which component of a {@link SemVer} to increment. @public */
export type BumpKind = "major" | "minor" | "patch";

/** The tiers in ascending order, so the CLI, the docs and the selector share one order. @public */
export const GATE_TIERS = ["static", "unit", "runtime", "scheduled"] as const;

/** How much of the table to run. @public */
export type GateTier = (typeof GATE_TIERS)[number];

type TiersBelow<K extends GateTier, T extends readonly GateTier[] = typeof GATE_TIERS> = T extends readonly [
  infer H extends GateTier,
  ...infer R extends readonly GateTier[],
]
  ? H extends K
    ? never
    : H | TiersBelow<K, R>
  : never;

/** Includes another tier's resolved rows in place, as `createTierRef()` builds it. @public */
export interface TierRef<T extends GateTier = GateTier> {
  readonly tier: T;
}

/** A row of tier `K`: a step, or a reference to a tier below `K`. @public */
export type TierEntry<K extends GateTier> = Step | TierRef<TiersBelow<K>>;

/** A step table by tier, each key listing its rows in run order. @public */
export type StepTiers = { readonly [K in GateTier]?: readonly TierEntry<K>[] };

/** What a `config/steps.config.ts` default-exports through `defineStepsConfig`. @public */
export interface StepsConfig {
  /** Globs whose change selects every step under `--affected`, appended to `DEFAULT_GATE_INPUTS`. */
  inputs?: readonly string[];
  tiers: StepTiers;
}

/** One tier with every `createTierRef()` reference expanded in place. @public */
export interface ResolvedTier {
  /** In run order. */
  steps: readonly Step[];
  /** The tier that declares each row directly, by label. */
  home: Readonly<Record<string, GateTier>>;
  /** Set when the table does not declare this tier: the nearest declared tier below it, whose rows it runs. */
  from?: GateTier;
}

/** Every tier a table declares, resolved, and each tier above the lowest declared one that it does not, run as the nearest declared tier below. @public */
export type ResolvedTiers = { readonly [K in GateTier]?: ResolvedTier };

/** How a selected step runs: its whole command, or not at all because no pending change touches it. @public */
export type StepReach = "whole" | "untouched";

/** A dependency a step needs, with the probe that detects it and the remedy to print. @public */
export interface StepRequirement {
  /** What is missing, named verbatim in the skipped and failure lines. */
  tool: string;
  /** Answers whether the dependency is present. Defaults to whether `<tool> --version` exits 0. */
  probe?: () => boolean | Promise<boolean>;
  /** Remedy shown verbatim when the probe fails, e.g. ``run `bun add -d esbuild` ``. */
  hint: string;
}

/** What the browser requirement asks, each defaulting to the real environment. @internal */
export interface BrowserProbes {
  env: Readonly<Record<string, string | undefined>>;
  clientVersion: () => string;
  serverStatus: (endpoint: string, clientVersion: string, headers?: Readonly<Record<string, string>>) => Promise<PlaywrightServerStatus>;
}

/** What every step carries, whichever way it runs. @public */
export interface StepBase {
  /** Stable identifier — the `--only` token, and the name reported on failure. */
  label: string;
  /** Dependency, or list of them, probed in order before the step runs: the first absent one is reported, a run from `runtime` up fails and the lower tiers skip. */
  requires?: StepRequirement | readonly StepRequirement[];
  /** Globs, relative to the runner's `cwd`, of every path the step reads; omitted, `--affected` runs it on any change. */
  watches?: readonly string[];
  /** Resolves at the `runtime` tier, for a step that would otherwise stay untouched, the paths relative to `cwd` whose change runs it whole that no glob names ahead of time; a rejection runs it whole. */
  widen?: (cwd: string) => readonly string[] | Promise<readonly string[]>;
  /** Names an input outside the work tree, such as an installed package's version, whose change runs the step whole; `undefined` leaves it to `watches`. */
  stamp?: (cwd: string) => string | undefined | Promise<string | undefined>;
}

/** A step run as an external process, reported from the tail of its captured output. @public */
export interface CommandStep extends StepBase {
  /** Executable followed by its arguments. Resolved against the runner's `binDir` on `PATH`. */
  cmd: readonly [string, ...string[]];
  /** Lines of the step's captured output shown when it fails. */
  tail: number;
  /** Auto-fixing counterpart invoked by `--fix`. Steps without one are counted as having no fixer. */
  fix?: readonly [string, ...string[]];
  /** Fails the step, naming each entry, when it exits with anything still in the TMPDIR the runner gave it. */
  leavesNoTemp?: boolean;
  /** Globs naming the TMPDIR entries the step keeps by design, which `leavesNoTemp` never reports. */
  tempCaches?: readonly string[];
  /** Asked for only under `--report`, so a failed run names its failing tests rather than only its output. */
  results?: StepResults;
  run?: never;
}

/** A machine-readable results file a command step writes into its TMPDIR, read before that TMPDIR is removed. @public */
export interface StepResults {
  /** Appended to `cmd`, so the tool writes the file. */
  args: readonly string[];
  /** Set to the file's path. */
  env: string;
  /** The failing tests the file records, or `undefined` when it records no test result at all. */
  read: (text: string) => readonly TestFailure[] | undefined;
}

/** A step run in-process, reported from the findings it returns rather than from captured text. @public */
export interface CheckStep extends StepBase {
  run: (tier: GateTier) => CheckResult | Promise<CheckResult>;
  /** Auto-fixing counterpart invoked by `--fix`, called in-process like `run`. */
  fix?: () => void | Promise<void>;
  cmd?: never;
}

/** One gate step: an external command, or a check the runner calls directly. @public */
export type Step = CommandStep | CheckStep;

/** A resolved run plan, or the reason no run may proceed. @public */
export type Selection =
  | {
      ok: true;
      /** The steps to run, in table order. */
      steps: readonly Step[];
      /** How each selected step runs, by label. */
      reach: Readonly<Record<string, StepReach>>;
      /** How many steps the tier holds in total — the denominator of the scoped banner. */
      total: number;
      /** True when fewer steps were selected than the tier holds or `changed` narrowed the run, so a green is not a gate green. */
      scoped: boolean;
    }
  | { ok: false; error: string };

/** What an application states to audit its own colors against forge's token layer and contrast pairs. @public */
export interface AppContrastOptions {
  root: string;
  /** The application's stylesheet directory, relative to `root`. */
  cssDir: string;
  /** The application's own token files, relative to `root`, cascaded after forge's three. */
  tokenFiles: readonly string[];
  /** Pairs measured beside forge's `CONTRAST_PAIRS`, or instead of them under `replacePairs`. */
  pairs?: readonly ContrastPairInput[];
  /** Pairs the criteria do not bind, recorded with what they measure and why they are exempt. */
  accepted?: readonly AcceptedRow[];
  /** The application's mapping layer, relative to `root`. Defaults to forge's `theme-base.css`. */
  mappingFile?: string;
  /** Each criterion's floor and name, keyed as `pairs[].criterion` names them. Replaces forge's `CRITERION` when given. */
  criteria?: ContrastCheckConfig["criteria"];
  /** Measures `pairs` alone, dropping forge's `CONTRAST_PAIRS`. Defaults to `false`. */
  replacePairs?: boolean;
}
