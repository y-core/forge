export { renderCanon } from "./catalogue/render";
export { createWardenCommands } from "./cli/commands";
export { createCatalogueCommand } from "./cli/catalogue";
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
export { deriveChunkId, deriveHeadingSlug, parseCorpus, parseCorpusId, deriveSourceId } from "./corpus/ident";
export type { Resolution } from "./corpus/relate";
export { resolveCitationTarget, readHeaderBlock, extractRelations, resolveCitation, resolveDoc } from "./corpus/relate";
export type { Audience, DependencyOptions } from "./corpus/dependency";
export { readAudience, resolveDependencyRoot, resolveLibraryDocsDir, resolveLibraryRoot, listLibrarySources } from "./corpus/dependency";
export { listCanonSources, discover, listLocalSources, deriveRepoRelativePath } from "./corpus/source";
export type { DuplicateCheckConfig, DuplicatePair } from "./gate/duplicates";
export { checkDuplicates, findDuplicatePairs } from "./gate/duplicates";
export { createCheckCommand } from "./cli/check";
export { createRulesCommand } from "./cli/rules";
export type { WardenCheckConfig } from "./gate/warden";
export { checkWarden } from "./gate/warden";
export type { BuildReport } from "./index/build";
export { build, load } from "./index/build";
export { deriveGateIndexPath, openDatabase, readMeta, writeSchemaVersion, writeMeta } from "./index/db";
export { SCHEMA, SCHEMA_VERSION } from "./index/schema";
export type { Related } from "./index/unresolved";
export { listUnresolvedRelations } from "./index/unresolved";
export {
  CANON_ROOT,
  CLAUDE_ROOT,
  deriveLibraryPrefix,
  readPackageName,
  resolveRepoRoot,
  RULES_CANON_ROOT,
  walkUpToRepo,
  WARDEN_ROOT,
} from "./paths";
export type { RatchetBaseline, RatchetCheckConfig } from "./checks/ratchet";
export { checkRatchet, computeRatchetBaseline } from "./checks/ratchet";
export type { RulesCheckConfig, RulesPlugin } from "./checks/rules";
export { checkRules } from "./checks/rules";
export type { CheckedRule, CheckFinding, CheckOptions, CheckReport } from "./rules/check";
export { compileDetector, buildRgArgv, matchRulePatterns } from "./rules/check";
export { defineRules } from "./rules/define";
export type { RuleSourcesOptions } from "./rules/load";
export { loadRuleSources, registerTrees, listRuleDocuments } from "./rules/load";
export { collectMarkers } from "./rules/markers";
export { buildRegister } from "./rules/resolve";
export { classifyRuleDetectors, computeRuleStats } from "./rules/stats";
export type {
  DetectorClass,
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
export { check, checkAgents, checkBoundary, checkFiles, checkGit, checkPlacement, checkTree, MUST_IGNORE } from "./sync/check";
export { type KindSource, readKind, resolveKind, resolveKindSource } from "./sync/kind";
export { seed, seedFiles } from "./sync/seed";
export { mergeLayeredTree, mergeOverlay, render, sync, syncFiles, syncPlan, syncTrees, walk, writeTree } from "./sync/sync";
export type { Chunk, Corpus, CorpusFile, Divergence, Kind, Relation, SourceDoc, SyncOutcome, SyncPlan, SyncTree, Tree } from "./types";
export { CORPORA } from "./types";
export { readCanonVersion } from "./version";
