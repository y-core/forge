import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { captureStreams } from "../../../src/tooling/cli/proc";
import { deriveChangelogSectionDigest, parseChangelog } from "../../../src/tooling/gate/changelog";
import { createCheckResult, createFailure, createWarning } from "../../../src/tooling/gate/finding";
import { compareSemVer, parseSemVer } from "../../../src/tooling/gate/semver";
import type { ChangelogDocument } from "../../../src/tooling/gate/types";
import type { CheckResult, Finding, SemVer } from "../../../src/tooling/gate/types";

/** What the changelog check needs to know about the project. @public */
export interface ChangelogCheckOptions {
  root: string;
  /** The version `package.json` currently carries — the value the topmost heading must equal. */
  packageVersion: string;
  /** Changelog path relative to `root`. Defaults to `CHANGELOG.md`. */
  file?: string;
  /** Required first line. Defaults to `# Changelog`. */
  title?: string;
  /** Section-digest manifest path relative to `root`; a named one that is missing fails. Unnamed, `config/changelog-sections.json` is read where it exists, and without it the section check does not run. */
  sectionsFile?: string;
  /** What the release command puts before a version to name its git tag. Defaults to `v`. */
  tagPrefix?: string;
}

function validateSectionDigests(parsed: ChangelogDocument, sections: Readonly<Record<string, string>> | undefined, file: string): Finding[] {
  if (sections === undefined) return [];
  const findings: Finding[] = [];
  for (const heading of parsed.versions) {
    const recorded = sections[heading.version];
    const digest = deriveChangelogSectionDigest(heading.body);
    if (recorded === undefined) {
      findings.push(
        createFailure(
          `\`${heading.version}\` has no recorded section digest — \`bun run release\` records one as it promotes, so a heading written by hand has none. Move the body under \`## [Unreleased]\` and release it.`,
          { file, line: heading.line + 1 },
        ),
      );
    } else if (recorded !== digest) {
      findings.push(
        createFailure(
          `\`${heading.version}\`'s section has been edited since it was released — \`[Unreleased]\` is the only section to write in. Move the change there.`,
          { file, line: heading.line + 1 },
        ),
      );
    }
  }
  const headings = new Set(parsed.versions.map((heading) => heading.version));
  for (const version of Object.keys(sections)) {
    if (!headings.has(version))
      findings.push(createFailure(`a section digest is recorded for \`${version}\`, which the changelog no longer carries`, { file }));
  }
  return findings;
}

const BULLET = /^(\s*)[-*+]\s/;

const BULLET_LINES = 3;

/** An `[Unreleased]` bullet running past three lines, its nested bullets judged on their own. @internal */
export function validateUnreleasedBullets(parsed: ChangelogDocument, file: string): Finding[] {
  const { body, line: heading } = parsed.unreleased;
  const findings: Finding[] = [];
  let open: { line: number; indent: number; lines: number } | undefined;
  const close = (): void => {
    if (open !== undefined && open.lines > BULLET_LINES) {
      findings.push(
        createFailure(
          `\`[Unreleased]\` bullet runs ${open.lines} lines (max ${BULLET_LINES}) — keep what changed and what a consumer does about it; the detail belongs in the docs or the README`,
          { file, line: open.line },
        ),
      );
    }
    open = undefined;
  };
  body.forEach((text, index) => {
    const bullet = BULLET.exec(text);
    if (bullet !== null) {
      close();
      open = { line: heading + index + 2, indent: (bullet[1] ?? "").length, lines: 1 };
    } else if (open !== undefined && text.trim() !== "" && /^\s/.test(text) && text.search(/\S/) > open.indent) {
      open.lines++;
    } else {
      close();
    }
  });
  close();
  return findings;
}

function validateReleaseGaps(parsed: ChangelogDocument, releasedVersions: readonly string[] | undefined, file: string): Finding[] {
  if (releasedVersions === undefined) return [];
  const headings = parsed.versions.map((heading) => parseSemVer(heading.version)).filter((version) => version !== null);
  const oldest = headings.reduce<SemVer | undefined>(
    (low, version) => (low === undefined || compareSemVer(version, low) < 0 ? version : low),
    undefined,
  );
  if (oldest === undefined) return [];
  const carried = new Set(parsed.versions.map((heading) => heading.version));
  return releasedVersions
    .filter((version) => !carried.has(version))
    .filter((version) => {
      const released = parseSemVer(version);
      return released !== null && compareSemVer(released, oldest) >= 0;
    })
    .map((version) =>
      createFailure(
        `\`${version}\` was released (its tag exists) but the changelog has no section for it — only the oldest releases may be trimmed. Restore the section and its digest.`,
        { file },
      ),
    );
}

