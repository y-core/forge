function changelog(unreleased: readonly string[]): string {
  return [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "### Added",
    "",
    ...unreleased,
    "",
    "---",
    "",
    "## [1.0.0]",
    "",
    "### Added",
    "",
    "- Released.",
    "",
  ].join("\n");
}

/** The changelog a patch was written against. */
export const WRITTEN_AGAINST = changelog(["- Old."]);

/** The same changelog after another change added an `[Unreleased]` entry under the patch's anchor. */
export const DRIFTED = changelog(["- Drift.", "- Old."]);

/** `DRIFTED` once `ENTRY_PATCH` has applied. */
export const DRIFTED_WITH_ENTRY = changelog(["- New.", "- Drift.", "- Old."]);

/** A patch written against `WRITTEN_AGAINST`, adding an entry and a line of source. */
export const ENTRY_PATCH = [
  "diff --git a/CHANGELOG.md b/CHANGELOG.md",
  "index 1111111..2222222 100644",
  "--- a/CHANGELOG.md",
  "+++ b/CHANGELOG.md",
  "@@ -4,4 +4,5 @@",
  " ",
  " ### Added",
  " ",
  "+- New.",
  " - Old.",
  "diff --git a/src/mod.ts b/src/mod.ts",
  "index 3333333..4444444 100644",
  "--- a/src/mod.ts",
  "+++ b/src/mod.ts",
  "@@ -1 +1,2 @@",
  " export {};",
  "+export const added = 1;",
  "",
].join("\n");

/** A plant written over `ENTRY_PATCH`, taking its entry out again. */
export const UNENTRY_PATCH = [
  "diff --git a/CHANGELOG.md b/CHANGELOG.md",
  "--- a/CHANGELOG.md",
  "+++ b/CHANGELOG.md",
  "@@ -4,5 +4,4 @@",
  " ",
  " ### Added",
  " ",
  "-- New.",
  " - Old.",
  "",
].join("\n");

/** A patch whose only anchor stands in a released section. */
export const RELEASED_PATCH = [
  "diff --git a/CHANGELOG.md b/CHANGELOG.md",
  "--- a/CHANGELOG.md",
  "+++ b/CHANGELOG.md",
  "@@ -15,1 +15,2 @@",
  " - Released.",
  "+- Late.",
  "",
].join("\n");

function releasedBelow(body: readonly string[]): string {
  return ["# Changelog", "", "## [Unreleased]", "", ...body, "---", "", "## [1.1.0] — 2026-01-02", "", "### Added", "", "- Released.", ""].join(
    "\n",
  );
}

/** A changelog just after a release, its `[Unreleased]` holding only the placeholder promotion writes. */
export const JUST_RELEASED = releasedBelow(["_Nothing yet._", ""]);

/** A changelog whose `[Unreleased]` holds nothing at all. */
export const BARE_UNRELEASED = releasedBelow([]);

/** `JUST_RELEASED` and `BARE_UNRELEASED` once `ENTRY_PATCH` has applied. */
export const RELEASED_WITH_ENTRY = releasedBelow(["### Added", "", "- New.", ""]);

/** A changelog whose `[Unreleased]` holds the subsections either side of `### Added`, but not it. */
export const AROUND_ADDED = releasedBelow(["### Breaking Changes", "", "- Broke.", "", "### Fixed", "", "- Mended.", ""]);

/** `AROUND_ADDED` once `ENTRY_PATCH` has applied. */
export const AROUND_ADDED_WITH_ENTRY = releasedBelow([
  "### Breaking Changes",
  "",
  "- Broke.",
  "",
  "### Added",
  "",
  "- New.",
  "",
  "### Fixed",
  "",
  "- Mended.",
  "",
]);

/** A changelog whose `[Unreleased]` holds only subsections that precede `### Added`. */
export const BEFORE_ADDED = releasedBelow(["### Breaking Changes", "", "- Broke.", ""]);

/** `BEFORE_ADDED` once `ENTRY_PATCH` has applied. */
export const BEFORE_ADDED_WITH_ENTRY = releasedBelow(["### Breaking Changes", "", "- Broke.", "", "### Added", "", "- New.", ""]);

/** A patch that takes the `### Added` heading out, so its anchor is a removed line rather than context. */
export const UNHEADING_PATCH = [
  "diff --git a/CHANGELOG.md b/CHANGELOG.md",
  "--- a/CHANGELOG.md",
  "+++ b/CHANGELOG.md",
  "@@ -4,3 +4,2 @@",
  " ",
  "-### Added",
  " ",
  "",
].join("\n");
