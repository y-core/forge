export { renderCanon } from "./catalogue/render"; // warden-allow plain-language-us-spelling-code — names the `warden catalogue` command or its `CATALOGUE.md`
export { createWardenCommands } from "./cli/commands";
export { createCatalogueCommand } from "./cli/catalogue"; // warden-allow plain-language-us-spelling-code — names the `warden catalogue` command or its `CATALOGUE.md`
export {
  listNativeBindings,
  DEFAULT_ARCH,
  readDeclaredVersion,
  listNativeExecutables,
  readInstalledVersion,
  installNativeBindings,
} from "./cli/natives";
export type { Subject } from "./cli/show";
export { printExample, SUBJECTS } from "./cli/show";
export { chunkDocument, parseFrontmatter, parseHeadings, extractProse, extractRuleClauses } from "./corpus/chunk";
export { hashFnv1a } from "./corpus/hash";
export { deriveChunkId, deriveHeadingSlug, parseCorpusId, deriveSourceId } from "./corpus/ident";
export type { Resolution } from "./corpus/relate";
export { readHeaderBlock, extractRelations, resolveCitation, resolveDoc } from "./corpus/relate";
export type { Audience, DependencyOptions } from "./corpus/dependency";
export { readAudience, resolveDependencyRoot, resolveLibraryDocsDir, resolveLibraryRoot, listLibrarySources } from "./corpus/dependency";
export { listCanonSources, discoverCorpusSources, listLocalSources, deriveRepoRelativePath } from "./corpus/source";
export type { DuplicateCategory, DuplicateCheckOptions, DuplicatePair } from "./gate/duplicates";
export { checkDuplicates, findDuplicatePairs } from "./gate/duplicates";
export { createCheckCommand } from "./cli/check";
export { createRulesCommand } from "./cli/rules";
export type { WardenCheckOptions } from "./gate/warden";
export { checkWarden } from "./gate/warden";
export type { BuildReport } from "./index/build";
export { buildCorpusIndex, loadCorpusDocuments } from "./index/build";
export { openDatabase } from "./index/db";
export { SCHEMA } from "./index/schema";
export type { Related } from "./index/unresolved";
export { listUnresolvedRelations } from "./index/unresolved";
export { canonDir, claudeRoot, deriveLibraryPrefix, readPackageName, resolveRepoRoot, rulesCanonRoot, walkUpToRepo, wardenRoot } from "./paths";
export type { CheckedRule, CheckFinding, CheckOptions, CheckReport } from "./rules/check";
export { compileDetector, buildRgArgv, matchRulePatterns } from "./rules/check";
export { defineDetectorExcludes, defineRules } from "./rules/define";
export type { RuleSourcesOptions } from "./rules/load";
export { loadRuleSources, registerTrees, listRuleDocuments } from "./rules/load";
export { collectMarkers } from "./rules/markers";
export { buildRegister } from "./rules/resolve";
export { classifyRuleDetectors, computeRuleStats } from "./rules/stats";
export type {
  AllowMarkerProblem,
  DetectorClass,
  DetectorExclude,
  DetectorExcludes,
  DetectorKind,
  RegisteredRule,
  RegisterProblem,
  RgDetector,
  RgExample,
  RuleDetector,
  RuleEntry,
  RuleMarkerScan,
  RuleMarkerSite,
  RuleOrigin,
  RuleRationale,
  RuleSource,
  RuleStats,
  SplitRuleMarker,
} from "./rules/types";
export { checkSyncDrift, checkAgents, checkBoundary, checkFiles, checkGit, checkPlacement, checkTree, MUST_IGNORE } from "./sync/check";
export { type KindSource, readKind, resolveKind, resolveKindSource } from "./sync/kind";
export { writeSeedFiles, listSeedFiles } from "./sync/seed";
export {
  mergeLayeredTree,
  mergeOverlay,
  renderCorpusFile,
  applySyncPlan,
  listSyncFiles,
  buildSyncPlan,
  listSyncTrees,
  walkSyncedTree,
  writeTree,
} from "./sync/sync";
export type { Chunk, Corpus, CorpusFile, Divergence, Kind, Relation, SourceDoc, SyncOutcome, SyncPlan, SyncTree, Tree } from "./types";
export { CORPORA } from "./types";
