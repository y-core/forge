import type { ValidationResult } from "../../result/types";
import type {
  AcceptedRow,
  ClassOrderCheckOptions,
  CompatibilityCheckOptions,
  ConsumerCssSourcesCheckOptions,
  ContrastCheckOptions,
  ContrastPairInput,
  DeferredFinding,
  ExportsCheckOptions,
  ExportsMap,
  ExposureCheckOptions,
  ImportBoundaryCheckOptions,
  JsxCheckOptions,
  MarkdownCheckOptions,
  PlaywrightServerStatus,
  ReachableFilesCheckOptions,
  SsrBoundaryCheckOptions,
  UnusedExportsCheckOptions,
} from "./checks/types";
import type { RedProofCheckOptions } from "./red-proof/types";

export type { ImportBoundaryCheckOptions } from "./checks/types";

/** Overrides every pre-built step accepts; each builder documents the default it applies. @public */
export interface StepOptions {
  /** Replaces the step's default dependency, or dependencies when it is a list; `null` drops it. */
  requires?: StepRequirement | readonly StepRequirement[] | null;
  /** Replaces the step's derived `watches`; `null` drops it, so the step runs on every change. */
  watches?: readonly string[] | null;
  /** Replaces the builder's default for `StepBase.releaseCarries`; `false` makes the step run at a release. */
  releaseCarries?: boolean;
}

/** A Playwright row's options, which take no `watches`. @public */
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
  /** The section's lines with every `---` rule and version link definition (`[1.2.3]: url`) dropped, wherever it sits, and trailing blank lines trimmed. */
  body: readonly string[];
}

