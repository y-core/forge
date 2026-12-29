import type { Result } from "../../../result/types";
import type { FeatureManifest } from "../../curate/types";
import type { ModernCssRuleId } from "../../lint/types";
import type { ModernCssReportedId } from "../../lint/types";
/** What the asset-manifest check needs to find the emitted module and the tree it describes. @public */
export interface AssetManifestCheckOptions {
  /** Application root; both paths resolve against it. */
  root: string;
  /** Assets config path, relative to `root`. */
  assetConfig: string;
  /** The emitted module, relative to `root`. Defaults to `.forge/assets.ts`. */
  assetsPath?: string;
}

/** What the service-worker check needs to find the assets config and the record its build wrote beside the emitted module. @public */
export interface ServiceWorkerCheckOptions {
  /** Application root; both paths resolve against it. */
  root: string;
  /** Assets config path, relative to `root`. */
  assetConfig: string;
  /** The emitted module, relative to `root`, whose directory holds the record. Defaults to `.forge/assets.ts`. */
  assetsPath?: string;
}

/** What the asset-root check needs to find both halves of the coupling. @public */
export interface AssetRootCheckOptions {
  /** Application root; both config paths resolve against it. */
  root: string;
  /** Assets config path, relative to `root`. */
  assetConfig: string;
  /** Wrangler config path, relative to `root`. Defaults to `wrangler.jsonc`. */
  workerConfig?: string;
}

/** What the consumer `sources.css` check needs to find the app's imports, its stylesheet entries and the installed library. @public */
export interface ConsumerCssSourcesCheckOptions {
  /** Application root; every path resolves against it. */
  root: string;
  /** Assets config path, relative to `root`; each `css[].input` it names is judged. */
  assetConfig: string;
  /** The installed package whose `./<ns>/sources.css` exports are required, as the app imports it. */
  packageName: string;
  /** Directories walked for source files, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
}

/** An installed package: the directory holding its manifest, and the manifest's `exports`. @internal */
export interface InstalledPackage {
  dir: string;
  exports: ExportsMap;
}

/** One module of an installed package as the markup walk reads it: the package-relative files it value-imports, and the namespace its classes credit. @internal */
export interface ScannedModule {
  imports: readonly string[];
  markupNamespace: string | null;
}

/** What one run's markup walks share. @internal */
export interface MarkupScan {
  modules: Map<string, ScannedModule>;
  resolved: Map<string, string | null>;
}

/** What the deployment-exposure check needs to find the Worker config it reads intent from. @public */
export interface ExposureCheckOptions {
  /** Application root; the worker config path resolves against it. */
  root: string;
  /** Wrangler config path, relative to `root`. Defaults to `wrangler.jsonc`. */
  workerConfig?: string;
  /** What a key must do to satisfy the check. Defaults to `"stated"`. */
  require?: ExposurePosture;
}

/** What satisfies an exposure key: any explicit value under `"stated"`, only the value that keeps the Worker off the public internet under `"unroutable"`. @public */
export type ExposurePosture = "stated" | "unroutable";

/** What the compatibility-flag check needs to find the Worker configs it reads the runtime posture from. @public */
export interface CompatibilityCheckOptions {
  /** Application root; each worker config path resolves against it. */
  root: string;
  /** Every Wrangler config to judge, relative to `root` — the deployed Worker and any local one beside it. Defaults to `["wrangler.jsonc"]`. */
  workerConfigs?: readonly string[];
  /** The flags every deployment must carry at least; a `no_*` entry also refuses its own opposite. Defaults to forge's posture. */
  require?: readonly string[];
}

/** What the import-boundary check needs to know about the project. @public */
export interface ImportBoundaryCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories or source files nothing outside them may import at value, relative to `root`. */
  guarded: readonly string[];
  /** Directories walked for source files, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
  /** Sources exempt from the rule, each an exact root-relative path the walk reports (`src/router.tsx`, never a directory) mapped to a non-empty reason. */
  crossings?: ReadonlyMap<string, string>;
  /** This package's own name, so a self-import by published subpath is recognized as one. */
  packageName?: string;
  /** The `exports` map, verbatim from `package.json` — which subpaths are guarded is *derived* from it. */
  exports?: ExportsMap;
  /** The feature manifest's `features`; their directories under `sources` are guarded, and each may import only what it requires. */
  features?: FeatureManifest["features"];
}

/** An installed dependency's manifest path, its `forge.devOnly` subpaths and its export map. @internal */
export interface DevOnlyManifest {
  path: string;
  devOnly: readonly string[];
  exports: Readonly<Record<string, string | Readonly<Record<string, unknown>>>>;
}

/** What the dev-boundary check needs to know about the project. @public */
export interface DevBoundaryCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for source files, relative to `root`; a `!` entry leaves out what it names. Defaults to `["src"]`. */
  sources?: readonly string[];
  /** Worker config read for `main`. Defaults to `wrangler.jsonc`; omit the `main` rule by passing `null`. */
  workerConfig?: string | null;
  /** This repository's own dev-only trees, for a library that publishes them (forge: `src/testing`). */
  devOnlyDirs?: readonly string[];
  /** Dependencies whose `package.json` declares `forge.devOnly`; their subpaths become forbidden specifiers. */
  packages?: readonly string[];
  /** The only `imports` key an app may route `forge-dev` through; unset turns the rule off. */
  relaxAlias?: string;
}

/** The files behind the app's relaxation alias: the one a deploy resolves, and the one `forge cf dev` selects. @internal */
export interface RelaxPair {
  readonly alias: string;
  readonly strict: string;
  readonly dev: string | null;
}

/** What a bundle-drift check needs to know about the project. @public */
export interface BundleCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The TypeScript entry, relative to `root`. */
  entry: string;
  /** The committed bundle node loads, relative to `root`. */
  bundle: string;
  /** The command that regenerates the bundle, named in the banner and in every failure. */
  fixer: string;
}

/** One functional root's resolution: its named default, the value set that takes the other group, and its arbitrary-value groups. @public */
export interface RootRow {
  /** Group for a named value the design system did not enumerate; absent when the root takes no named value. */
  named?: string;
  /** Group for a bare integer value, where it differs from `named`; absent otherwise. */
  integer?: string;
  /** The enumerated minority values, and the group they take. */
  exceptions?: { values: readonly string[]; group: string };
  /** Group for an arbitrary value whose kind is not listed in `kinds`. */
  arbitrary?: string;
  /** Arbitrary-value kinds that resolve to something other than `arbitrary`. */
  kinds?: Readonly<Record<string, string>>;
}

