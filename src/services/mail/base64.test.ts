import { describe, expect, it } from "bun:test";

import { convertContentToBytes, encodeBase64 } from "./base64";

function referenceBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe("encodeBase64", () => {
  it("matches the platform's encoding", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
    expect(encodeBase64(bytes)).toBe(referenceBase64(bytes));
  });

  it("encodes a multi-megabyte buffer without overflowing the stack", () => {
    const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 256);
    expect(encodeBase64(bytes)).toBe(referenceBase64(bytes));
  });
});

describe("convertContentToBytes", () => {
  it("views an ArrayBuffer and passes a Uint8Array through", () => {
    const view = new Uint8Array([1, 2]);
    expect(convertContentToBytes(view)).toBe(view);
    expect([...convertContentToBytes(view.buffer)]).toEqual([1, 2]);
  });
});
