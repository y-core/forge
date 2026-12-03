import { describe, expect, it } from "bun:test";

import { changelogHunks, editUnreleased } from "./changelog";
import {
  AROUND_ADDED,
  AROUND_ADDED_WITH_ENTRY,
  BARE_UNRELEASED,
  BEFORE_ADDED,
  BEFORE_ADDED_WITH_ENTRY,
  DRIFTED,
  DRIFTED_WITH_ENTRY,
  ENTRY_PATCH,
  JUST_RELEASED,
  RELEASED_PATCH,
  RELEASED_WITH_ENTRY,
  UNENTRY_PATCH,
  UNHEADING_PATCH,
  WRITTEN_AGAINST,
} from "./changelog.fixture";

describe("changelogHunks()", () => {
  it("reads only the root changelog's hunks, without their trailing context", () => {
    expect(changelogHunks(ENTRY_PATCH)).toEqual([{ before: ["", "### Added", ""], after: ["", "### Added", "", "- New."] }]);
  });

  it("finds none in a patch that leaves the changelog alone", () => {
    expect(changelogHunks(ENTRY_PATCH.slice(ENTRY_PATCH.indexOf("diff --git a/src")))).toEqual([]);
    expect(changelogHunks(ENTRY_PATCH.replaceAll("CHANGELOG.md", "docs/CHANGELOG.md"))).toEqual([]);
  });
});

describe("editUnreleased()", () => {
  it("inserts an entry whose trailing context another [Unreleased] entry has since moved", () => {
    expect(editUnreleased(DRIFTED, changelogHunks(ENTRY_PATCH))).toBe(DRIFTED_WITH_ENTRY);
  });

  it("still applies where nothing drifted", () => {
    expect(editUnreleased(WRITTEN_AGAINST, changelogHunks(ENTRY_PATCH))).toBe(WRITTEN_AGAINST.replace("- Old.", "- New.\n- Old."));
  });

  it("removes the entry a plant takes out, wherever the reference put it", () => {
    expect(editUnreleased(DRIFTED_WITH_ENTRY, changelogHunks(UNENTRY_PATCH))).toBe(DRIFTED);
  });

  it("refuses a hunk whose anchor stands only in a released section", () => {
    expect(editUnreleased(DRIFTED, changelogHunks(RELEASED_PATCH))).toBeUndefined();
  });

  it("refuses to remove an entry [Unreleased] does not hold", () => {
    expect(editUnreleased(DRIFTED, changelogHunks(UNENTRY_PATCH))).toBeUndefined();
  });

  it("refuses a changelog with no [Unreleased] section", () => {
    expect(editUnreleased(DRIFTED.replace("## [Unreleased]", "## [1.1.0]"), changelogHunks(ENTRY_PATCH))).toBeUndefined();
  });

  it("creates the anchor heading in a just-released [Unreleased], in place of the placeholder", () => {
    expect(editUnreleased(JUST_RELEASED, changelogHunks(ENTRY_PATCH))).toBe(RELEASED_WITH_ENTRY);
  });

  it("creates the anchor heading in an [Unreleased] that holds nothing", () => {
    expect(editUnreleased(BARE_UNRELEASED, changelogHunks(ENTRY_PATCH))).toBe(RELEASED_WITH_ENTRY);
  });

  it("creates the anchor heading between the subsections that precede and follow it", () => {
    expect(editUnreleased(AROUND_ADDED, changelogHunks(ENTRY_PATCH))).toBe(AROUND_ADDED_WITH_ENTRY);
  });

  it("creates the anchor heading after the last subsection when none follows it", () => {
    expect(editUnreleased(BEFORE_ADDED, changelogHunks(ENTRY_PATCH))).toBe(BEFORE_ADDED_WITH_ENTRY);
  });

  it("refuses to create a heading for a hunk that removes lines", () => {
    expect(editUnreleased(JUST_RELEASED, changelogHunks(UNHEADING_PATCH))).toBeUndefined();
  });
});
