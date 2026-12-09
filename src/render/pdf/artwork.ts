import { err, ok } from "../../result/result";
import { v } from "../../validation/mod";
import type { Ink, PdfArtwork, PdfResult } from "./types";

const coordinate = v.pipe(v.number(), v.finite());

const extent = v.pipe(v.number(), v.finite(), v.gtValue(0));

const channel = v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(1));

const inkSchema = v.pipe(
  v.union([v.strictTuple([channel, channel, channel]), v.strictTuple([channel, channel, channel, channel])]),
  v.transform((ink): Ink => ink),
);

const command = v.variant("op", [
  v.object({ op: v.literal("move"), x: coordinate, y: coordinate }),
  v.object({ op: v.literal("line"), x: coordinate, y: coordinate }),
  v.object({ op: v.literal("curve"), x1: coordinate, y1: coordinate, x2: coordinate, y2: coordinate, x: coordinate, y: coordinate }),
  v.object({ op: v.literal("rect"), x: coordinate, y: coordinate, width: coordinate, height: coordinate }),
  v.object({ op: v.literal("close") }),
]);

const path = v.object({
  commands: v.pipe(v.array(command), v.readonly()),
  fill: v.optional(inkSchema),
  stroke: v.optional(inkSchema),
  weight: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0))),
});

/** The shape a mark must have before this engine draws it. @internal */
export const artworkSchema = v.object({ width: extent, height: extent, paths: v.pipe(v.array(path), v.readonly()), alt: v.optional(v.string()) });

/** `value` as artwork this engine can draw, or a refusal naming the field of `subject` that is not. @internal */
export function checkArtwork(value: unknown, subject: string): PdfResult<PdfArtwork> {
  const checked = v.safeParse(artworkSchema, value);
  if (checked.success) return ok(checked.output);
  const [issue] = checked.issues;
  // Every key is a schema key or an array index, since v.object strips unknown keys, so no input value reaches the message.
  const field = (issue.path ?? []).map((item) => String(item.key)).join(".");
  const at = field === "" ? "" : ` at ${field}`;
  return err({ kind: "artwork", message: `${subject} is malformed${at}` });
}

/** A parsed mark artifact as artwork this engine can draw, or a refusal naming the field that is not. @public */
export function readPdfArtwork(json: unknown): PdfResult<PdfArtwork> {
  return checkArtwork(json, "the artwork");
}
