import { describe, expect, it } from "bun:test";

import { changelogHunks, editUnreleased } from "./changelog";
import {
  aroundAdded,
  aroundAddedWithEntry,
  bareUnreleased,
  beforeAdded,
  beforeAddedWithEntry,
  fixedDrifted,
  driftedWithEntry,
  ENTRY_PATCH,
  justReleased,
  RELEASED_PATCH,
  releasedWithEntry,
  UNENTRY_PATCH,
  UNHEADING_PATCH,
  writtenAgainst,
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
    expect(editUnreleased(fixedDrifted, changelogHunks(ENTRY_PATCH))).toBe(driftedWithEntry);
  });

  it("still applies where nothing drifted", () => {
    expect(editUnreleased(writtenAgainst, changelogHunks(ENTRY_PATCH))).toBe(writtenAgainst.replace("- Old.", "- New.\n- Old."));
  });

  it("removes the entry a plant takes out, wherever the reference put it", () => {
    expect(editUnreleased(driftedWithEntry, changelogHunks(UNENTRY_PATCH))).toBe(fixedDrifted);
  });

  it("refuses a hunk whose anchor stands only in a released section", () => {
    expect(editUnreleased(fixedDrifted, changelogHunks(RELEASED_PATCH))).toBeUndefined();
  });

  it("refuses to remove an entry [Unreleased] does not hold", () => {
    expect(editUnreleased(fixedDrifted, changelogHunks(UNENTRY_PATCH))).toBeUndefined();
  });

  it("refuses a changelog with no [Unreleased] section", () => {
    expect(editUnreleased(fixedDrifted.replace("## [Unreleased]", "## [1.1.0]"), changelogHunks(ENTRY_PATCH))).toBeUndefined();
  });

  it("creates the anchor heading in a just-released [Unreleased], in place of the placeholder", () => {
    expect(editUnreleased(justReleased, changelogHunks(ENTRY_PATCH))).toBe(releasedWithEntry);
  });

  it("creates the anchor heading in an [Unreleased] that holds nothing", () => {
    expect(editUnreleased(bareUnreleased, changelogHunks(ENTRY_PATCH))).toBe(releasedWithEntry);
  });

  it("creates the anchor heading between the subsections that precede and follow it", () => {
    expect(editUnreleased(aroundAdded, changelogHunks(ENTRY_PATCH))).toBe(aroundAddedWithEntry);
  });

  it("creates the anchor heading after the last subsection when none follows it", () => {
    expect(editUnreleased(beforeAdded, changelogHunks(ENTRY_PATCH))).toBe(beforeAddedWithEntry);
  });

  it("refuses to create a heading for a hunk that removes lines", () => {
    expect(editUnreleased(justReleased, changelogHunks(UNHEADING_PATCH))).toBeUndefined();
  });
});