/** The derived table: every static utility, every functional root, and the override edges between groups. @public */
export interface ClassGroupTable {
  statics: ReadonlyMap<string, string>;
  roots: ReadonlyMap<string, RootRow>;
  overrides: ReadonlyMap<string, readonly string[]>;
}

/** What the class-groups check needs to know about the project. @public */
export interface ClassGroupsCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The stylesheet the design system is compiled from, relative to `root`. */
  stylesheet: string;
  /** The generated module the derived table is committed to, relative to `root`. */
  table: string;
  /** The command that regenerates the table, named in its banner and in every failure. */
  fixer: string;
  /** `@utility` recipes whose payload is conditional, keyed into a slot no Tailwind utility reaches. */
  stateRecipes?: readonly string[];
}

/** What the class-order check needs to know about the project. @public */
export interface ClassOrderCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
}

/** What the changelog coverage check needs to know about the project. @public */
export interface ChangelogCoverageCheckOptions {
  /** Repository root, inside a git work tree; every path is relative to it. */
  root: string;
  /** The package name consumers import under, e.g. `@y-core/forge`. */
  packageName: string;
  /** The changelog whose `[Unreleased]` body must name each change. Defaults to `"CHANGELOG.md"`. */
  changelog?: string;
}

/** One change to the public surface between `HEAD` and the working tree. @public */
export interface SurfaceChange {
  change: "added" | "removed";
  /** A subpath change names the `exports` key; a name change names the identifier. */
  kind: "subpath" | "name";
  subject: string;
  /** The `exports` keys the change happened under. */
  subpaths: readonly string[];
}

/** A package's public surface: each `exports` key mapped to the names its barrel lets a consumer import. @public */
export type PublicSurface = ReadonlyMap<string, ReadonlySet<string>>;

/** What the doc-symbol check needs to know about the project. @public */
export interface DocSymbolsCheckOptions {
  /** Repository root; every path is relative to it. */
  root: string;
  /** The `exports` map, verbatim from `package.json`; each barrel's names resolve a cited symbol. */
  exports: ExportsMap;
  /** Markdown files and directories to read, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  docs: readonly string[];
  /** Source files and directories whose declarations resolve a cited name, test files excluded; an internal function a doc cites by path is real. */
  sources?: readonly string[];
  /** The changelog whose `[Unreleased]` body is read as well; omit to read none. */
  changelog?: string;
  /** The prefix release tags carry, e.g. `"v"`; a name the newest such tag reachable from `HEAD` exported resolves a changelog citation, since `[Unreleased]` names what it removes. With no such tag yet, none is read. */
  releaseTagPrefix?: string;
  /** Verb-prefixed names a document may cite though no barrel exports them, each mapped to why. */
  documentedNonExports?: ReadonlyMap<string, string>;
  /** Report each unresolved symbol as a warning rather than a failure, for the triage before a rollout. */
  reportOnly?: boolean;
}

/** One verb-prefixed identifier a document cites in an inline code span. @public */
export interface DocSymbolCitation {
  name: string;
  /** 1-based line of the span. */
  line: number;
}

/** What the test-import, constant-casing and fake-name checks need to know about the project. @public */
export interface SourceConventionCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
}

/** What the test-import check needs to know about the project. @public */
export interface TestImportsCheckOptions extends SourceConventionCheckOptions {
  /** Specs whose subject is a whole published surface, each mapped to why it reads the barrels. */
  exempt?: ReadonlyMap<string, string>;
}

/** What the class-token check needs to know about the project. @public */
export interface ClassTokensCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
  /** The stylesheet the design system is compiled from, relative to `root`. */
  stylesheet: string;
}

/** One string literal, with the line it opens on. */
export interface SourceLiteral {
  line: number;
  text: string;
}

/** What the co-location check needs to know about the project. @public */
export interface CoLocationCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for source modules, relative to `root`. */
  sources: readonly string[];
  /** Modules exempt from needing a co-located test, each `root`-relative posix path mapped to why. */
  exempt?: ReadonlyMap<string, string>;
}

/** One comment, its UTF-16 extent and the 1-indexed line it opens on. @public */
export interface CommentSpan {
  kind: "block" | "line";
  start: number;
  end: number;
  line: number;
  text: string;
}

/** What the comment-budget check needs to hold a source tree to `CODE_RULES.md` §5a. @public */
export interface CommentBudgetCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
  /** Files whose leading `//` run is an upstream license notice, each mapped to the attribution it carries. */
  licenses?: ReadonlyMap<string, string>;
  /** Also fail every `.ts`, `.tsx` and `.css` file in the git work tree that `sources` leaves unscanned. */
  coverTracked?: boolean;
  /** JSON file, relative to `root`, of how many `//` summaries on unexported helpers each file may still carry; the step's fixer only lowers it. */
  baseline?: string;
}

/** What the packaging check needs to judge a module against the published tarball. @public */
export interface PackagingCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for source modules, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
  /** The `files` array, verbatim from `package.json` — what the tarball carries is derived from it. */
  files: readonly string[];
  /** The `exports` map, verbatim from `package.json` — what a consumer can reach is derived from it. */
  exports: ExportsMap;
  /** Further entry modules, relative to `root` — a `bin` script is reachable without being an export. */
  entries?: readonly string[];
  /** Files the tarball must carry, relative to `root` — each must exist and survive the `files` array. */
  required?: readonly string[];
  /** The `scripts` map, verbatim from `package.json`; none may reach outside the checkout through `../`. */
  scripts?: Readonly<Record<string, string>>;
  /** `packageManager`, verbatim; a `bun@x.y.z` pin requires `engines.bun` to be `>=x.y.z`. */
  packageManager?: string;
  engines?: Readonly<Record<string, string>>;
  /** The packages `peerDependenciesMeta` marks optional; a published subpath may load one only through a dynamic `import()`. */
  optionalPeers?: readonly string[];
  /** The `exports` keys that exist to use an optional peer, so may import it statically, such as `./render/markdown/editor/client`. */
  peerSubpaths?: readonly string[];
}

/** A color scheme the theme is audited in. */
export type Mode = "light" | "dark";

/** One rule of a stylesheet, by its offsets in the source. */
export interface CssRule {
  /** The selector or at-rule prelude, trimmed. */
  readonly selector: string;
  /** Offset of the selector's first character. */
  readonly at: number;
  /** Offset of the body's first character. */
  readonly start: number;
  /** Offset of the closing brace, or the source's length where the rule is never closed. */
  end: number;
  /** The rules it is nested in, outermost first. */
  readonly ancestors: readonly CssRule[];
}

