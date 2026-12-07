import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { readPostScriptName } from "./font-name";

const sfnt = new Uint8Array(readFileSync("node_modules/@expo-google-fonts/oswald/400Regular/Oswald_400Regular.ttf"));

// A minimal sfnt carrying one `name` record and nothing else — enough for the reader to walk, and
// the only way to exercise the platform-1 encoding, which no font in `node_modules` here ships.
function sfntNaming(platform: number, name: string): Uint8Array {
  const text = platform === 3 ? [...name].flatMap((character) => [0, character.charCodeAt(0)]) : [...name].map((c) => c.charCodeAt(0));
  const table = new Uint8Array(18 + text.length);
  const record = new DataView(table.buffer);
  record.setUint16(2, 1);
  record.setUint16(4, 18);
  record.setUint16(6, platform);
  record.setUint16(8, platform === 3 ? 1 : 0);
  record.setUint16(12, 6);
  record.setUint16(14, text.length);
  table.set(text, 18);

  const font = new Uint8Array(28 + table.length);
  const header = new DataView(font.buffer);
  header.setUint32(0, 0x00010000);
  header.setUint16(4, 1);
  font.set(
    [..."name"].map((c) => c.charCodeAt(0)),
    12,
  );
  header.setUint32(20, 28);
  header.setUint32(24, table.length);
  font.set(table, 28);
  return font;
}

describe("readPostScriptName", () => {
  test("decodes a Windows record as the UTF-16BE the platform writes", () => {
    expect(readPostScriptName(sfntNaming(3, "Inter-Regular"))).toBe("Inter-Regular");
  });

  test("decodes a Macintosh record as the single byte per character that platform writes", () => {
    expect(readPostScriptName(sfntNaming(1, "Inter-Regular"))).toBe("Inter-Regular");
  });

  test("reads the name a real face gives itself, which is what a font descriptor is written as", () => {
    expect(readPostScriptName(sfnt)).toBe("Oswald-Regular");
  });

  test("refuses a face that names itself nothing rather than inventing one", () => {
    expect(() => readPostScriptName(new Uint8Array(12))).toThrow(/names itself nothing/);
  });
});
