/** One step of a converted mark, in the artwork's own coordinate space and always cubic. @public */
export type MarkCommandData =
  | { op: "move"; x: number; y: number }
  | { op: "line"; x: number; y: number }
  | { op: "curve"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { op: "close" };

/** One run of a converted mark and the paint it carries, as device-RGB fractions. @public */
export interface MarkPathData {
  commands: MarkCommandData[];
  fill?: [number, number, number] | undefined;
  stroke?: [number, number, number] | undefined;
  weight?: number | undefined;
}

// Written as plain JSON and read back as a `PdfArtwork`: the file on disk is the contract, and the
// test beside the converter holds this type in step with that one.
/** An SVG converted to paths, with the coordinate space its commands are drawn out of. @public */
export interface MarkData {
  width: number;
  height: number;
  paths: MarkPathData[];
}