/** One `--foo: bar;` declaration, with where it was written. */
export interface Declaration {
  /** The declared value, whitespace-collapsed — e.g. `var(--gray-11)`. */
  value: string;
  /** 1-indexed line the declaration sits on. */
  line: number;
  /** Which stylesheet it came from, set by `mergeThemes` and absent when a single sheet was parsed. */
  file?: string;
}

/** Every declaration in each mode's block, keyed by property. */
export interface ParsedTheme {
  light: Map<string, Declaration>;
  dark: Map<string, Declaration>;
}

/** A contract row no contrast criterion binds, exempted at its step's value in each mode. */
export interface AcceptedRow {
  /** The custom property the exemption is about. */
  token: string;
  /** The role step it resolves through. */
  step: string;
  /** The value the step is exempted at, per mode. */
  value: Readonly<Record<Mode, string>>;
  /** The ratio to two places on each background it is measured against, per mode. */
  measured: Readonly<Record<Mode, Readonly<Record<string, number>>>>;
  /** Why no criterion binds, never empty. */
  reason: string;
}

/** One side of an audited pair — the token whose resolved color is measured. */
export interface ContrastSideInput {
  readonly token: string;
  /** The opacity the side is painted at, 0–1; a foreground is composited over its background before it is measured. */
  readonly alpha?: number;
}

/** One audited pair — foreground and background tokens judged against a criterion. */
export interface ContrastPairInput {
  readonly token: string;
  readonly criterion: string;
  readonly foreground: ContrastSideInput;
  readonly background: ContrastSideInput;
}

/** A success criterion and the ratio it demands. */
export interface ContrastCriterion {
  readonly floor: number;
  readonly name: string;
}

/** What the contrast check needs to know about the project. @public */
export interface ContrastCheckOptions {
  root: string;
  /** Directory of stylesheets, relative to `root`. */
  cssDir: string;
  /** The token layer, in import order, relative to `root` — a pair may span multiple files, read as one cascade. */
  tokenFiles: readonly string[];
  /** The mapping layer, checked by one rule specifically. */
  mappingFile: string;
  pairs: readonly ContrastPairInput[];
  /** Each criterion's floor and name, keyed as `pairs[].criterion` names them. */
  criteria: Readonly<Record<string, ContrastCriterion>>;
  /** Resolves the absolute path of an upstream palette stylesheet (e.g. Tailwind's `theme.css`); omit when no pair resolves through one. */
  palettePath?: () => string;
  /** Pairs the criteria do not bind, recorded with what they measure and why they are exempt. */
  accepted?: readonly AcceptedRow[];
}

/** How {@link findFadedText} reads a file: class strings in a script, or `@apply` in a stylesheet. @public */
export type FadeSyntax = "script" | "stylesheet";

/** One class token that paints below full strength, with what judging it reads. @public */
export interface FadeSite {
  line: number;
  token: string;
  /** Every class in the same string or `@apply`, the token included. */
  classes: readonly string[];
  /** The selectors of every block enclosing the `@apply`, outermost first; empty in a script. */
  preludes: readonly string[];
  /** The alpha it paints at, or `"unmeasurable"` for a value no number reads. */
  strength: number | "unmeasurable";
  /** Whether an `opacity-*` utility fades it, rather than a text color's alpha modifier. */
  opacity: boolean;
}

/** What {@link findFadedText} reads from one file. @public */
export interface FadedTextScan {
  sites: FadeSite[];
  /** A stylesheet string still open at the end of the file, which ends the scan where it opens. */
  unclosed?: { quote: string; line: number };
}

/** What the faded-text check reads. @public */
export interface FadedTextCheckOptions {
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
  /** The audited pairs; a foreground carrying an `alpha` holds a fade of that strength on that color. */
  pairs: readonly ContrastPairInput[];
}

/** Why a token could not be reduced to a color. */
export interface Unresolved {
  token: string;
  at: string;
  reason: string;
}

/** One pair measured in one mode. */
export interface Measurement {
  token: string;
  mode: Mode;
  criterion: string;
  floor: number;
  foreground: string | Unresolved;
  background: string | Unresolved;
  alpha?: number;
  ratio?: number;
}

/** A string literal that reads as a Tailwind class declaration. */
export interface ClassDeclaration {
  /** The literal as written, without its quotes. */
  literal: string;
  /** The tokens that made it read as classes: two or more that read as utilities, or at least one in a class position. */
  anchors: string[];
}

/** What the `@source` registration check needs to know about the project. @public */
export interface CssSourcesCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The component root whose every subdirectory must be scanned or registered, relative to `root`. */
  uiDir: string;
  /** Directory of stylesheets whose `@source` directives are read, relative to `root`. */
  cssDir: string;
  /** Source root swept for namespaces outside `uiDir` whose classes ship, relative to `root`. */
  sourceDir: string;
  /** README that must publish each `consumerScanned` line verbatim, relative to `root`. */
  readme: string;
  /** Directories under `uiDir` that emit no utility class, each mapped to the reason — a claim the registration sweep re-checks. */
  classFree?: ReadonlyMap<string, string>;
  /** Files, relative to `root`, whose class-shaped strings are quoted as data and never rendered, each mapped to the reason; the registration sweep skips them. */
  quotedClasses?: ReadonlyMap<string, string>;
  /** Directories under `uiDir` that declare classes but are opt-in, each mapped to the exact `@source` line an app must add. */
  consumerScanned?: ReadonlyMap<string, string>;
  /** The specifier a README's stylesheet `@import` line begins with. */
  packageName: string;
  /** The package.json map through which every shipped `sources.css` must be reachable. */
  exports: ExportsMap;
}

/** What the `@source` coverage check needs to know about the project. @public */
export interface CssCoverageCheckOptions {
  /** Application root, inside a git work tree; every reported path is relative to it. */
  root: string;
  /** The stylesheet whose `@source` declaration is read, relative to `root`. */
  stylesheet: string;
  /** Files and directories whose files that name a class must be covered, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
}

/** What the theme-token namespace check needs to know about the project. @public */
export interface CssTokensCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The stylesheet the design system is compiled from, relative to `root`. */
  stylesheet: string;
  /** Directory of stylesheets whose `@theme` blocks are read, relative to `root`. */
  cssDir: string;
}

