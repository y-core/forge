import { describe, expect, it } from "bun:test";

import { BACKUP_BOOKMARK_PATTERN } from "./bookmark";

const isBackupBookmark = (value: string): boolean => new RegExp(`^${BACKUP_BOOKMARK_PATTERN}$`).test(value);

describe("BACKUP_BOOKMARK_PATTERN", () => {
  it("takes a D1 bookmark and a local dump's marker", () => {
    expect(["00000085-0000024c-00004c6d-8e61117bf38d7adb", "local-1793584800000"].map(isBackupBookmark)).toEqual([true, true]);
  });

  it("refuses anything else, so no other name reads as a dump", () => {
    const refused = ["B9", "local-", "local-x", "A", "../escape", "a/b"];
    expect(refused.map(isBackupBookmark)).toEqual(refused.map(() => false));
  });
});
