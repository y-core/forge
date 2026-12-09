import { describe, expect, test } from "bun:test";

import { inflatedDuring } from "./attachments/inflate.fixture";
import { inflate } from "./inflate";
import { deflate } from "./writer/deflate";

const latin1 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, (character) => character.charCodeAt(0));

const MiB = 1024 * 1024;

const SLICE = 64 * 1024;

function incompressible(length: number): Uint8Array<ArrayBuffer> {
  // Deflate cannot shrink random bytes, so their deflated form is at least as long as they are.
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += SLICE) crypto.getRandomValues(bytes.subarray(at, at + SLICE));
  return bytes;
}

const settledStreams = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("inflate", () => {
  test("returns the bytes a stream was deflated from, up to and including a limit equal to their length", async () => {
    const original = Uint8Array.from({ length: 4096 }, (_unused, at) => (at * 7) % 256);
    const deflated = await deflate(original);
    expect(await inflate(deflated)).toEqual(original);
    expect(await inflate(deflated, 4096)).toEqual(original);
  });

  test("returns a stream inflating to many times its deflated size whole, up to a limit equal to its length", async () => {
    const original = Uint8Array.from({ length: 3 * MiB + 5 }, (_unused, at) => at % 251);
    const deflated = await deflate(original);
    expect(deflated.length * 8).toBeLessThan(original.length);
    expect(await inflate(deflated)).toEqual(original);
    expect(await inflate(deflated, original.length)).toEqual(original);
    await expect(inflate(deflated, original.length - 1)).rejects.toThrow(`${original.length - 1}-byte limit`);
  });

  test("returns each payload in a buffer of exactly its inflated length, an empty one's included", async () => {
    const lengths = [0, 1, 4096, 70_000, 3 * MiB + 5];
    const inflated = await Promise.all(lengths.map(async (length) => await inflate(await deflate(new Uint8Array(length).fill(9)))));
    expect(inflated.map((bytes) => bytes.buffer.byteLength)).toEqual(lengths);
  });

  test("refuses a stream inflating one byte past the limit", async () => {
    const deflated = await deflate(new Uint8Array(4096));
    await expect(inflate(deflated, 4095)).rejects.toThrow("4095-byte limit");
  });

  test("refuses a corrupt deflate payload, leaving no rejection unhandled once the stream has settled", async () => {
    await expect(inflate(latin1("not a deflate stream at all"))).rejects.toThrow();
    await settledStreams();
  });

  test("refuses a payload cut off partway, leaving no rejection unhandled once the stream has settled", async () => {
    const whole = await deflate(Uint8Array.from({ length: MiB }, (_unused, at) => (at * 7) % 256));
    await expect(inflate(whole.subarray(0, whole.length >> 1))).rejects.toThrow();
    await settledStreams();
  });

  test("refuses a large run of zeros under a small limit, leaving no rejection unhandled once the stream has settled", async () => {
    const zeros = await deflate(new Uint8Array(16 * MiB));
    await expect(inflate(zeros, 1024)).rejects.toThrow("inflates past the 1024-byte limit");
    await settledStreams();
  });

  test("feeds a payload longer than 64 KiB to the decompressor in 64 KiB slices, and returns it whole", async () => {
    const original = incompressible(200_000);
    const deflated = await deflate(original);
    const slices = Array.from({ length: Math.ceil(deflated.length / SLICE) }, (_unused, at) => Math.min(SLICE, deflated.length - at * SLICE));
    const { settled, fed } = await inflatedDuring(() => inflate(deflated));
    expect(slices.length).toBeGreaterThan(3);
    expect({ settled, fed }).toEqual({ settled: original, fed: slices });
  });

  test("refuses a payload spanning several slices one byte past the limit, and admits it at the limit", async () => {
    const original = incompressible(200_000);
    const deflated = await deflate(original);
    expect(deflated.length).toBeGreaterThan(3 * SLICE);
    expect(await inflate(deflated, original.length)).toEqual(original);
    await expect(inflate(deflated, original.length - 1)).rejects.toThrow(`${original.length - 1}-byte limit`);
  });

  test("stops decompressing a bomb once past the limit rather than inflating it whole", async () => {
    const whole = 16 * MiB;
    const bomb = await deflate(new Uint8Array(whole));
    const { produced } = await inflatedDuring(() => expect(inflate(bomb, 1024)).rejects.toThrow("1024-byte limit"));
    expect(produced).toBeGreaterThan(1024);
    expect(produced).toBeLessThan(whole);
  });
});
