import { Fragment } from "../jsx/jsx-runtime";
import type { PdfBlock, PdfContent, PdfElement } from "./types";

interface Descriptor {
  type: unknown;
  props: Record<string, unknown>;
}

/** A block as the opaque element a component answers with. @internal */
export function sealPdfElement(block: PdfBlock): PdfElement {
  return block as unknown as PdfElement;
}

/** The block behind an element, which every element a component built is. @internal */
export function openPdfElement(element: PdfElement): PdfBlock {
  return element as unknown as PdfBlock;
}

/** Every block in `elements`, each followed by the blocks it contains, depth first. @internal */
export function* walkPdfBlocks(elements: readonly PdfElement[]): Generator<PdfBlock> {
  for (const element of elements) {
    const block = openPdfElement(element);
    yield block;
    yield* walkPdfBlocks(block.children ?? []);
  }
}

function isElement(value: unknown): value is PdfElement {
  return typeof value === "object" && value !== null && typeof (value as Partial<PdfBlock>).fragments === "function";
}

function isDescriptor(value: unknown): value is Descriptor {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

function isText(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function loweredChildren(raw: unknown): unknown {
  if (isText(raw)) return String(raw);
  if (Array.isArray(raw) && raw.length > 0 && raw.every(isText)) return raw.map(String).join("");
  return convertToPdfElements(raw as PdfContent);
}

/** A tree of components — factory calls, JSX descriptors, fragments and arrays — flattened to elements. @public */
export function convertToPdfElements(content: PdfContent): PdfElement[] {
  if (content === null || content === undefined || typeof content === "boolean") return [];
  if (Array.isArray(content)) return content.flatMap((child) => convertToPdfElements(child as PdfContent));
  if (isElement(content)) return [content];
  if (!isDescriptor(content)) return [];

  const { type, props } = content;
  const children = loweredChildren(props.children);
  if (type === Fragment) return Array.isArray(children) ? (children as PdfElement[]) : [];
  if (typeof type !== "function") return [];
  const built = (type as (given: Record<string, unknown>) => unknown)({ ...props, children });
  return convertToPdfElements(built as PdfContent);
}
