import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { v } from "../../validation/validation";
import { resolveAppRoot } from "../cli/app-root";
import { createCommand } from "../cli/command";
import { configExportName, loadConfigModule } from "../cli/config-module";
import { CliError } from "../cli/errors";
import type { Command } from "../cli/types";
import { isWorktreeRoot, worktreeCommonGitPath, worktreeChanges, worktreeHash } from "../cli/worktree";
import { deriveChangelogSectionDigest, formatReleaseDate, parseChangelog, promoteUnreleased, reopenRelease } from "../gate/changelog";
import { installedForgeDigest, readReceipt } from "../gate/receipt";
import { formatCommitCleared, formatCommitUnrecorded, formatReleaseUncleared } from "../gate/report";
import { isGreaterThan, parseSemVer } from "../gate/semver";
import { GATE_TIERS } from "../gate/types";
import type { ChangelogParse, GateTier } from "../gate/types";
import { recordVerifiedCommit } from "../gate/verified-commit";
import { escapeControls, stripAnsi } from "../term/ansi";
import { renderDefinitionList } from "../term/grid";
import { DEFAULT_GATE_COMMAND, runGate } from "./gate";
import {
  commit,
  committedPaths,
  createTag,
  currentBranch,
  defaultBranch,
  getLastCommitMessage,
  readFileAtRef,
  remoteTags,
  resolveCommit,
  resolveTree,
  tagExists,
  tagIsAncestorOfHead,
} from "./git";
import {
  changelogSectionsSource,
  packageWithVersion,
  readChangelog,
  readRepositoryUrl,
  restoreFile,
  updatePackageVersion,
  writeChangelog,
  writeChangelogSections,
} from "./pkg-json";
import type { BumpEvidence, GateRecord, ReleaseCommandConfig, ReleaseDeps } from "./types";
import { ReleaseConfigSchema, ReleaseError, StaleIndexError } from "./types";
import { resolveVersion } from "./version";

const RELEASE_FLAGS = {
  dry: { type: "boolean" as const, short: "n", description: "Show what would happen without making changes" },
  "allow-dirty": { type: "boolean" as const, description: "Skip clean working tree check" },
  "allow-empty-changelog": { type: "boolean" as const, description: "Release even though [Unreleased] carries no entry" },
  "allow-branch": { type: "boolean" as const, description: "Release from a branch other than the one the remote publishes from" },
  "allow-unverified": { type: "boolean" as const, description: "Release without running the verification gate first" },
};

const printableSubject = (subject: string): string => escapeControls(stripAnsi(subject));

function becauseRow(evidence: BumpEvidence, previous: string | null): string {
  if (evidence.commit) return `${evidence.commit.sha} ${printableSubject(evidence.commit.subject)}`;
  const commits = `${evidence.commitCount} commit${evidence.commitCount === 1 ? "" : "s"}`;
  return `no major:/minor: subject in ${commits} since ${previous ?? "the initial commit"}`;
}

type ReleaseState = "fresh" | "open" | "committed";

interface HeadRelease {
  pkg: string | null;
  version: string | null;
  changelog: string | null;
  subject: string;
}

interface ReleaseTarget {
  state: ReleaseState;
  promotes: boolean;
  date: string | null;
  wasEmpty: boolean;
  targets: Map<string, string>;
  current: Map<string, string | null>;
}

const RELEASE_SUBJECT = /^chore: release (\S+)$/;

