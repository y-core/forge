import { describe, expect, it } from "bun:test";

import { isD1Bookmark } from "./bookmark";

describe("isD1Bookmark()", () => {
  it("accepts D1's four hex groups, whatever the case, with a last group of 16 to 64 digits", () => {
    const bookmarks = [
      "00000085-0000024c-00004c6d-8e61117bf38d7adb",
      "00000085-0000024C-00004C6D-8e61117bf38d7adb71b934ebbf891683",
      `00000000-00000000-00000000-${"f".repeat(64)}`,
    ];
    expect(bookmarks.map(isD1Bookmark)).toEqual([true, true, true]);
  });

  it("refuses a value that is not D1's grammar, a local backup's marker included", () => {
    const refused = [
      "",
      "B9",
      "local-1793584800000",
      "../escape",
      "00000085-0000024c-00004c6d-8e61117bf38d7ad",
      `00000000-00000000-00000000-${"f".repeat(65)}`,
      "0000008g-0000024c-00004c6d-8e61117bf38d7adb",
    ];
    expect(refused.map(isD1Bookmark)).toEqual(refused.map(() => false));
  });
});
