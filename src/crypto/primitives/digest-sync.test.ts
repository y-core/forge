import { describe, expect, it } from "bun:test";

import { bytesToHex } from "./bytes";
import { sha256 } from "./digest";
import { sha256Sync } from "./digest-sync";

describe("sha256Sync", () => {
  it("answers what Web Crypto answers at every length around a block boundary, and for text past ASCII", async () => {
    const inputs = [...Array.from({ length: 200 }, (_unused, length) => "a".repeat(length)), "é€😀".repeat(500), "x".repeat(100_000)];
    const expected = await Promise.all(inputs.map(async (input) => bytesToHex(await sha256(input))));
    expect(inputs.map((input) => bytesToHex(sha256Sync(input)))).toEqual(expected);
  });
});