/** A `<!-- rule:… -->` marker: the id as written, and where it was written. */
export interface RuleMarker {
  /** 1-indexed line the marker sits on. */
  line: number;
  /** The id exactly as written, including a malformed one. */
  id: string;
}

/** An `import { … } from "@y-core/forge/<subpath>"` the corpus writes. */
export interface BarrelImport {
  /** 1-indexed line the `import` keyword sits on. */
  line: number;
  /** The exports-map key form of the barrel — e.g. `./ui/core`. */
  subpath: string;
  symbols: string[];
}

/** A `--foo` custom property the corpus names, and where. */
export interface CustomPropertyCitation {
  /** 1-indexed line the token sits on. */
  line: number;
  /** The property including its leading `--`. For a family, the prefix without the trailing `-*`. */
  property: string;
  /** True when the corpus named a *family* (`--palette-*`) rather than one property. */
  family: boolean;
}

/** One class-shaped string literal and the line it starts on. */
export interface ClassLiteral {
  /** 1-indexed line the literal's opening quote sits on. */
  line: number;
  /** The literal's contents, quotes stripped. */
  text: string;
}

/** A class position the scan dropped because its span never closes. */
export interface SkippedClassPosition {
  /** 1-indexed line the position starts on. */
  line: number;
  /** The position as written: up to its opening bracket, or the line the unclosed literal opens on. */
  text: string;
}

/** The design-system facts the plugin's class-string rules resolve against. @public */
export interface DesignScale {
  /** The `--spacing` step size, verbatim — e.g. `0.25rem`. */
  spacingUnit: string;
  /** Every utility root whose named value is a multiple of `--spacing`, sign folded off. */
  spacingRoots: readonly string[];
  /** Every multiplier the scale enumerates, ascending. */
  spacingSteps: readonly string[];
  /** Every utility root that resolves a `--color-*` theme entry. */
  colorRoots: readonly string[];
  /** Every color token the theme declares, `--color-` stripped. */
  colorTokens: readonly string[];
}

/** What the design-scale check needs to know about the project. @public */
export interface DesignScaleCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The stylesheet the design system is compiled from, relative to `root`. */
  stylesheet: string;
  /** The generated module the derived scale is committed to, relative to `root`. */
  table: string;
  /** The command that regenerates the scale, named in its banner and in every failure. */
  fixer: string;
}

/** A node of the AST `candidatesToAst` returns; only the shapes a derivation reads are named. @public */
export interface CssNode {
  kind: string;
  property?: string;
  selector?: string;
  name?: string;
  params?: string;
  nodes?: readonly CssNode[];
}

/** The subset of Tailwind's design system forge's derivations call. @public */
export interface DesignSystem {
  candidatesToAst: (candidates: string[]) => readonly (readonly CssNode[] | null)[];
  candidatesToCss: (candidates: string[]) => readonly (string | null)[];
  parseCandidate: (candidate: string) => Iterable<{ kind: string; root: string; value?: { kind: string; value: string } | null }>;
  getClassList: () => readonly (readonly [string, unknown])[];
  utilities: { keys: (kind: "static" | "functional") => readonly string[] };
  theme: { entries: () => Iterable<readonly [string, { value: string }]> };
}

/** A package's `exports` map as it appears in `package.json`. */
export type ExportsMap = Record<string, { import?: string; types?: string; workerd?: string; bun?: string; node?: string } | string>;

/** A package's `imports` map as it appears in `package.json`, each value a target, `null` to exclude, a fallback array or a nested conditions object. @public */
export interface PackageImports {
  readonly [key: string]: string | null | readonly (string | PackageImports)[] | PackageImports;
}

/** A root tsconfig's effective `paths`, the absolute directory its targets resolve against, its absolute `baseUrl` or `null`, and the absolute root reported paths are relative to. @public */
export interface TsconfigPaths {
  readonly root: string;
  readonly paths: Readonly<Record<string, readonly string[]>>;
  readonly pathsBase: string;
  readonly baseUrl: string | null;
}

/** What the exports check needs to know about the project. @public */
export interface ExportsCheckOptions {
  /** Application root; every path is resolved against it, and reported relative to it. */
  root: string;
  /** The package name consumers import under, e.g. `@y-core/forge`. */
  packageName: string;
  /** The `exports` map, verbatim from `package.json`. */
  exports: ExportsMap;
  /** The `files` array, verbatim from `package.json`. */
  files: readonly string[];
  /** Directory scanned for source barrels, relative to `root`. Defaults to `"src"`. */
  sourceDir?: string;
  /** Further subpaths whose runtime import is skipped because loading them touches DOM globals. */
  browserOnly?: readonly string[];
  /** Subpaths that intentionally export no value, because they mutate globals or register once. */
  sideEffectOnly?: readonly string[];
  /** Barrels that are intentionally unpublished because every symbol is `@internal`. */
  sealedInternal?: readonly string[];
  /** Directories of non-module assets whose every member must resolve for a consumer. */
  assetDirs?: readonly { dir: string; extension: string }[];
}

/** What the barrel-discipline check walks: the `mod.ts` barrels under `sources`, judged against the package's `exports` map. @public */
export interface BarrelDisciplineCheckOptions {
  root: string;
  exports: ExportsMap;
  packageName?: string;
  sources?: readonly string[];
}

/** A name a module exports as another binding of its own, by an export clause or default (`binding`) or by `export const` (`value`). @internal */
export interface ExportAlias {
  exported: string;
  local: string;
  line: number;
  kind: "binding" | "value";
}

/** The module and name an export is traced back to; `external` when the module is a package rather than a file. @internal */
export interface SymbolOrigin {
  module: string;
  name: string;
  external: boolean;
}

/** How the origin trace reads a file's source and resolves an import specifier to the files it names. @internal */
export interface OriginLookup {
  read: (file: string) => string | undefined;
  resolve: (file: string, specifier: string) => readonly string[];
}

/** One name a barrel exports: its re-export specifier and targets, where it is passed on from (`source`), and the symbol it is (`identity`). @internal */
export interface BarrelEntry {
  name: string;
  line: number;
  specifier: string | null;
  targets: readonly string[];
  source: SymbolOrigin;
  identity: SymbolOrigin;
}

/** A barrel, whether the exports map publishes it, and every name it exports. @internal */
export interface BarrelSurface {
  barrel: string;
  published: boolean;
  entries: readonly BarrelEntry[];
}

/** A module outside an unpublished barrel's directory that imports a file the barrel owns, and the file it imports. @internal */
export interface BarrelImporter {
  file: string;
  line: number;
  target: string;
}

