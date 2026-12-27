import { v } from "../../validation/validation";
import type { GateTier, VerifiedCommit } from "../gate/types";

/** What asking the gate answered: it passed, it ran and failed, or it never ran at all. */
export type GateOutcome = "passed" | "failed" | "unrunnable";

/** The category of failure a release operation raised. */
export type ReleaseErrorKind =
  | "invalid-version"
  | "version-not-greater"
  | "version-mismatch"
  | "git-error"
  | "pkg-update"
  | "working-tree-dirty"
  | "changelog-empty"
  | "changelog-malformed"
  | "manifest-malformed"
  | "history-rewritten"
  | "tag-unpushed"
  | "wrong-branch"
  | "gate-failed"
  | "gate-unrunnable"
  | "gate-outdated"
  | "release-part-written"
  | "release-partial"
  | "index-stale"
  | "commit-mismatch";

/** An error raised by the release pipeline, tagged with its {@link ReleaseErrorKind}. */
export class ReleaseError extends Error {
  readonly kind: ReleaseErrorKind;

  constructor(kind: ReleaseErrorKind, message: string) {
    super(message);
    this.name = "ReleaseError";
    this.kind = kind;
  }
}

/** Raised by `commit` when the release commit `landed` but the index could not be brought in line with it. @internal */
export class StaleIndexError extends ReleaseError {
  readonly landed: string;

  constructor(message: string, landed: string) {
    super("index-stale", message);
    this.landed = landed;
  }
}

/** Why an automatic bump came out the way it did. */
export interface BumpEvidence {
  /** The commit whose subject prefix won the bump; absent for a patch, which no commit asks for. */
  commit?: { sha: string; subject: string };
  /** How many commits `<latest-tag>..HEAD` held. */
  commitCount: number;
}

/** The version {@link resolveVersion} resolved to, and why. */
export interface VersionResult {
  version: string;
  reason: "explicit" | "auto-patch" | "auto-minor" | "auto-major" | "first-release" | "in-sync";
  previous: string | null;
  /** Set only on an `auto-*` reason — no other path derives a bump from commits. */
  evidence?: BumpEvidence;
}

/** What a release config module may export as `releaseConfig`: every {@link ReleaseCommandConfig} field but `cwd`, which `--root` owns. @internal */
export const ReleaseConfigSchema = v.strictObject({
  tagPrefix: v.exactOptional(v.string()),
  stageFiles: v.exactOptional(v.array(v.string())),
  changelogFile: v.exactOptional(v.string()),
  sectionsFile: v.exactOptional(v.string()),
  gateCommand: v.exactOptional(v.pipe(v.array(v.string()), v.minLength(1))),
});

/** What `createReleaseCommand` releases: the repository, the tag prefix, the files it commits and the gate it runs first. @public */
export interface ReleaseCommandConfig {
  cwd: string;
  tagPrefix?: string;
  /** Files staged into the release commit, beside the sections file a promotion always stages. Defaults to what the release itself wrote. */
  stageFiles?: string[];
  /** Changelog to promote, relative to `cwd`. Defaults to `"CHANGELOG.md"`. */
  changelogFile?: string;
  /** Where the released sections' digests are recorded. Defaults to `config/changelog-sections.json`. */
  sectionsFile?: string;
  /** The gate run before the tag is cut, as argv. Defaults to `["bun", "run", "verify:push"]`. */
  gateCommand?: string[];
}

/** A green gate on the written release: the tree it judged, and the base and files a resumed run matches it by. */
export interface GateRecord {
  version: string;
  /** The tree the release is written on: HEAD's, or the release commit's parent's for _committed_. */
  baseTree: string;
  /** The tree of the whole working tree the gate passed on; only a commit with this tree is cleared for a push. */
  tree: string;
  /** Each staged path's sha256, as it is committed. */
  files: Record<string, string>;
  gateCommand: string[];
  passedAt: string;
  /** The tier the gate's receipt named for that tree; absent when it left none. */
  tier?: GateTier;
}

