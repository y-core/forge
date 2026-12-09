import { deflate } from "./deflate";
import { pdfEncoder } from "./objects";
import type { PdfObject, PdfXrefEntry } from "./types";

const XREF_ROW = 7;

/** How many objects one `/ObjStm` container packs before the next is opened. @internal */
export const PACKED_PER_STREAM = 512;

// `/W [1 4 2]`: one byte of type, four of offset and two of generation, each big-endian.
/** The cross-reference table as the field data an `/XRef` stream carries, one row per object. @internal */
export function xrefRows(entries: readonly PdfXrefEntry[]): Uint8Array<ArrayBuffer> {
  const rows = new Uint8Array((entries.length + 1) * XREF_ROW);
  const view = new DataView(rows.buffer);
  // Object 0 heads the free list, and its generation is the one place `65535` is written.
  view.setUint16(5, 0xffff);
  entries.forEach((entry, index) => {
    const at = (index + 1) * XREF_ROW;
    const packed = "container" in entry;
    rows[at] = packed ? 2 : 1;
    view.setUint32(at + 1, packed ? entry.container : entry.offset);
    if (packed) view.setUint16(at + 5, entry.index);
  });
  return rows;
}

// Offsets are encoded byte lengths, never `String.length`: one non-ASCII byte would shift every later object.
/** One `/ObjStm` body: the pair table, the dictionaries it packs, and the two deflated together. @internal */
export async function objectStreamBody(group: readonly PdfObject[]): Promise<PdfObject["body"]> {
  const bodies = group.map((object) => `${String(object.body)}\n`);
  let offset = 0;
  const pairs = group.map((object, index) => {
    const pair = `${object.id} ${offset}`;
    offset += pdfEncoder.encode(bodies[index] ?? "").length;
    return pair;
  });
  const table = `${pairs.join(" ")}\n`;
  const deflated = await deflate(pdfEncoder.encode(table + bodies.join("")));
  const head = `<< /Type /ObjStm /N ${group.length} /First ${pdfEncoder.encode(table).length} /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`;
  return { head, bytes: deflated, tail: "\nendstream" };
}