const GATE_RECORD_DIR = "forge-release";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function versionOf(manifest: string | null): string | null {
  if (manifest === null) return null;
  try {
    const { version } = JSON.parse(manifest) as { version?: unknown };
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

function releasedDate(changelog: string | null, version: string): string | null {
  if (changelog === null) return null;
  const parsed = parseChangelog(changelog);
  if (!parsed.ok) return null;
  return parsed.data.versions.find((heading) => heading.version === version)?.date ?? null;
}

function isNewer(version: string, previous: string | null): boolean {
  const next = parseSemVer(version);
  const prev = previous === null ? null : parseSemVer(previous);
  return next !== null && prev !== null && isGreaterThan(next, prev);
}

function bodyMatchesManifest(changelog: ChangelogParse, manifest: string | null, version: string): boolean {
  if (!changelog.ok || manifest === null) return false;
  const body = changelog.data.versions.find((heading) => heading.version === version)?.body;
  try {
    const recorded = (JSON.parse(manifest) as Record<string, unknown>)[version];
    return body !== undefined && recorded === deriveChangelogSectionDigest(body);
  } catch {
    return false;
  }
}

function newestVersions(changelog: string): string[] {
  const parsed = parseChangelog(changelog);
  return parsed.ok ? parsed.data.versions.map((heading) => heading.version) : [];
}

function isUnreleasedEmpty(changelog: string): boolean {
  const parsed = parseChangelog(changelog);
  return parsed.ok && parsed.data.unreleased.empty;
}

function isReleaseCommit(changed: readonly string[], staged: readonly string[], written: readonly string[]): boolean {
  return (
    changed.length > 0 &&
    changed.every((path) => staged.includes(path)) &&
    written.filter((path) => staged.includes(path)).every((path) => changed.includes(path))
  );
}

function gateRecordCovers(
  record: GateRecord,
  wanted: { version: string; gateCommand: readonly string[]; baseTree: string; files: Record<string, string> },
): boolean {
  const paths = Object.keys(wanted.files);
  return (
    record.version === wanted.version &&
    record.baseTree === wanted.baseTree &&
    record.gateCommand.length === wanted.gateCommand.length &&
    record.gateCommand.every((word, i) => word === wanted.gateCommand[i]) &&
    Object.keys(record.files).length === paths.length &&
    paths.every((path) => record.files[path] === wanted.files[path])
  );
}

function isGateRecord(value: unknown): value is GateRecord {
  if (typeof value !== "object" || value === null) return false;
  const { version, baseTree, tree, files, gateCommand, passedAt, tier } = value as Record<string, unknown>;
  return (
    typeof version === "string" &&
    typeof baseTree === "string" &&
    typeof tree === "string" &&
    typeof passedAt === "string" &&
    (tier === undefined || GATE_TIERS.some((known) => known === tier)) &&
    Array.isArray(gateCommand) &&
    gateCommand.every((word) => typeof word === "string") &&
    typeof files === "object" &&
    files !== null &&
    !Array.isArray(files) &&
    Object.values(files).every((hash) => typeof hash === "string")
  );
}

function gateRecordPath(cwd: string, tag: string): string {
  const path = worktreeCommonGitPath(cwd, join(GATE_RECORD_DIR, `${tag}.json`));
  if (path === undefined) throw new ReleaseError("git-error", `Cannot find the git directory of ${cwd}.`);
  return path;
}

function readGateRecord(cwd: string, tag: string): GateRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(gateRecordPath(cwd, tag), "utf-8"));
    return isGateRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeGateRecord(cwd: string, tag: string, record: GateRecord): void {
  const path = gateRecordPath(cwd, tag);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, "utf-8");
}

function gatedTier(cwd: string, tree: string): GateTier | undefined {
  const receipt = readReceipt(cwd);
  return receipt !== undefined && receipt.tree === tree && receipt.root === resolve(cwd) && isWorktreeRoot(cwd) ? receipt.tier : undefined;
}