/** What the JSX check needs to know about the project. @public */
export interface JsxCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for `.tsx` files, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
  /** Pragmas every shipped `.tsx` file must state, each as a block comment of its own among those opening the file, matched exactly; defaults to forge's own pair. */
  pragmas?: readonly string[];
}

/** What the menu-naming check walks. @public */
export interface MenuNamingCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for modules rendering menus, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
}

/** What the cross-engine-tags check walks. @public */
export interface CrossEngineTagsCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked for `*.browser.ts` specs, relative to `root`. Defaults to `["src"]`. */
  sources?: readonly string[];
}

/** One top-level `describe` or `test` of a browser spec, a top-level `for` loop's own included. @public */
export interface CrossEngineUnit {
  /** 1-indexed line the call opens on. */
  line: number;
  /** Offsets of the unit's text in the comment-blanked source, end exclusive. */
  start: number;
  end: number;
  /** Offsets of its `{ tag: "@cross-engine" }` argument, or `null` when untagged. */
  tag: { start: number; end: number } | null;
}

/** What the stub-globals check compares: the private declaration stubs against the shipped modules. @public */
export interface StubGlobalsCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** The `.d.ts` files or directories the repository type-checks against and does not ship. */
  stubs: readonly string[];
  /** Globals a stub declares that a consumer's real runtime types declare as well, such as `Bun` or `process`. */
  shared: readonly string[];
  /** The shipped trees, relative to `root`; a `!` entry drops a subtree. */
  sources: readonly string[];
}

/** What the declared-imports check walks, judged against the root `package.json` and its `tsconfig*.json` `paths`. @public */
export interface DeclaredImportsCheckOptions {
  root: string;
  /** Directories or files walked for modules, relative to `root`; a `!` entry drops a subtree. */
  sources: readonly string[];
}

/** Where an entry point is declared. @internal */
export type EntryPointKind =
  | "package-exports"
  | "package-imports"
  | "package-bin"
  | "package-main"
  | "package-script"
  | "worker-main"
  | "lint-plugin"
  | "app-module"
  | "loaded-directory"
  | "listed"
  | "test-source"
  | "playwright"
  | "tsconfig";

/** A module a runtime or tool loads without another scanned module importing it. @internal */
export interface EntryPoint {
  /** Repo-relative path of the loaded module. */
  file: string;
  kind: EntryPointKind;
  /** Repo-relative manifest, config or app root that declares it. */
  declaredIn: string;
}

/** What `validateReachableFiles` judges: the modules, the entry files, the marked files and the import edges between them. @internal */
export interface ReachableFilesInput {
  judged: readonly string[];
  entries: readonly string[];
  marked: readonly string[];
  edges: (file: string) => readonly string[];
}

type PlaywrightPatterns = string | RegExp | readonly (string | RegExp)[];

/** The fields of a Playwright config that name the files it loads. @internal */
export interface PlaywrightEntryConfig {
  testDir?: string;
  testMatch?: PlaywrightPatterns;
  testIgnore?: PlaywrightPatterns;
  globalSetup?: string | readonly string[];
  globalTeardown?: string | readonly string[];
  projects?: readonly { testDir?: string; testMatch?: PlaywrightPatterns; testIgnore?: PlaywrightPatterns }[];
}

/** What `validate-reachable-files` sends the Playwright probe on stdin. @internal */
export interface PlaywrightProbeRequest {
  root: string;
  configFile: string;
  files: string[];
}

/** The probe's one stdout line: the config's entries, or why it could not be loaded. @internal */
export type PlaywrightProbeAnswer = Result<EntryPoint[], string>;

/** What `checkReachableFiles` judges and the entry points it walks from. @public */
export interface ReachableFilesCheckOptions {
  root: string;
  /** Directories or files whose every module must be reached, relative to `root`; a `!` entry drops a subtree. */
  sources: readonly string[];
  /** Modules a loader imports by default, relative to each app root: `root` and every directory under `sources` holding a `package.json` or a wrangler config. */
  appModules?: readonly string[];
  /** Directories, relative to `root`, whose every non-test module a loader imports. */
  loadedDirectories?: readonly string[];
  /** Further entry files relative to `root`, read when the step runs; a throw is reported as a finding. */
  listEntries?: () => readonly string[];
  /** Playwright config modules relative to `root`, each imported for its `default`. Defaults to `["playwright.config.ts"]`. */
  playwrightConfigs?: readonly string[];
}

/** What the unused-exports check scans, and the published entries, lint config and baseline it reads. @public */
export interface UnusedExportsCheckOptions {
  root: string;
  sources: readonly string[];
  exports: ExportsMap;
  packageName?: string;
  lintConfig?: string;
  baseline?: string;
}

/** How a line was classified; a `fence`, `frontmatter` or `indented-code` line is never rewritten. @public */
export type MarkdownLineKind =
  | "blank"
  | "frontmatter"
  | "fence"
  | "fence-marker"
  | "heading"
  | "setext-underline"
  | "thematic-break"
  | "blockquote"
  | "html"
  | "indented-code"
  | "table"
  | "list-item"
  | "paragraph";

/** A fenced code block, from its opening marker to its closing one, both 1-indexed and inclusive. @public */
export interface FenceSpan {
  start: number;
  end: number;
  /** The run of backticks or tildes the fence opened with. */
  marker: string;
  /** Leading whitespace of the opening marker. */
  indent: string;
  /** The info string as written — the language tag, or `""` for a bare fence. */
  info: string;
}

/** One row of a table, split into its raw cell texts. @public */
export interface TableRow {
  line: number;
  kind: "header" | "delimiter" | "body";
  cells: readonly string[];
}

/** A GFM table: a header row, its delimiter row, and the body rows under them. @public */
export interface TableBlock {
  start: number;
  end: number;
  indent: string;
  rows: readonly TableRow[];
}

/** One list item, with the items nested under it. @public */
export interface ListItem {
  line: number;
  /** Last line belonging to this item, including its continuations and children. */
  end: number;
  /** Columns of leading whitespace before the marker. */
  indent: number;
  /** The marker as written — `-`, `*`, `+`, or `1.` / `1)`. */
  marker: string;
  ordered: boolean;
  /** Column the item's content starts at, which is the indent its children are expected to hold. */
  contentColumn: number;
  children: readonly ListItem[];
}

/** An ATX or setext heading. @public */
export interface Heading {
  line: number;
  level: number;
  text: string;
  setext: boolean;
}