/** Judges a parsed changelog against `packageVersion`, its released sections against `sections`, and its headings against `releasedVersions`. @public */
export function validateChangelog(
  parsed: ChangelogDocument,
  packageVersion: string,
  file: string,
  sections?: Readonly<Record<string, string>>,
  releasedVersions?: readonly string[],
): Finding[] {
  const findings: Finding[] = [
    ...validateSectionDigests(parsed, sections, file),
    ...validateReleaseGaps(parsed, releasedVersions, file),
    ...validateUnreleasedBullets(parsed, file),
  ];

  const seen = new Map<string, number>();
  for (const heading of parsed.versions) {
    const first = seen.get(heading.version);
    if (first !== undefined) {
      findings.push(createFailure(`duplicate version \`${heading.version}\` (first seen at line ${first})`, { file, line: heading.line + 1 }));
    } else {
      seen.set(heading.version, heading.line + 1);
    }
  }

  for (let i = 1; i < parsed.versions.length; i++) {
    const above = parsed.versions[i - 1];
    const below = parsed.versions[i];
    if (above === undefined || below === undefined) continue;
    const a = parseSemVer(above.version);
    const b = parseSemVer(below.version);
    if (a === null || b === null) continue;
    if (compareSemVer(a, b) <= 0) {
      findings.push(
        createFailure(`\`${below.version}\` is not below \`${above.version}\` — versions run newest first`, { file, line: below.line + 1 }),
      );
    }
  }

  for (let i = 1; i < parsed.versions.length; i++) {
    const above = parsed.versions[i - 1];
    const below = parsed.versions[i];
    if (above === undefined || below === undefined) continue;
    if (below.date > above.date) {
      findings.push(
        createFailure(`\`${below.version}\` is dated ${below.date}, after \`${above.version}\` (${above.date}) above it`, {
          file,
          line: below.line + 1,
        }),
      );
    }
  }

  const topmost = parsed.versions[0];
  if (topmost === undefined) {
    findings.push(createWarning("no released version headings yet — the version-equality invariant cannot be checked", { file }));
  } else if (topmost.version !== packageVersion) {
    findings.push(
      createFailure(
        `topmost released version \`${topmost.version}\` does not equal package.json's \`${packageVersion}\` — a released heading was hand-written, or a release was not completed. Move the body under \`## [Unreleased]\` and let the release command promote it.`,
        { file, line: topmost.line + 1 },
      ),
    );
  }

  const headingVersions = new Set(parsed.versions.map((heading) => heading.version));
  for (const version of parsed.linkRefs) {
    if (!headingVersions.has(version)) findings.push(createFailure(`link definition \`[${version}]\` names a version with no heading`, { file }));
  }
  const defined = new Set(parsed.linkRefs);
  for (const heading of parsed.versions) {
    if (!defined.has(heading.version)) {
      findings.push(createWarning(`\`[${heading.version}]\` has no link reference definition — it renders as literal text`, { file }));
    }
  }

  return findings;
}

function parseSectionDigests(text: string): Record<string, string> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  return Object.values(parsed).every((digest) => typeof digest === "string") ? (parsed as Record<string, string>) : undefined;
}

function readSections(config: ChangelogCheckOptions): Result<Record<string, string> | undefined, Finding> {
  const sectionsFile = config.sectionsFile ?? "config/changelog-sections.json";
  const path = resolve(config.root, sectionsFile);
  if (!existsSync(path)) {
    if (config.sectionsFile === undefined) return ok(undefined);
    return err(
      createFailure(
        "`sectionsFile` names a section-digest manifest that does not exist, so no released section is checked — restore it from git, or drop `sectionsFile` from the step if the project records none",
        { file: sectionsFile },
      ),
    );
  }
  const sections = parseSectionDigests(readFileSync(path, "utf-8"));
  return sections === undefined
    ? err(createFailure("not a section-digest manifest — expected a JSON object mapping each version to its digest string", { file: sectionsFile }))
    : ok(sections);
}

/** The versions the git tags starting with `prefix` name, or `undefined` where git lists none for want of a repository. @internal */
export function readReleasedVersions(root: string, prefix: string): string[] | undefined {
  const listed = captureStreams("git", ["tag", "--list", `${prefix}*`], { cwd: root });
  if (listed.code !== 0) return undefined;
  return listed.stdout
    .split("\n")
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .filter((version) => parseSemVer(version) !== null);
}

/** Reads the changelog and judges it. @public */
export function checkChangelog(config: ChangelogCheckOptions): CheckResult {
  const file = config.file ?? "CHANGELOG.md";
  const title = config.title ?? "# Changelog";
  const path = resolve(config.root, file);

  if (!existsSync(path)) return createCheckResult([createFailure("file does not exist", { file })], "");

  const source = readFileSync(path, "utf-8");
  const findings: Finding[] = [];

  if (source.split("\n")[0] !== title) findings.push(createFailure(`first line is not \`${title}\``, { file, line: 1 }));

  const parsed = parseChangelog(source);
  if (!parsed.ok) {
    findings.push(...parsed.error.map((error) => createFailure(error, { file })));
    return createCheckResult(findings, "");
  }

  const sections = readSections(config);
  if (!sections.ok) return createCheckResult([...findings, sections.error], "");
  const released = readReleasedVersions(config.root, config.tagPrefix ?? "v");
  findings.push(...validateChangelog(parsed.data, config.packageVersion, file, sections.data, released));

  return createCheckResult(findings, `${file} verified — ${parsed.data.versions.length} released versions, newest first, matching package.json.`);
}
