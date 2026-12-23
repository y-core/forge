import { describe, expect, test } from "bun:test";

import { embedFont } from "../embed";
import { createObjectManager } from "../writer/objects";
import { readPdfEmbeddedFonts } from "./embedded";
import type { PdfFontPackData } from "./types";

const UPEM = 2048;
const BBOX = [-1024, -512, 3072, 2048] as const;

const DATA: PdfFontPackData = {
  family: "Inter",
  faces: [
    {
      postScriptName: "Inter-Regular",
      weight: 400,
      style: "normal",
      stretch: 100,
      sfnt: "fonts/inter-400.ttf",
      metrics: {
        unitsPerEm: UPEM,
        ascent: 2048,
        descent: -512,
        bbox: BBOX,
        advances: { "65": 667 },
        glyphs: { "65": 3 },
        kerning: { "65,86": -39 },
      },
    },
  ],
};

const bytes = new Uint8Array([0x00, 0x01, 0x00, 0x00]);
const fixedRead = readPdfEmbeddedFonts(
  DATA,
  () => bytes,
  () => "body",
);
const [FACE] = fixedRead.ok ? fixedRead.data : [];

describe("readPdfEmbeddedFonts", () => {
  test("refuses a pack the engine cannot read, naming the field and not the input's key", () => {
    const [face] = DATA.faces;
    const read = readPdfEmbeddedFonts(
      { ...DATA, faces: [{ ...face, metrics: { ...face?.metrics, glyphs: { "<script>": 3 } } }] },
      () => bytes,
      () => "body",
    );
    expect(read.ok ? undefined : read.error).toEqual({ kind: "font-pack", message: "the font pack is malformed at faces.0.metrics.glyphs" });
  });

  test("refuses a name the caller gives two faces, and takes a name per face", () => {
    const [face] = DATA.faces;
    if (face === undefined) throw new Error("the pack lists no face");
    const pack: PdfFontPackData = { ...DATA, faces: [400, 500, 700].map((weight) => ({ ...face, weight, postScriptName: `Inter-${weight}` })) };
    const grouped = readPdfEmbeddedFonts(
      pack,
      () => bytes,
      (one) => (one.weight >= 700 ? "bold" : "body"),
    );
    expect(grouped.ok ? undefined : grouped.error).toEqual({
      kind: "font",
      message: "two faces of the pack are named `body` — return a different name for each face",
    });
    const apart = readPdfEmbeddedFonts(
      pack,
      () => bytes,
      (one) => one.postScriptName,
    );
    expect(apart.ok ? apart.data.map((one) => one.name) : undefined).toEqual(["Inter-400", "Inter-500", "Inter-700"]);
  });

  test("names the face what the caller calls it and the file what the face calls itself", () => {
    expect(FACE?.name).toBe("body");
    expect(FACE?.postScriptName).toBe("Inter-Regular");
  });

  test("turns the artifact's string-keyed records into the maps the writer addresses", () => {
    expect(FACE?.glyphs.get(0x41)).toBe(3);
    expect(FACE?.metrics.advances.get(0x41)).toBe(667);
    expect(FACE?.metrics.kerning?.get("65,86")).toBe(-39);
    expect(FACE?.sfnt).toEqual(bytes);
  });

  test("carries the bounding box across in font units, leaving the em square as the pack states it", () => {
    expect(FACE?.metrics.bbox).toEqual(BBOX);
    expect(FACE?.metrics.unitsPerEm).toBe(UPEM);
    expect(FACE?.metrics.ascent).toBe(2048);
  });

  test("so the descriptor a reader sees is the box scaled once, by 1000 over the face's em square", () => {
    const manager = createObjectManager();
    if (FACE === undefined) throw new Error("the pack yielded no face");
    embedFont(manager, FACE, manager.reserve());
    const written = manager
      .objects()
      .map((object) => (typeof object.body === "string" ? object.body : object.body.head))
      .join("\n");
    expect(written).toContain(`/FontBBox [${BBOX.map((edge) => (edge * 1000) / UPEM).join(" ")}]`);
  });
});