/** Creates the CLI command that bumps the version, promotes the changelog, and creates a git tag. */
export function createReleaseCommand(
  config: ReleaseCommandConfig,
  deps: ReleaseDeps = {
    resolveVersion,
    updatePackageVersion,
    commit,
    committedPaths,
    tagExists,
    createTag,
    readChangelog,
    writeChangelog,
    writeChangelogSections,
    readRepositoryUrl,
    tagIsAncestorOfHead,
    remoteTags,
    currentBranch,
    defaultBranch,
    runGate,
    now: () => new Date(),
    readFileAtRef: (cwd, ref, path) => readFileAtRef(cwd, ref, `./${path}`),
    lastCommitSubject: getLastCommitMessage,
    resolveCommit,
    resolveTree,
    worktreeChanges,
    worktreeHash,
    readWorkingFile: readChangelog,
    restoreFile,
    readGateRecord,
    writeGateRecord,
    gatedTier,
    recordVerifiedCommit,
  },
): Command<typeof RELEASE_FLAGS> {
  const {
    cwd,
    tagPrefix = "v",
    stageFiles,
    changelogFile = "CHANGELOG.md",
    sectionsFile = "config/changelog-sections.json",
    gateCommand = [...DEFAULT_GATE_COMMAND],
  } = config;

  const releaseFiles = [...new Set(["package.json", changelogFile, sectionsFile])];

  function stagedFor(promotes: boolean): string[] {
    const derived = promotes ? ["package.json", changelogFile] : ["package.json"];
    return [...new Set([...(stageFiles ?? derived), ...(promotes ? [sectionsFile] : [])])];
  }

  function refuseUntagged(pending: string, refusal: string): never {
    throw new ReleaseError("version-mismatch", `${refusal}\nFinish ${pending} first: run the release again with ${pending}.`);
  }

  function committedRelease(version: string, message: string, head: HeadRelease, base: string, working: readonly string[]): ReleaseTarget | null {
    if (head.subject !== message || head.version !== version || releaseFiles.some((path) => working.includes(path))) return null;
    const promotes = head.changelog !== null;
    const written = promotes ? releaseFiles : ["package.json"];
    if (!isReleaseCommit(deps.committedPaths(cwd, base), stagedFor(promotes), written)) return null;
    return { state: "committed", promotes, date: releasedDate(head.changelog, version), wasEmpty: false, targets: new Map(), current: new Map() };
  }

  function historyRewritten(previous: string): ReleaseError {
    return new ReleaseError(
      "history-rewritten",
      `${previous} is no longer an ancestor of HEAD — published history was rewritten.\n` +
        `Consumers installed the tarball released at ${previous}, so the tag no longer names what they hold, ` +
        "and no version change signals it. The user recovers the rewritten commits with `git reflog` and rebuilds HEAD on top of the tag.",
    );
  }

  function refuseShippedEdits(work: ChangelogParse, head: string | null, version: string): void {
    const shipped = head === null ? null : parseChangelog(head);
    if (shipped === null || !shipped.ok || !work.ok) return;
    const released = (parse: typeof shipped.data) =>
      new Map(
        parse.versions
          .filter((heading) => heading.version !== version)
          .map((heading) => [heading.version, `${heading.date}\n${heading.body.join("\n")}`]),
      );
    const before = released(shipped.data);
    const after = released(work.data);
    const edited = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
    if (edited.length === 0) return;
    throw new ReleaseError(
      "release-partial",
      `${changelogFile} changes ${edited.map((key) => `[${key}]`).join(", ")} against HEAD, and those sections shipped with their tags, so the release will not carry the edit.\n` +
        `Restore them from HEAD (\`git show HEAD:./${changelogFile}\` prints it), then release again.`,
    );
  }

  function deriveRelease(
    version: string,
    previousVersion: string | null,
    head: HeadRelease,
    allowEmptyChangelog: boolean,
    since: string,
  ): ReleaseTarget {
    const workPkg = deps.readWorkingFile(cwd, "package.json");
    const workVersion = versionOf(workPkg);
    if (workPkg === null || workVersion === null)
      throw new ReleaseError("manifest-malformed", "package.json is missing, does not parse, or names no version.");
    if (workVersion !== head.version && workVersion !== version)
      refuseUntagged(
        workVersion,
        `package.json holds ${workVersion} from a release that was written and never committed, so ${version} cannot be released over it.`,
      );
    const pkgTarget = packageWithVersion(workPkg, version);
    if (head.pkg !== null && versionOf(head.pkg) !== null && pkgTarget !== packageWithVersion(head.pkg, version)) {
      throw new ReleaseError(
        "release-partial",
        `package.json changes more than its version against HEAD, and a release commits only the version.\n` +
          "Commit that change first, or restore it with `git show HEAD:./package.json > package.json`, then release again.",
      );
    }

    const current = new Map<string, string | null>([["package.json", workPkg]]);
    const targets = new Map([["package.json", pkgTarget]]);
    const work = deps.readChangelog(cwd, changelogFile);
    if (work === null) {
      return { state: workVersion === version ? "open" : "fresh", promotes: false, date: null, wasEmpty: false, targets, current };
    }

    const parsed = parseChangelog(work);
    if (!parsed.ok) throw new ReleaseError("changelog-malformed", `${changelogFile} could not be parsed:\n  ${parsed.error.join("\n  ")}`);
    const headVersions = head.changelog === null ? [] : newestVersions(head.changelog);
    const workTop = parsed.data.versions[0]?.version;
    if (workTop !== undefined && workTop !== version && isNewer(workTop, previousVersion) && !headVersions.includes(workTop)) {
      refuseUntagged(
        workTop,
        `${changelogFile} holds a [${workTop}] section from a release that was never tagged, so ${version} cannot be released over it.`,
      );
    }
    refuseShippedEdits(parsed, head.changelog, version);

    const reopened = reopenRelease(work, version);
    if (!reopened.ok) throw new ReleaseError("changelog-malformed", `${changelogFile} could not be reopened:\n  ${reopened.error.join("\n  ")}`);
    const wasEmpty = isUnreleasedEmpty(reopened.data);
    if (wasEmpty && !allowEmptyChangelog) {
      throw new ReleaseError(
        "changelog-empty",
        `${changelogFile} has an empty [Unreleased] section, but commits exist since ${since}. ` +
          "Write the entry, or use --allow-empty-changelog for a genuinely entry-free release.",
      );
    }

    const base = deps.readRepositoryUrl(cwd);
    const promote = (date: string) =>
      promoteUnreleased(reopened.data, { version, date, tagPrefix, ...(base !== null ? { compareUrlBase: base } : {}) });
    const writtenDate = releasedDate(work, version);
    const workSections = deps.readWorkingFile(cwd, sectionsFile);
    let date = writtenDate;
    let output = date === null ? null : promote(date);
    const resumed = output !== null && output.ok && output.data === work && bodyMatchesManifest(parsed, workSections, version);
    if (date === null || output === null || !resumed) {
      date = formatReleaseDate(deps.now());
      output = promote(date);
    }
    if (!output.ok) throw new ReleaseError("changelog-malformed", `${changelogFile} could not be promoted:\n  ${output.error.join("\n  ")}`);

    targets.set(changelogFile, output.data);
    targets.set(sectionsFile, changelogSectionsSource(output.data));
    current.set(changelogFile, work);
    current.set(sectionsFile, workSections);
    const fresh = writtenDate === null && workVersion !== version;
    return { state: fresh ? "fresh" : "open", promotes: true, date, wasEmpty, targets, current };
  }

  return createCommand({
    name: "release",
    description: "Bump version, promote the changelog, and create a git tag",
    flags: RELEASE_FLAGS,
    args: { kind: "range", min: 0, max: 1 },
    run(args, flags) {
      const explicit = args[0];
      const dry = Boolean(flags.dry);
      const allowDirty = Boolean(flags["allow-dirty"]);
      const allowEmptyChangelog = Boolean(flags["allow-empty-changelog"]);
      const allowBranch = Boolean(flags["allow-branch"]);
      const allowUnverified = Boolean(flags["allow-unverified"]);

      const result = deps.resolveVersion({ ...(explicit !== undefined ? { explicit } : {}), cwd, tagPrefix });

      let published: string[] | null | undefined;
      if (result.previous !== null) {
        const previous = result.previous;
        if (!deps.tagIsAncestorOfHead(cwd, previous)) throw historyRewritten(previous);

        published = deps.remoteTags(cwd);
        if (published === null) {
          console.log(`  (remote unreachable — could not confirm ${previous} is pushed)`);
        } else if (!published.includes(previous) && result.reason !== "in-sync") {
          throw new ReleaseError(
            "tag-unpushed",
            `${previous} exists locally but not on the remote, so no consumer can fetch it, and ${result.version} is not cut on top of it.\n` +
              `The user pushes it from the host, then runs \`bun run release\` again:\n  git push origin refs/tags/${previous}`,
          );
        }
      }

      const tag = `${tagPrefix}${result.version}`;

      if (result.reason === "in-sync" || deps.tagExists(cwd, tag)) {
        console.log(
          result.reason === "in-sync" ? `Already at ${result.version} — nothing to release.` : `\nTag ${tag} already exists — nothing to release.`,
        );
        const remote = published === undefined ? deps.remoteTags(cwd) : published;
        if (remote !== null && !remote.includes(tag)) {
          console.log(`${tag} is not on the remote yet. The user pushes it from the host:\n  git push origin refs/tags/${tag}`);
        }
        return;
      }

      const version = result.version;
      const message = `chore: release ${version}`;
      const previousVersion = result.previous === null ? null : result.previous.slice(result.previous.startsWith(tagPrefix) ? tagPrefix.length : 0);
      const base = deps.resolveCommit(cwd, "HEAD");
      const working = deps.worktreeChanges(cwd);
      if (working === undefined) throw new ReleaseError("git-error", `Cannot list what the working tree at ${cwd} changes against HEAD.`);

      const headPkg = deps.readFileAtRef(cwd, "HEAD", "package.json");
      const head: HeadRelease = {
        pkg: headPkg,
        version: versionOf(headPkg),
        changelog: deps.readFileAtRef(cwd, "HEAD", changelogFile),
        subject: deps.lastCommitSubject(cwd),
      };
      const pending = head.subject.match(RELEASE_SUBJECT)?.[1];
      if (pending !== undefined && pending !== version && pending === head.version && !deps.tagExists(cwd, `${tagPrefix}${pending}`)) {
        refuseUntagged(
          pending,
          `HEAD is the release commit for ${pending}, which was never tagged, so ${version} cannot be released on top of it.`,
        );
      }
      const headTop = head.changelog === null ? undefined : newestVersions(head.changelog)[0];
      if (
        headTop !== undefined &&
        headTop !== version &&
        headTop === head.version &&
        isNewer(headTop, previousVersion) &&
        !deps.tagExists(cwd, `${tagPrefix}${headTop}`)
      ) {
        refuseUntagged(
          headTop,
          `HEAD holds ${headTop} from a release that was committed and never tagged, so ${version} cannot be released on top of it.`,
        );
      }

      const committedTarget = committedRelease(version, message, head, base, working);

      const releaseOwned = new Set([...releaseFiles, ...(stageFiles ?? [])]);
      // A release already committed takes in nothing more, so even a file it owns stays behind in the working tree.
      const uncarried = committedTarget === null ? working.filter((path) => !releaseOwned.has(path)) : working;
      if (!dry && !allowDirty && uncarried.length > 0) {
        throw new ReleaseError(
          "working-tree-dirty",
          `Working tree changes ${uncarried.join(", ")}, which the ${version} release does not carry. Commit them or have the user set them aside, or run the release with --allow-dirty.`,
        );
      }

      const target = committedTarget ?? deriveRelease(version, previousVersion, head, allowEmptyChangelog, result.previous ?? "the initial commit");
      const { state } = target;
      const staged = stagedFor(target.promotes);
      const headContent = (path: string): string | null => deps.readFileAtRef(cwd, "HEAD", path);
      const contentOf = (path: string): string | null => target.targets.get(path) ?? deps.readWorkingFile(cwd, path);
      const toCommit =
        state === "committed"
          ? []
          : staged.filter((path) => (target.targets.has(path) ? contentOf(path) !== headContent(path) : working.includes(path)));
      const toWrite = [...target.targets.keys()].filter((path) => target.targets.get(path) !== target.current.get(path));

      let changelogNote = `(no ${changelogFile} — skipped)`;
      if (target.promotes) {
        const allowed = target.wasEmpty ? "  (empty, allowed)" : "";
        if (state === "fresh") changelogNote = `[Unreleased] → [${version}] — ${target.date ?? ""}${allowed}`;
        else if (state === "committed") changelogNote = `[${version}]${target.date !== null ? ` — ${target.date}` : ""}  (already committed)`;
        else
          changelogNote = `[${version}] — ${target.date ?? ""}  (${toWrite.length === 0 ? "already written" : `rewrites ${toWrite.join(", ")}`})${allowed}`;
      }

      for (const line of renderDefinitionList(
        [
          { term: "previous:", description: result.previous ?? "(none)" },
          { term: "next:", description: `${version}  (${result.reason})` },
          ...(result.evidence ? [{ term: "because:", description: becauseRow(result.evidence, result.previous) }] : []),
          { term: "tag:", description: tag },
          { term: "changelog:", description: changelogNote },
        ],
        { indent: 2, gap: 1 },
      )) {
        console.log(line);
      }

      if (dry) {
        console.log("\nDry run — no changes made.");
        return;
      }

      if (!allowBranch) {
        const branch = deps.currentBranch(cwd);
        if (branch === null) {
          throw new ReleaseError(
            "wrong-branch",
            "HEAD is detached, so the release commit would sit on no branch.\n" +
              `A branch push would then publish nothing, and ${tag} would name a commit no branch carries. ` +
              "The user checks out the branch being released, or runs the release with --allow-branch.",
          );
        }
        const publishesFrom = deps.defaultBranch(cwd);
        if (publishesFrom === null) {
          console.log(`  (remote names no publishing branch — could not confirm ${branch} is the one it publishes from)`);
        } else if (branch !== publishesFrom) {
          throw new ReleaseError(
            "wrong-branch",
            `HEAD is on ${branch}, and the remote publishes from ${publishesFrom}.\n` +
              `A tag cut here publishes commits ${publishesFrom} does not carry. The user switches branch, or runs the release with --allow-branch.`,
          );
        }
      }

      const snapshot = (): { baseTree: string; files: Record<string, string> } => {
        const files: Record<string, string> = {};
        for (const path of staged) {
          const content = state === "committed" ? headContent(path) : contentOf(path);
          if (content !== null) files[path] = sha256(content);
        }
        return { baseTree: deps.resolveTree(cwd, state === "committed" ? "HEAD^" : "HEAD"), files };
      };

      const workingHash = (): string => {
        const hash = deps.worktreeHash(cwd);
        if (hash === undefined) throw new ReleaseError("git-error", `Cannot hash the working tree at ${cwd}, so what the gate judges is unknown.`);
        return hash;
      };

      const partWritten = (err: unknown): ReleaseError =>
        new ReleaseError(
          "release-part-written",
          `${staged.join(" and ")} may hold the ${version} release uncommitted: ${err instanceof Error ? err.message : String(err)}\n` +
            "Run the release again: it re-derives the release from the working tree and writes only what still differs.",
        );

      const write = (): void => {
        try {
          if (toWrite.includes("package.json")) deps.updatePackageVersion(cwd, version);
          const changelog = target.targets.get(changelogFile);
          if (changelog !== undefined && toWrite.includes(changelogFile)) deps.writeChangelog(cwd, changelogFile, changelog);
          if (changelog !== undefined && toWrite.includes(sectionsFile)) deps.writeChangelogSections(cwd, sectionsFile, changelog);
        } catch (err) {
          throw partWritten(err);
        }
      };

      const putBack = (): string => {
        const restored: string[] = [];
        const kept: string[] = [];
        for (const path of toWrite) {
          const written = target.targets.get(path);
          try {
            if (deps.readWorkingFile(cwd, path) !== written) kept.push(`It left ${path} alone, because it changed while the gate ran.`);
            else if (deps.resolveCommit(cwd, "HEAD") !== base && headContent(path) === written)
              kept.push(`It left ${path} alone, because it was committed while the gate ran.`);
            else {
              deps.restoreFile(cwd, path, target.current.get(path) ?? null);
              restored.push(path);
            }
          } catch (err) {
            kept.push(`It could not put back ${path}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const done = restored.length === 0 ? [] : [`The release put back ${restored.join(", ")} as it found them.`];
        return [...done, ...kept].map((line) => `\n${line}`).join("");
      };

      const judge = (spelled: string): { tree: string; tier: GateTier | undefined } => {
        console.log(`\nRunning \`${spelled}\` before tagging ${tag}…`);
        const tree = workingHash();
        const outcome = deps.runGate(cwd, gateCommand);
        if (outcome === "unrunnable") {
          throw new ReleaseError(
            "gate-unrunnable",
            `\`${spelled}\` could not be run, so ${tag} was not cut.\n` +
              "Name this project's gate with `gateCommand` in the release config, or use --allow-unverified to tag without one.",
          );
        }
        if (outcome === "failed") {
          throw new ReleaseError(
            "gate-failed",
            `\`${spelled}\` failed, so ${tag} was not cut.\n` +
              "Fix what it reported and run the release again, or use --allow-unverified to tag anyway.",
          );
        }
        const now = deps.resolveCommit(cwd, "HEAD");
        const moved = [
          ...(now === base ? [] : [`HEAD moved from ${base.slice(0, 8)} to ${now.slice(0, 8)}`]),
          ...(workingHash() === tree ? [] : ["the working tree changed"]),
        ];
        if (moved.length > 0) {
          throw new ReleaseError(
            "gate-outdated",
            `${moved.join(" and ")} while \`${spelled}\` ran, so it did not judge what ${tag} would name, and ${tag} was not cut.\n` +
              "Run the release again once nothing writes to this checkout, the gate itself included: ignore the files it leaves behind.",
          );
        }
        return { tree, tier: deps.gatedTier(cwd, tree) };
      };

      // Before the gate, so it judges the exact bytes the release commits.
      write();

      let gated: ReturnType<typeof snapshot> | null = null;
      let passed: Pick<GateRecord, "tree" | "passedAt" | "tier"> | null = null;
      if (!allowUnverified) {
        const spelled = gateCommand.join(" ");
        try {
          const before = snapshot();
          const record = state === "fresh" ? null : deps.readGateRecord(cwd, tag);
          if (record !== null && gateRecordCovers(record, { version, gateCommand, ...before })) {
            passed = record;
            console.log(`\n\`${spelled}\` already passed on these ${tag} files — not running it again.`);
          } else {
            const { tree, tier } = judge(spelled);
            gated = before;
            passed = { tree, passedAt: deps.now().toISOString(), ...(tier === undefined ? {} : { tier }) };
          }
        } catch (err) {
          const undone = putBack();
          throw err instanceof ReleaseError ? new ReleaseError(err.kind, `${err.message}${undone}`) : err;
        }
      }

      if (gated !== null && uncarried.length > 0) {
        console.log(`  (the gate ran with ${uncarried.join(", ")} changed, which the release does not carry, so it is not recorded)`);
      } else if (gated !== null && passed !== null) {
        try {
          deps.writeGateRecord(cwd, tag, { version, ...gated, gateCommand: [...gateCommand], ...passed });
        } catch (err) {
          console.log(`  (could not record the gate run, so a resumed release runs it again: ${err instanceof Error ? err.message : String(err)})`);
        }
      }

      let landed: string | null = state === "committed" ? base : null;
      if (toCommit.length > 0) {
        try {
          landed = deps.commit(cwd, message, toCommit, base);
        } catch (err) {
          if (!(err instanceof StaleIndexError)) throw partWritten(err);
          landed = err.landed;
          console.log(`  ${err.message}`);
        }
        if (landed === null) {
          console.log(`  package.json already at ${version} — skipping commit.`);
        } else {
          const changed = deps.committedPaths(cwd, landed);
          const strays = changed.filter((path) => !toCommit.includes(path));
          if (changed.length === 0 || strays.length > 0) {
            throw new ReleaseError(
              "commit-mismatch",
              `Commit "${message}" changed ${changed.length === 0 ? "no path" : strays.join(", ")} instead of only ${toCommit.join(", ")}, so ${tag} was not cut.\n` +
                "The user undoes the commit, keeping the release files in the working tree:\n  git reset HEAD^",
            );
          }
        }
      }

      try {
        deps.createTag(cwd, tag, landed ?? base);
      } catch (err) {
        const untagged = landed !== null ? `Commit "${message}" landed unpushed and untagged; ` : "";
        throw new ReleaseError("git-error", `${untagged}creating tag ${tag} failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      const released = landed ?? base;
      // Read from the working tree: the commit's own tree id differs from the gate's wherever git converts a file's bytes.
      // HEAD is read last, so a commit landed on top meanwhile cannot stand in for the released one.
      const holdsWhatPassed = (tree: string): boolean =>
        deps.worktreeChanges(cwd)?.length === 0 && deps.worktreeHash(cwd) === tree && deps.resolveCommit(cwd, "HEAD") === released;
      if (passed?.tier === "scheduled" && holdsWhatPassed(passed.tree)) {
        const record = { tree: passed.tree, forge: installedForgeDigest(), passedAt: passed.passedAt };
        const written = deps.recordVerifiedCommit(cwd, released, record);
        console.log(`\n${written ? formatCommitCleared(released) : formatCommitUnrecorded(released)}`);
      } else {
        console.log(`\n${formatReleaseUncleared(released)}`);
      }

      console.log(`\nTagged ${tag}. Push from the host:`);
      console.log(`  git push && git push origin refs/tags/${tag}`);
    },
  });
}

/** Where `forge release` looks for its configuration when `--config` names none. @public */
export const DEFAULT_RELEASE_CONFIG = "config/release.config.ts";

/** Types the `releaseConfig` export of a `config/release.config.ts`. @public */
export function defineReleaseConfig(config: Omit<ReleaseCommandConfig, "cwd">): Omit<ReleaseCommandConfig, "cwd"> {
  return config;
}

const RELEASE_BIN_FLAGS = {
  ...RELEASE_FLAGS,
  config: { type: "string" as const, description: `Release config module (default: ${DEFAULT_RELEASE_CONFIG}, optional)` },
  root: {
    type: "string" as const,
    description: "Repository working directory (default: the bin's stated root, else derived from forge's install path)",
  },
};

/** Builds the `forge release` CLI `Command`, run under `--root`, else `root`, else the app forge is installed into; its config module is optional. @public */
export function createReleaseBinCommand(root?: string): Command<typeof RELEASE_BIN_FLAGS> {
  return createCommand({
    name: "release",
    description: "Bump version, promote the changelog, and create a git tag",
    flags: RELEASE_BIN_FLAGS,
    args: { kind: "range", min: 0, max: 1 },
    async run(args, flags, ctx) {
      const cwd = resolveAppRoot(flags.root ?? root);
      const path = flags.config ?? DEFAULT_RELEASE_CONFIG;
      const loaded = await loadConfigModule<unknown>({
        root: cwd,
        path,
        explicit: flags.config !== undefined,
        what: "release config",
        exportName: configExportName(defineReleaseConfig.name),
      });
      const parsed = v.safeParse(ReleaseConfigSchema, loaded?.value ?? {});
      if (!parsed.success) {
        const detail = parsed.issues.map((issue) => `${v.getDotPath(issue) ?? "(root)"}: ${issue.message}`).join("; ");
        throw new CliError("invalid-args", `${path}: ${detail}`);
      }

      await createReleaseCommand({ ...parsed.output, cwd }).run?.(args, flags, ctx);
    },
  });
}