/** The `[Unreleased]` section: where it sits, what it holds, and whether that amounts to anything. @public */
export interface UnreleasedSection {
  /** Zero-indexed line of the `## [Unreleased]` heading. */
  line: number;
  /** Verbatim body lines, from just after the heading up to the next `## ` heading or EOF. */
  body: readonly string[];
  /** True when the body holds nothing but blank lines, `---` rules and at most one `_Nothing yet._` line. */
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

/** @public */
export interface PromoteOptions {
  /** The version the section is being promoted to — bare semver, no leading `v`. */
  version: string;
  /** Release date, already formatted — see {@link formatReleaseDate}. */
  date: string;
  /** Tag prefix used when building the compare URL. Defaults to `"v"`. */
  tagPrefix?: string;
  /** Repository base URL, e.g. `https://github.com/y-core/forge`; omit to skip the link definition. */
  compareUrlBase?: string;
}

/** What the runner needs to know about the project it is gating. @public */
export interface GateCommandOptions {
  /** Repository root, where every step is spawned. */
  cwd: string;
  /** The project's table, resolved each run. */
  tiers: StepTiers;
  /** Prepended to `PATH` so bare tool names resolve. Defaults to `${cwd}/node_modules/.bin`. */
  binDir?: string;
  /** Globs whose change selects every step under `--affected`, appended to `DEFAULT_GATE_INPUTS`. */
  gateInputs?: readonly string[];
  /** Whether the run uses, records and withdraws passes; `false` for a table whose verdict is not the gate's. Defaults to `true`. */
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
  /** Directory of stylesheets the token check reads; omit, or pass `false`, to skip `validate-css-tokens`. */
  cssDir?: string | false;
  /** Sources the class rules scan, independent of the table's `sources`. Defaults to `["src/"]`. */
  sources?: readonly string[];
  /** Platform-CSS findings this app defers. Defaults to `[]`, never forge's own list. */
  deferred?: readonly DeferredFinding[];
}

/** What `createCloudflareWorkerSteps` builds a Worker's table from; `validate-preset-options` warns of each option that would add rows and is omitted, and `false` declines it. @public */
export interface CloudflareWorkerStepOptions {
  /** Directories and files linted and type-checked. Defaults to `["src/", "tests/"]`. */
  sources?: readonly string[];
  /** Test paths passed to `bun test`. Defaults to `["tests/"]`, and is ignored when `testSets` is set. */
  tests?: readonly string[];
  testSets?: readonly { label: string; sources: readonly string[] }[];
  /** Asset config path; omit, or pass `false`, to emit none of the asset rows. */
  assetConfig?: string | false;
  /** What the consumer-css-sources row scans; omit to scan `["src"]`; read only when `assetConfig` is set. */
  consumerCssSources?: Omit<ConsumerCssSourcesCheckOptions, "root" | "assetConfig" | "packageName">;
  /** Where the asset-types emitter writes. Defaults to `.forge/assets.ts`. */
  assetOut?: string;
  /** Whether to emit the `types:cf-runtime` step. Defaults to `true`. */
  wranglerTypes?: boolean;
  /** `false` to emit no env-schema drift row; otherwise where `forge cf gen env` writes and which host-policy module it reads. */
  envSchema?: false | { out?: string; config?: string };
  /** `false` to emit no secrets rows; otherwise which module declares the app's secrets, `src/app/secrets.ts` by default. */
  secrets?: false | { module?: string };
  /** The wrangler config every row that reads one is pointed at, `--config` on `types:cf-runtime` included; omit, or pass `false`, to emit no exposure or compatibility row. */
  workerConfig?: string | false;
  /** How the exposure row judges each deployment; omit to take `require: "stated"`; read only when `workerConfig` is set. */
  exposure?: Omit<ExposureCheckOptions, "root" | "workerConfig">;
  /** Overrides the flag set the compatibility row demands, and names Worker configs judged beside `workerConfig`; read only when `workerConfig` is set. */
  compatibility?: Omit<CompatibilityCheckOptions, "root" | "workerConfigs"> & { extraWorkerConfigs?: readonly string[] };
  /** Whether to emit the config-files row, which fails a `config/` holding no `*.config.ts`. Defaults to `true`. */
  configFiles?: boolean;
  /** Whether to check the synced `.claude/` trees against the installed corpus. Defaults to `false`. */
  warden?: boolean;
  /** Application root every row reads. Defaults to the app forge is installed into, and throws when forge is installed under none. */
  root?: string;
  /** Whether to emit the `forge db` rows: the digests in `static`, the lint, the replay and the types check in `runtime`. Defaults to `false`. */
  db?: boolean;
  /** Whether to emit the `runtime`-tier `db:queries` row, and which module declares the operations, `tests/query-budget.ts` by default; `watches` replaces the globs derived from `sources`. Defaults to `false`. */
  queryBudget?: boolean | { module?: string; watches?: readonly string[] };
  /** Whether to emit the `push`-tier `test:browser` row on Chromium. Defaults to `false`. */
  browser?: boolean;
  /** Whether to emit the `push`-tier `test:workerd` row. Defaults to `false`. */
  workerd?: boolean;
  /** Whether to emit the `push`-tier row for one Playwright project, `integration` under `true`. Defaults to `false`. */
  integration?:
    | boolean
    | {
        project?: string;
        label?: string;
        /** The suite's own dependencies, probed after the Playwright server, so an absent one fails the row from `runtime` up; give each a distinct `tool`, which the gate probes once per run. */
        requires?: StepRequirement | readonly StepRequirement[];
      };
  /** Omit, or pass `false`, to emit no JSX-pragma row. */
  jsx?: false | Omit<Partial<JsxCheckOptions>, "root">;
  /** Omit, or pass `false`, to emit no SSR-boundary row: which directories are browser-only is a repository's own rule. */
  ssrBoundary?:
    | false
    | (Omit<SsrBoundaryCheckOptions, "root"> & {
        /** Omit, or pass `false`, to emit no client-boundary row; nothing under `clientDirs` may import these at value. */
        serverDirs?: readonly string[] | false;
      });
  /** The import-boundary row's trees, none when omitted or `false`; `features: true` also reads `config/features.config.ts`. */
  importBoundary?: false | (Omit<ImportBoundaryCheckOptions, "root" | "features"> & { features?: boolean });
  /** Omit, or pass `false`, to emit no vendor-boundary row; its modules may import nothing beside it under its parent directory. */
  vendorDir?: string | false;
  /** Omit, or pass `false`, to emit no contrast row; `createAppContrastConfig` builds the usual one. */
  contrast?: false | Omit<ContrastCheckOptions, "root">;
  /** The design rows' options; omit, or pass `false`, to emit none. */
  design?: CloudflareWorkerDesignOptions | false;
  /** The markdown conventions to hold prose to; omit, or pass `false`, to emit no row. */
  markdown?: false | Omit<MarkdownCheckOptions, "root">;
  /** Omit, or pass `false`, to emit no unused-exports row; `sources` defaults to the preset's own and `config/`, and `exports` to none. */
  unusedExports?: false | Omit<Partial<UnusedExportsCheckOptions>, "root">;
  /** Omit, or pass `false`, to emit no reachable-files row; `sources` defaults to the preset's own and `config/`. */
  reachableFiles?: false | Omit<Partial<ReachableFilesCheckOptions>, "root">;
  /** Options of the red-proof rows, `sources` defaulting to the preset's own and its tests, and `since` read by `red-proof:unpushed` alone, `pushed` by default; `false` to emit neither. */
  redProof?: false | Omit<Partial<RedProofCheckOptions>, "root">;
}

/** The fields `createLibrarySteps` reads from the consuming package's `package.json`. @public */
export interface GatePackage {
  name: string;
  version: string;
  exports: ExportsMap;
  files: readonly string[];
}

/** What `createLibrarySteps` builds the library table from. @public */
export interface LibraryStepOptions {
  /** Repository root; every check resolves and reports its paths against it. */
  root: string;
  /** The consuming package's `package.json`, read for its name, version, `exports`, and `files`. */
  pkg: GatePackage;
  /** Directories linted. Defaults to `["src/"]`. */
  sources?: readonly string[];
  /** Test paths passed to `bun test`. Defaults to the whole project. */
  tests?: readonly string[];
  /** Merged over the exports config derived from `pkg`. */
  exports?: Omit<Partial<ExportsCheckOptions>, "root">;
  /** Merged over the jsx config derived from `root`. */
  jsx?: Omit<Partial<JsxCheckOptions>, "root">;
  /** Merged over the class-order config derived from `root`; `sources` defaults to `["src"]`. */
  classOrder?: Omit<Partial<ClassOrderCheckOptions>, "root">;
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
  /** Steps the `runtime` tier left untouched, which ran nothing and fail nothing. */
  untouched?: number;
  /** Steps that ran nothing because a pass on record answers for them. */
  reused?: number;
  /** Steps the selection resolved to. */
  selected: number;
  /** Steps the tier holds in total. */
  total: number;
  /** True when the selection was narrowed, so a green here is not the gate's. */
  scoped: boolean;
  /** The failing step and its position in the selection; absent when nothing failed. */
  failedAt?: { label: string; at: number };
  /** Wall-clock duration of the whole run. */
  ms: number;
  /** The tree a green, unscoped run judged; absent where the run can vouch for none. */
  tree?: string;
}

/** The record that clears a commit for a push: the whole `push` gate passed on it, or on the same tree before `forge release` committed it. */
export interface VerifiedCommit {
  tree: string;
  /** The digest of the forge package that cleared it. */
  forge: string;
  /** When the gate passed, its reused steps included, as an ISO 8601 instant. */
  passedAt: string;
}

/** One step's pass on the tree of the receipt that holds it. @internal */
export interface StepPass {
  /** The `HEAD` commit a `judgesChange` step read its change against. */
  base?: string | undefined;
  /** What the step's `stamp` answered when it passed. */
  stamp?: string | undefined;
  /** The tree the step ran on, when a release carried the pass over. */
  carriedFrom?: string;
}

/** Everything that must be equal for a recorded pass to answer for a run. @internal */
export interface ReceiptKey {
  /** `git write-tree` over the working tree, untracked files in and ignored ones out. */
  tree: string;
  /** The resolved gate root the steps ran in, since one repository can hold several. */
  root: string;
  /** A SHA-256 digest of the whole step table, every tier included. */
  table: string;
  /** A SHA-256 digest of the installed forge the steps ran on. */
  forge: string;
  /** The version of Bun the steps ran on. */
  bun: string;
}

/** The passes on record for one key. @internal */
export interface GateReceipt extends ReceiptKey {
  /** The highest tier a run over this key ended green at. */
  tier?: GateTier;
  /** Each passed step's pass, by label. */
  steps: Readonly<Record<string, StepPass>>;
  /** Labels last red under this key, whose pass on another tree answers for nothing here. */
  red?: readonly string[] | undefined;
}

/** The passes a release keeps from `HEAD`, and the tree they were recorded on. @internal */
export interface CarriedPasses {
  tree: string;
  passes: Readonly<Record<string, StepPass>>;
}

/** What the steps' stamps answer now, against the last passing ones. @internal */
export interface StampReadings {
  /** Each stamp that answered, by label. */
  recorded: Readonly<Record<string, string>>;
  /** Labels whose stamp differs from the last passing one, or could not be read. */
  stale: ReadonlySet<string>;
  /** Labels whose stamp threw. */
  unreadable: ReadonlySet<string>;
}

/** What one run adds to the record, and the step it takes away. @internal */
export interface GateRunRecord {
  passed: Readonly<Record<string, StepPass>>;
  /** The step that ran and was red. */
  failed?: string | undefined;
  /** The tier the run ended green at. */
  tier?: GateTier | undefined;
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

/** The tiers in ascending order. @public */
export const GATE_TIERS = ["static", "unit", "runtime", "push"] as const;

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

/** What a `config/steps.config.ts` exports as `stepsConfig` through `defineStepsConfig`. @public */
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

/** How a selected step runs: its whole command, or not at all because no pending change touches it or a pass on record answers for it. @public */
export type StepReach = "whole" | "untouched" | "reused";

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
  /** Judges only the change since `HEAD`, so while there is one its pass answers only under the same `HEAD`. */
  judgesChange?: true;
  /** A `push` run over a release's edits to a commit that holds this step's pass keeps it, whatever its `watches` say; `"restamped"` keeps it whatever its `stamp` says too, which a push alone can move. */
  releaseCarries?: true | "restamped";
  /** Runs in every run and keeps no pass, because it reads its tier, or reads or writes a file git ignores that no `stamp` names. */
  everyRun?: true;
}

/** A step run as an external process, reported from the tail of its captured output. @public */
export interface CommandStep extends StepBase {
  /** Executable followed by its arguments, resolved against the runner's `binDir` on `PATH`. */
  cmd: readonly [string, ...string[]];
  /** Lines of the step's captured output shown when it fails. */
  tail: number;
  /** Auto-fixing counterpart invoked by `--fix`. */
  fix?: readonly [string, ...string[]];
  /** Fails the step, naming each entry, when it exits with anything still in the TMPDIR the runner gave it. */
  leavesNoTemp?: boolean;
  /** Globs naming the TMPDIR entries the step keeps by design, which `leavesNoTemp` never reports. */
  tempCaches?: readonly string[];
  /** Asked for only under `--report`. */
  results?: StepResults;
  run?: never;
}

/** A machine-readable results file a command step writes into its TMPDIR, read before that TMPDIR is removed. @public */
export interface StepResults {
  /** Appended to `cmd` to make the tool write the file. */
  args: readonly string[];
  /** Set to the file's path. */
  env: string;
  /** The failing tests the file records, or `undefined` when it records no test result at all. */
  read: (text: string) => readonly TestFailure[] | undefined;
}

/** A step run in-process, reported from the findings it returns rather than from captured text. @public */
export interface CheckStep extends StepBase {
  run: () => CheckResult | Promise<CheckResult>;
  /** Auto-fixing counterpart invoked by `--fix`, called in-process like `run`. */
  fix?: () => void | Promise<void>;
  everyRun?: never;
  cmd?: never;
}

/** A check that runs in every run, and so may read the tier it runs at. @public */
export interface EveryRunCheckStep extends StepBase {
  run: (tier: GateTier) => CheckResult | Promise<CheckResult>;
  /** Auto-fixing counterpart invoked by `--fix`, called in-process like `run`. */
  fix?: () => void | Promise<void>;
  everyRun: true;
  cmd?: never;
}

/** One gate step: an external command, or a check the runner calls directly. @public */
export type Step = CommandStep | CheckStep | EveryRunCheckStep;

/** A resolved run plan: what `selectStepRuns` answers when a run may proceed. @public */
export interface SelectionPlan {
  /** The steps to run, in table order. */
  steps: readonly Step[];
  /** How each selected step runs, by label. */
  reach: Readonly<Record<string, StepReach>>;
  /** How many steps the tier holds in total — the denominator of the scoped banner. */
  total: number;
  /** True when fewer steps were selected than the tier holds or `changed` narrowed the run, so a green is not a gate green. */
  scoped: boolean;
}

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
  /** Each criterion's floor and name, keyed as `pairs[].criterion` names them, replacing forge's `CRITERION`. */
  criteria?: ContrastCheckOptions["criteria"];
  /** Measures `pairs` alone, dropping forge's `CONTRAST_PAIRS`. Defaults to `false`. */
  replacePairs?: boolean;
}