/** Injectable dependencies of {@link createReleaseCommand}, faked in tests. */
export interface ReleaseDeps {
  resolveVersion: (opts: { explicit?: string; cwd: string; tagPrefix: string }) => VersionResult;
  updatePackageVersion: (cwd: string, version: string) => void;
  /** Commits `files` on `parent` and answers the commit's sha, or `null`, without error, when none of them changed; throws when HEAD is no longer `parent`. */
  commit: (cwd: string, message: string, files: string[], parent: string) => string | null;
  committedPaths: (cwd: string, sha: string) => string[];
  tagExists: (cwd: string, tag: string) => boolean;
  createTag: (cwd: string, tag: string, sha: string) => void;
  /** `null` when the file does not exist. */
  readChangelog: (cwd: string, file: string) => string | null;
  writeChangelog: (cwd: string, file: string, source: string) => void;
  writeChangelogSections: (cwd: string, file: string, source: string) => void;
  /** The repository's normalized base URL for compare links, or `null` when unknown. */
  readRepositoryUrl: (cwd: string) => string | null;
  /** False when `tag` is no longer an ancestor of HEAD, i.e. published history was rewritten. */
  tagIsAncestorOfHead: (cwd: string, tag: string) => boolean;
  /** Tag names the remote carries, or `null` when it could not be reached. */
  remoteTags: (cwd: string) => string[] | null;
  /** The branch HEAD is on, or `null` in a detached HEAD. */
  currentBranch: (cwd: string) => string | null;
  /** The branch the remote publishes from, or `null` when the remote names none. */
  defaultBranch: (cwd: string) => string | null;
  runGate: (cwd: string, command: readonly string[]) => GateOutcome;
  now: () => Date;
  /** The file's exact contents at `ref`, `path` relative to `cwd`, or `null` when it did not exist there. */
  readFileAtRef: (cwd: string, ref: string, path: string) => string | null;
  lastCommitSubject: (cwd: string) => string;
  resolveCommit: (cwd: string, ref: string) => string;
  resolveTree: (cwd: string, ref: string) => string;
  /** The hash of every file git would track in the work tree, or `undefined` when git cannot answer. */
  worktreeHash: (cwd: string) => string | undefined;
  /** Every path the working tree changes against HEAD, or `undefined` outside a work tree. */
  worktreeChanges: (cwd: string) => readonly string[] | undefined;
  /** `null` when the file does not exist. */
  readWorkingFile: (cwd: string, path: string) => string | null;
  /** Puts a file back to `source`, removing it when `source` is `null`. */
  restoreFile: (cwd: string, path: string, source: string | null) => void;
  /** The gate record kept for `tag`, or `null` when there is no valid one. */
  readGateRecord: (cwd: string, tag: string) => GateRecord | null;
  writeGateRecord: (cwd: string, tag: string, record: GateRecord) => void;
  /** The tier the gate has on record for the whole repository at `tree`, or `undefined` when it has none. */
  gatedTier: (cwd: string, tree: string) => GateTier | undefined;
  /** Records `commit` as one that may be pushed to `production`; `false` when nothing was written. */
  recordVerifiedCommit: (cwd: string, commit: string, record: VerifiedCommit) => boolean;
}

/** What {@link resolveVersion} reads: an explicit version, or the tags under `tagPrefix` and the commits since the latest in `cwd`. */
export interface ResolveVersionOptions {
  explicit?: string;
  cwd: string;
  tagPrefix: string;
}

/** Injectable dependencies of {@link resolveVersion}, faked in tests. */
export interface VersionDeps {
  getLatestTag: (cwd: string, prefix: string) => string | null;
  getCommitsSinceTag: (cwd: string, tag: string) => string[];
  readPackageVersion: (cwd: string) => string;
}