/** A block the blank-line rule applies to, at the top level of the document. @public */
export interface BlockSpan {
  kind: "heading" | "fence" | "table" | "list" | "blockquote";
  start: number;
  end: number;
}

/** One markdown document, classified line by line. @public */
export interface MarkdownDoc {
  lines: readonly string[];
  /** Parallel to `lines`, 0-indexed. */
  kinds: readonly MarkdownLineKind[];
  /** 1-indexed inclusive span of the YAML frontmatter, when the document opens with one. */
  frontmatter?: { start: number; end: number };
  fences: readonly FenceSpan[];
  tables: readonly TableBlock[];
  /** The top-level list items; nested ones hang off `children`. */
  lists: readonly ListItem[];
  headings: readonly Heading[];
  blocks: readonly BlockSpan[];
  /** 1-indexed line of a fence opened and never closed, which runs to the end of the document. */
  unclosedFence?: number;
  /** Whether the source used CRLF line endings, which `lines` holds stripped. */
  crlf?: boolean;
}

/** Which delimiters emphasis is written with. @public */
export interface EmphasisRule {
  strong: "**" | "__";
  em: "_" | "*";
}

/** How code fences are written, and what their info strings must say. @public */
export interface FenceRule {
  style: "backtick" | "tilde";
  /** Reports a fence with no language, which no fixer can guess. */
  requireLanguage: boolean;
  /** Info strings rewritten to the corpus's majority spelling, e.g. `typescript` → `ts`. */
  aliases: Readonly<Record<string, string>>;
}

/** How much trailing whitespace survives. @public */
export interface TrailingWhitespaceRule {
  /** Width of a hard line break to preserve; every other trailing run is trimmed. */
  allowHardBreak: number;
}

/** Where over-long lines are reported, and how loudly. @public */
export interface LineLengthRule {
  limit: number;
  level: "fail" | "warn";
  /** Path prefixes the rule applies to; absent, it applies everywhere. */
  scope?: readonly string[];
  /** Line kinds the limit does not bind — a line whose width is not the author's to choose. */
  exempt?: readonly LineLengthExemption[];
}

/** A line kind the wrap limit does not bind. @public */
export type LineLengthExemption = "link" | "table" | "heading" | "fence";

/** The house markdown conventions, every key optional and accepting `"off"`. @public */
export interface MarkdownRules {
  /** Collapse table cell padding to one space per side. */
  tables?: "compact" | "off";
  bulletMarker?: "-" | "*" | "+" | "off";
  orderedMarker?: "." | ")" | "off";
  /** Indent a nested list item to its parent's content column. */
  listIndent?: "content-column" | "off";
  emphasis?: EmphasisRule | "off";
  fence?: FenceRule | "off";
  hardTabs?: "forbid" | "off";
  trailingWhitespace?: TrailingWhitespaceRule | "off";
  thematicBreak?: "---" | "***" | "___" | "off";
  /** Which link form the corpus is written in, the other one reported and never rewritten; under `"reference"` only an inline link to a document is reported. */
  linkStyle?: "inline" | "reference" | "off";
  /** Reports, without fixing, a URL written without `<>` or a link. */
  bareUrls?: "warn" | "fail" | "off";
  /** Reports, without fixing, a second level-1 heading. */
  singleH1?: boolean;
  /** Block kinds that must be surrounded by a blank line. */
  blankLineAround?: readonly BlockSpan["kind"][] | "off";
  lineLength?: LineLengthRule | false;
  /** Reports, without fixing, a backslash-escaped backtick outside a code span. */
  escapedBackticks?: "fail" | "off";
}

/** Every rule resolved, with the library defaults applied. @public */
export type ResolvedMarkdownRules = Required<Omit<MarkdownRules, "lineLength">> & { lineLength: LineLengthRule | false };

/** What the markdown check needs to know about the project. @public */
export interface MarkdownCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. Defaults to `["src"]`. */
  sources?: readonly string[];
  /** Further subtrees or files to exclude — generated trees another tool owns the bytes of. */
  exclude?: readonly string[];
  /** Overrides of the house conventions; every key is optional. */
  rules?: MarkdownRules;
}

/** One rule a path is not yet held to, and the task that owes the migration. @public */
export interface DeferredFinding {
  /** Repo-relative file, or the directory prefix, the deferral covers. */
  path: string;
  ruleId: ModernCssRuleId;
  /** The ledger task that closes it, never empty. */
  owner: string;
}

/** One modern-platform rule violated at one place. @public */
export interface ModernCssFinding {
  /** Repo-relative path of the file the violation sits in. */
  file: string;
  line: number;
  ruleId: ModernCssReportedId;
  detail: string;
}

/** What a source file's modern-CSS scan needs from the rest of the scanned tree. @public */
export interface ModernCssSourceContext {
  /** A scanned stylesheet carries `@view-transition { navigation: auto; }`, which animates every cross-document navigation. */
  crossDocumentTransition: boolean;
}

/** A declaration block — one with no nested block of its own — and the at-rules enclosing it. @public */
export interface CssBlock {
  /** The selector or at-rule prelude, whitespace collapsed. */
  prelude: string;
  /** The text between the braces. */
  body: string;
  /** Offset of the first character of `body`. */
  start: number;
  /** The preludes of every enclosing block, outermost first. */
  ancestors: string[];
}

/** What the modern-CSS check needs to know about the project. @public */
export interface ModernCssCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
  /** The shrink-only deferral list; none when omitted. */
  deferred?: readonly DeferredFinding[];
}

/** Whether an edge survives type erasure, a `type` edge existing only in the type checker. */
export type EdgeKind = "value" | "type";

/** One import site: a single specifier as it appears in one file. */
export interface ImportRef {
  /** 1-indexed line, for the failure message. */
  line: number;
  /** The specifier exactly as written. */
  specifier: string;
  /** `type` only when every binding at this site is type-only. */
  kind: EdgeKind;
}

/** One name an import or re-export takes from its target module. @internal */
export interface ImportedName {
  /** As the target exports it: `default` for a default import, `*` for a `* as` namespace. */
  name: string;
  /** The local binding, or for a re-export the name this module exports it under. */
  alias: string;
  typeOnly: boolean;
  /** 1-indexed line of this member within its clause, which can differ from the site's. */
  line: number;
}

