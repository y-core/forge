// harfbuzzjs exposes no name table, so `name` is walked directly: ID 6 is the PostScript
// name, which is what a font descriptor and a `/BaseFont` are written as.
/** The face's own PostScript name, read from `name` ID 6 rather than spelled a second time. @public */
export function readPostScriptName(sfnt: Uint8Array): string {
  const view = new DataView(sfnt.buffer as ArrayBuffer, sfnt.byteOffset, sfnt.byteLength);
  const tables = view.getUint16(4);
  for (let at = 0; at < tables; at += 1) {
    const entry = 12 + at * 16;
    if (String.fromCharCode(...sfnt.slice(entry, entry + 4)) !== "name") continue;
    const table = view.getUint32(entry + 8);
    const count = view.getUint16(table + 2);
    const strings = table + view.getUint16(table + 4);
    for (let record = 0; record < count; record += 1) {
      const at6 = table + 6 + record * 12;
      if (view.getUint16(at6 + 6) !== 6) continue;
      const [length, offset] = [view.getUint16(at6 + 8), view.getUint16(at6 + 10)];
      const bytes = sfnt.slice(strings + offset, strings + offset + length);
      // Platform 3 writes UTF-16BE, platform 1 a single byte per character; both spell ASCII here.
      const text = view.getUint16(at6) === 3 ? new TextDecoder("utf-16be").decode(bytes) : String.fromCharCode(...bytes);
      if (text !== "") return text;
    }
  }
  throw new Error("readPostScriptName: name ID 6 absent — this face names itself nothing");
}
