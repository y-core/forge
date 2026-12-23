import { describe, expect, it, spyOn } from "bun:test";

import { bytesToHex } from "../../../crypto/primitives/bytes";
import { isHexKey } from "../../../crypto/primitives/strength";
import { generateSecret } from "./random";

describe("generateSecret", () => {
  it("returns 32 bytes as 64 hex characters by default", () => {
    expect(generateSecret()).toMatch(/^[0-9a-f]{64}$/);
  });

  const sizes: { bytes: number; length: number }[] = [
    { bytes: 1, length: 2 },
    { bytes: 16, length: 32 },
    { bytes: 64, length: 128 },
  ];

  for (const { bytes, length } of sizes) {
    it(`returns ${bytes} bytes as ${length} lower-case hex characters`, () => {
      expect(generateSecret(bytes)).toMatch(new RegExp(`^[0-9a-f]{${length}}$`));
    });
  }

  it("returns a value a key root's slot takes", () => {
    expect(isHexKey(generateSecret())).toBe(true);
  });

  it("returns a different value on each call", () => {
    expect(new Set(Array.from({ length: 16 }, () => generateSecret())).size).toBe(16);
  });

  it("takes its bytes from crypto.getRandomValues", () => {
    const filled = spyOn(crypto, "getRandomValues");
    try {
      const secret = generateSecret(4);
      expect(filled.mock.calls.map(([array]) => bytesToHex(array as Uint8Array<ArrayBuffer>))).toEqual([secret]);
    } finally {
      filled.mockRestore();
    }
  });
});