/** One import, re-export, dynamic import or `require()` site, with the names it takes from its target. @internal */
export type ImportBinding =
  | { form: "import" | "reexport"; line: number; specifier: string; names: readonly ImportedName[] }
  | { form: "reexport-all"; line: number; specifier: string; typeOnly: boolean }
  | { form: "whole-module"; line: number; specifier: string }
  | { form: "dynamic-prefix"; line: number; specifier: string };

/** What a non-relative specifier resolves through: the `imports` map, the self-import subpaths and the tsconfig aliases. @internal */
export interface ModuleResolution {
  /** Absolute repo root; every resolved file is relative to it. */
  root: string;
  imports: PackageImports;
  /** Self-import specifier to repo file, as `publishedSubpaths` returns it. */
  published: ReadonlyMap<string, string>;
  aliases: TsconfigPaths;
}

/** A specifier as written in one repo-relative file. @internal */
export interface SpecifierSite {
  file: string;
  specifier: string;
}

/** A `new URL("<specifier>", import.meta.url)` in a module, naming a file relative to it. @internal */
export interface ModuleUrlRef {
  line: number;
  specifier: string;
}

/** One name a module exports, at the line that names it. @internal */
export interface ExportedName {
  name: string;
  line: number;
}

/** A name a module re-exports from its targets; `imported` is `"*"` for `export * as`. @internal */
export interface ReexportLink {
  exported: string;
  imported: string;
  targets: readonly string[];
  line: number;
}

/** One use a module makes of its targets' exports; `name` `"*"` uses every one. @internal */
export interface ExportUse {
  name: string;
  targets: readonly string[];
}

/** A module's exports and its edges, each specifier resolved to repo files. @internal */
export interface ModuleLinks {
  path: string;
  own: readonly ExportedName[];
  reexports: readonly ReexportLink[];
  stars: readonly string[];
  uses: readonly ExportUse[];
}

/** The modules whose exports every consumer may reach, and the modules whose exports are judged. @internal */
export interface UnusedExportScope {
  roots: ReadonlySet<string>;
  judged: ReadonlySet<string>;
}

/** An export no other module imports. @internal */
export interface UnusedExport {
  file: string;
  name: string;
  line: number;
}

/** The baseline file and the export names it holds per file. @internal */
export interface HeldUnusedExports {
  path: string;
  held: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Where a lint config lets a default export stand: its ignored globs, the rule's top-level state and each override that sets it. @internal */
export interface DefaultExportPolicy {
  ignore: readonly string[];
  base: boolean;
  overrides: readonly { files: readonly string[]; on: boolean }[];
}

/** A file handed to the graph builder, already read by the caller. */
export interface SourceFile {
  /** Repo-relative posix path, e.g. `src/ui/core/card.tsx`. */
  path: string;
  source: string;
}

/** One namespace-to-namespace edge, as observed across every contributing site. */
export interface ObservedEdge {
  /** `value` if any contributing site was a value import; `type` only if all of them were. */
  kind: EdgeKind;
  /** A site consistent with `kind`, chosen at the kind finally reported. */
  file: string;
  /** 1-indexed line within `file`. */
  line: number;
}

/** The graph as declared: the primitive set, the leaf set, and every intended edge. */
export interface DeclaredGraph {
  /** Namespaces exempt as an import *target*; an edge out of one is a closure violation. */
  primitives: readonly string[];
  /** Namespaces declared to have no cross-namespace edge at all. */
  leaf: readonly string[];
  /** Source namespace → target namespace → the declared kind. */
  edges: Record<string, Record<string, EdgeKind>>;
  /** Source namespace → target namespace → the only target files its imports may reach, repo-relative with their extension. */
  modules?: Record<string, Record<string, readonly string[]>>;
}

/** The ways the observed tree and the declaration can disagree. */
export type GraphFindingKind =
  | "undeclared-edge"
  | "absent-edge"
  | "leaf-edge"
  | "kind-mismatch"
  | "primitive-escape"
  | "unknown-namespace"
  | "module-edge";

/** One disagreement, with the site that proves it where the observed tree supplies one. */
export interface GraphFinding {
  kind: GraphFindingKind;
  /** The source namespace, or the namespace the declaration names. */
  from: string;
  /** The target namespace, absent only when the finding is about `from` alone. */
  to?: string;
  /** Repo-relative path of the first offending site. */
  file?: string;
  /** 1-indexed line within `file`. */
  line?: number;
  /** Reason and remedy, ready to print after the caller's subject. */
  detail: string;
}

/** The ways the document can carry an enumeration the data files or a namespace's README own. */
export type EnumerationFindingKind = "composes-table" | "classification-column" | "catalog-table";

/** One enumeration finding, whose fixed remedy the caller emits. */
export interface EnumerationFinding {
  kind: EnumerationFindingKind;
  /** 1-indexed. */
  line: number;
}

/** What the namespace-graph check needs to know about the project. @public */
export interface NamespaceGraphCheckOptions {
  root: string;
  /** The `exports` map, verbatim from `package.json` — the namespace set is *derived* from it. */
  exports: ExportsMap;
  /** This package's own name, so a self-import by published subpath is recognized as one. */
  packageName?: string;
  /** The declared graph: primitives, leaf namespaces, and every edge with its kind. */
  graph: DeclaredGraph;
  /** Source root walked for imports, relative to `root`. Defaults to `"src"`. */
  sourceDir?: string;
  /** Unpublished barrels that are still namespaces for layering purposes. */
  sealedInternal?: readonly string[];
  /** Source files no namespace owns, relative to `root`; any other fails, since an edge through it is unseen. */
  ownerless?: readonly string[];
  /** Governing document guarded against a returning enumeration, relative to `root`; omit to skip the guard. */
  enumerationDoc?: string;
}

/** What the SSR-boundary check needs to know about the project. @public */
export interface SsrBoundaryCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** The browser-only directories, relative to `root` — nothing outside them may import from within one, directly or through any chain of imports. */
  clientDirs: readonly string[];
  /** Directories walked for source files, relative to `root`; a `!`-prefixed entry leaves a tree out. */
  sources: readonly string[];
  /** Basenames permitted to cross the boundary; the registration entry points. */
  entryPoints: readonly string[];
  /** This package's own name, so a self-import by published subpath is recognized as one. */
  packageName?: string;
  /** The manifest's `exports` map, read for the subpaths that reach the browser runtime. */
  exports?: ExportsMap;
}

/** A `package.json` reduced to what the Node-reached exports are derived from. @public */
export interface NodeManifest {
  exports: ExportsMap;
  /** The forge declarations; `node` lists every subpath a Node process imports rather than a Worker or Bun. */
  forge?: { node?: readonly string[] };
}

/** One generated bundle derived from a `forge.node` export. @public */
export interface NodeBundle {
  /** The gate row that rebuilds it. */
  label: string;
  /** The export's `types` source, relative to the root. */
  entry: string;
  /** The export's `node` target, or its `import` where it has none, relative to the root. */
  bundle: string;
  /** Every file whose edit can change the bundle: the entry's relative-import closure and the bundle itself. */
  watches: readonly string[];
}

/** Where the bundle-shadow check looks for relative imports. @public */
export interface BundleShadowCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories or files scanned for `.ts` and `.tsx` sources, relative to `root`; a `!` prefix excludes one. */
  sources: readonly string[];
}

/** What the node-exports check needs to know about the package. @public */
export interface NodeExportsCheckOptions {
  exports: ExportsMap;
  /** The `forge.node` declaration, verbatim. */
  node: readonly string[];
  /** The command that regenerates every bundle, named in each finding it fixes. */
  fixer: string;
}

/** Where the committed ICC module and the profile it is generated from live. @internal */
export interface IccProfileCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** The `.icc` profile the module embeds, relative to `root`. */
  profile: string;
  /** The generated module the profile is committed to, relative to `root`. */
  module: string;
  /** The command that regenerates the module, named in its banner and in every failure. */
  fixer: string;
}

/** The part of an esbuild metafile the dev-bundle check reads: what each input imports, and each output's inputs with the bytes each contributed. @public */
export interface BundleMetafile {
  inputs: Record<string, { imports: readonly { path: string }[] }>;
  outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }>;
}

/** What the secrets-config and stray-secret-files rows read: the app root, its wrangler config and its secrets declaration. @public */
export interface SecretsCheckOptions {
  /** Application root; every reported path is relative to it. */
  root: string;
  /** Worker config judged, and beside which stray files are sought. Defaults to `wrangler.jsonc`. */
  workerConfig?: string;
  /** The secrets declaration module. Defaults to `src/app/secrets.ts`, whose absence skips the declaration's half. */
  module?: string;
}

/** What the static secrets-boundary row scans: Worker-reachable source, with `!`-prefixed exclusions, and the manifest a bare specifier is read against. @public */
export interface SecretsBoundaryCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Directories walked, relative to `root`, a `!` entry excluding one. Defaults to `["src", "!src/tooling"]`. */
  sources?: readonly string[];
  /** This package's own name, so a self-import by published subpath is recognized as one. Defaults to `<root>/package.json`'s `name`. */
  packageName?: string;
  /** The manifest's `exports` map, read for the subpaths that reach a secret fixture or tooling. Defaults to `<root>/package.json`'s `exports`. */
  exports?: ExportsMap;
}

/** Bundles a Worker entry, given relative to `root`, as wrangler would, and returns its metafile. @public */
export type WorkerBundler = (root: string, entry: string) => Promise<BundleMetafile>;

/** What the dev-bundle check needs to know about the project. @public */
export interface DevBundleCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Worker config read for `main`. Defaults to `wrangler.jsonc`. */
  workerConfig?: string;
  /** Dependencies whose `package.json` declares `forge.devOnly`; the directories their subpaths export from are forbidden. */
  packages?: readonly string[];
  /** Replaces the esbuild run. */
  bundler?: WorkerBundler;
}

/** Where the query-budget check finds the operations to measure. @public */
export interface QueryBudgetCheckOptions {
  /** Application root; the module resolves against it, and `openTestD1` opens over it where the declaration opens no database. */
  root: string;
  /** The module exporting `queryBudgets`, relative to `root`. Defaults to `tests/query-budget.ts`. */
  module?: string;
}

/** What the app-barrels check walks. @public */
export interface AppBarrelsCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Files and directories to scan, relative to `root`; a `!`-prefixed entry excludes a subtree. */
  sources: readonly string[];
}

/** One shell command line of a file, its backslash continuations joined. @internal */
export interface ShellLine {
  command: string;
  /** The 1-based line the command starts on. */
  line: number;
}

/** One command line of a workflow or action file, with the key whose value holds it. @internal */
export interface WorkflowLine extends ShellLine {
  key: string;
}

/** What the deploy-unarmed check reads. @public */
export interface DeployUnarmedCheckOptions {
  /** Repository root; every reported path is relative to it. */
  root: string;
  /** Worker config judged; defaults to `wrangler.jsonc`; `null` judges the shell and the deploy command lines alone. */
  workerConfig?: string | null;
  /** The environment a deploy from this shell inherits; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** What one upgrade request learned about a Playwright server. @internal */
export type PlaywrightServerStatus = { state: "ready" } | { state: "unreachable"; reason: string } | { state: "mismatch"; server: string };

/** What the config-file check reads. @public */
export interface ConfigFileCheckOptions {
  /** Repository root; the check reads the `*.config.ts` files directly under its `config/`. */
  root: string;
  /** Also hold `.oxlintrc.json`, `.oxfmtrc.json` and `tsconfig.json` to forge's application bases, `tsconfig.node.json` to extending `./tsconfig.json` with an `include` of its own and nothing else, `tsconfig.config.json` to extending it with only `@y-core/forge/tooling/build-time` in `types` and an `include` covering `config/`, `scripts/` and `playwright.config.ts` that neither other program covers, the manifest's toolchain pins to forge's, and `bunfig.toml` to an `[install] minimumReleaseAge` of at least three days; without it, every root tsconfig sets `types: []`. */
  baseline?: boolean;
  /** Repository-relative files a tool writes into `config/`, the only files there besides modules. Defaults to `CONFIG_STATE_FILES`. */
  stateFiles?: readonly string[];
  /** Repository-relative directories under `config/` a tool writes, whose contents are its own. Defaults to `CONFIG_STATE_DIRS`. */
  stateDirs?: readonly string[];
  /** The table runs `validate-markdown`, so `.oxfmtrc.json` must ignore `**\/*.md`. */
  markdown?: boolean;
  /** The subpaths `forge.node` lists; `playwright.config.ts` reaches forge only through one, by specifier or by its source directory. */
  nodeSubpaths?: readonly string[];
  /** Repository-relative tsconfigs that compile Worker code: no file one reaches, and none of its `types`, may name `@y-core/forge/testing/node` or `@y-core/forge/tooling/build-time`. Defaults to `["tsconfig.json"]` under `baseline`, and to none without it. */
  workerPrograms?: readonly string[];
}
