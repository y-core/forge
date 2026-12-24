import { splitByFace } from "./embed";
import { LINE, RULE_WEIGHT, VALUE_SIZE } from "./geometry";
import { DEFAULT_PDF_MAX_PAGES } from "./limits";
import { embeddedWidth, linesOf, preferredWidth, widestOf } from "./measure";
import { splitWords, wrapBy } from "./text";
import { resolveTracks, trackOffsets } from "./tracks";
import { convertToPdfElements, openPdfElement, sealPdfElement } from "./tree";
import type {
  BoxProps,
  DividerProps,
  KeepTogetherProps,
  PageNumberProps,
  PdfBaseFace,
  PdfBox,
  PdfBlock,
  PdfElement,
  PdfEmbeddedFont,
  PdfFaceRun,
  PdfFragment,
  PdfTypesetting,
  RowProps,
  SpacerProps,
  StackProps,
  TextProps,
} from "./types";

function widestPageNumber(digits: number): string {
  return "0".repeat(Math.max(digits, 1));
}

/** What a container declares about the elements it was given: them, and whether it opens a section. @internal */
export function pdfContainer(children: readonly PdfElement[]): Pick<PdfBlock, "children" | "startsSection"> {
  const [first] = children;
  const opens = first === undefined ? undefined : openPdfElement(first).startsSection;
  return { children, ...(opens === undefined ? {} : { startsSection: opens }) };
}

function stack(children: readonly PdfElement[], gap: number): PdfBlock {
  return {
    ...pdfContainer(children),
    measure(width, set) {
      const measured = children.map((child) => openPdfElement(child).measure(width, set));
      return {
        preferred: measured.reduce((most, one) => Math.max(most, one.preferred), 0),
        minimum: measured.reduce((most, one) => Math.max(most, one.minimum), 0),
        height: measured.reduce((total, one) => total + one.height, 0) + gap * Math.max(children.length - 1, 0),
      };
    },
    fragments(box, set) {
      return children.flatMap((child, index) => {
        const own = [...openPdfElement(child).fragments(box, set)];
        if (index === children.length - 1 || gap === 0) return own;
        return [...own, { reserve: 0, advance: gap, paint: (cursor) => void (cursor.y += gap) }];
      });
    },
  };
}

/** Sets a run of type, wrapped to the width of its box. @public */
export function Text(props: TextProps): PdfElement {
  const size = props.size ?? VALUE_SIZE;
  const leading = props.leading ?? LINE;
  const style = { bold: props.bold, tracking: props.tracking };
  const tag = props.tag ?? "value";
  const own = props.font === undefined ? [] : Array.isArray(props.font) ? [...props.font] : [props.font as PdfEmbeddedFont];
  const face: PdfBaseFace = props.bold === true ? "bold" : "regular";
  const facesIn = (set: PdfTypesetting | undefined): PdfEmbeddedFont[] => {
    if (own.length > 0) return own;
    const defaulted = set?.embedded(face);
    return defaulted === undefined ? [] : [defaulted];
  };
  const setting = (set: PdfTypesetting | undefined) => {
    const faces = facesIn(set);
    const coverage = faces.map((one) => ({ name: one.name, covers: (code: number) => one.metrics.advances.has(code) }));
    const byName = new Map(faces.map((one) => [one.name, one]));
    const segments = (text: string): PdfFaceRun[] => (faces.length === 0 ? [{ face: undefined, run: text }] : splitByFace(text, coverage));
    const widthOf = (text: string): number =>
      segments(text).reduce((total, segment) => {
        const one = segment.face === undefined ? undefined : byName.get(segment.face);
        return total + (one === undefined ? preferredWidth(segment.run, size, style) : embeddedWidth(segment.run, size, one.metrics, style));
      }, 0);
    const resort = own.length > 0 ? null : undefined;
    return { segments, widthOf, resort, wrap: (width: number) => wrapBy(props.children, width, widthOf, props.breakWord ?? false) };
  };
  return sealPdfElement({
    ...(own.length === 0 ? {} : { audit: { faces: own } }),
    measure(width, set) {
      const { widthOf, wrap } = setting(set);
      // Per line, because an embedded face gives `\n` a near-zero advance and so measures a whole run as its lines laid end to end.
      const preferred = widestOf(linesOf(props.children), widthOf);
      return { preferred, minimum: widestOf(splitWords(props.children), widthOf), height: wrap(width).length * leading };
    },
    fragments(box, set) {
      const { segments, widthOf, resort, wrap } = setting(set);
      return wrap(box.width).map((line) => ({
        reserve: leading,
        advance: leading,
        paint(cursor) {
          cursor.tagged(tag, () => {
            cursor.y += leading;
            let x = box.x;
            for (const segment of segments(line)) {
              cursor.text(segment.run, x, cursor.y, face, size, props.tracking ?? 0, undefined, segment.face ?? resort);
              x += widthOf(segment.run);
            }
          });
        },
      }));
    },
  });
}

/** Stacks its children one under the next, with `gap` between them. @public */
export function Stack(props: StackProps): PdfElement {
  return sealPdfElement(stack(convertToPdfElements(props.children), props.gap ?? 0));
}

/** Sets its children side by side across its tracks, each in the room its track resolves to. @public */
export function Row(props: RowProps): PdfElement {
  const children = convertToPdfElements(props.children);
  const gap = props.gap ?? 0;
  const tracks = props.tracks ?? children.map(() => 1);
  if (children.length > tracks.length)
    throw new RangeError(`Row: ${children.length} children and ${tracks.length} tracks — give tracks one entry per child, or leave it unset`);
  const boxesIn = (box: PdfBox): PdfBox[] => {
    const widths = resolveTracks(tracks, box.width, gap);
    const offsets = trackOffsets(widths, gap);
    return widths.map((width, index) => ({ x: box.x + (offsets[index] ?? 0), width, height: box.height }));
  };
  return sealPdfElement({
    ...pdfContainer(children),
    measure(width, set) {
      const boxes = boxesIn({ x: 0, width, height: Number.POSITIVE_INFINITY });
      const measured = children.map((child, index) => openPdfElement(child).measure(boxes[index]?.width ?? width, set));
      return {
        preferred: measured.reduce((total, one) => total + one.preferred, 0) + gap * Math.max(children.length - 1, 0),
        minimum: measured.reduce((total, one) => total + one.minimum, 0) + gap * Math.max(children.length - 1, 0),
        height: measured.reduce((most, one) => Math.max(most, one.height), 0),
      };
    },
    fragments(box, set) {
      const boxes = boxesIn(box);
      const advance = children.reduce(
        (most, child, index) => Math.max(most, openPdfElement(child).measure(boxes[index]?.width ?? box.width, set).height),
        0,
      );
      if (advance > box.height) return children.flatMap((child, index) => [...openPdfElement(child).fragments(boxes[index] ?? box, set)]);
      return [
        {
          reserve: advance,
          advance,
          paint(cursor) {
            const top = cursor.y;
            children.forEach((child, index) => {
              cursor.y = top;
              const cell = boxes[index];
              if (cell === undefined) return;
              for (const fragment of openPdfElement(child).fragments(cell, set)) fragment.paint(cursor);
            });
            cursor.y = top + advance;
          },
        },
      ];
    },
  });
}

/** Insets its children from the box it was given, and stacks them. @public */
export function Box(props: BoxProps): PdfElement {
  const children = convertToPdfElements(props.children);
  const padding = props.padding ?? 0;
  const inner = stack(children, props.gap ?? 0);
  return sealPdfElement({
    ...pdfContainer(children),
    measure(width, set) {
      const measured = inner.measure(Math.max(0, width - padding * 2), set);
      return { preferred: measured.preferred + padding * 2, minimum: measured.minimum + padding * 2, height: measured.height + padding * 2 };
    },
    fragments(box, set) {
      const own = inner.fragments({ x: box.x + padding, width: Math.max(0, box.width - padding * 2), height: box.height }, set);
      if (padding === 0) return own;
      const pad = (): PdfFragment => ({ reserve: padding, advance: padding, paint: (cursor) => void (cursor.y += padding) });
      return [pad(), ...own, pad()];
    },
  });
}

/** Sets the page's own number, or the document's page count, which only the writer knows. @public */
export function PageNumber(props: PageNumberProps = {}): PdfElement {
  const size = props.size ?? VALUE_SIZE;
  const style = { bold: props.bold };
  const placeholder = props.total === true ? "page-count" : "page-number";
  const reserved = widestPageNumber(props.digits ?? String(DEFAULT_PDF_MAX_PAGES).length);
  return sealPdfElement({
    measure: () => ({ preferred: preferredWidth(reserved, size, style), minimum: 0, height: LINE }),
    fragments: (box) => [
      {
        reserve: LINE,
        advance: LINE,
        paint(cursor) {
          cursor.y += LINE;
          cursor.tagged("value", () => {
            cursor.text(reserved, box.x, cursor.y, props.bold === true ? "bold" : "regular", size, 0, placeholder);
          });
        },
      },
    ],
  });
}

/** Leaves empty vertical room. @public */
export function Spacer(props: SpacerProps): PdfElement {
  return sealPdfElement({
    measure: () => ({ preferred: 0, minimum: 0, height: props.height }),
    fragments: () => [{ reserve: props.height, advance: props.height, paint: (cursor) => void (cursor.y += props.height) }],
  });
}

/** Rules a line across the width of its box. @public */
export function Divider(props: DividerProps = {}): PdfElement {
  const weight = props.weight ?? RULE_WEIGHT;
  const tag = props.tag ?? "rule";
  return sealPdfElement({
    measure: () => ({ preferred: 0, minimum: 0, height: 0 }),
    fragments: (box) => [
      {
        reserve: 0,
        advance: 0,
        paint(cursor) {
          cursor.tagged(tag, () => {
            cursor.stroked(cursor.channel.rule, () => {
              cursor.segment(box.x, cursor.y, box.width, weight);
            });
          });
        },
      },
    ],
  });
}

/** Starts a new page, unless the page it is on holds nothing yet. @public */
export function PageBreak(): PdfElement {
  return sealPdfElement({
    measure: () => ({ preferred: 0, minimum: 0, height: 0 }),
    fragments: () => [
      {
        reserve: 0,
        advance: 0,
        opensPage: true,
        paint(cursor) {
          if (!cursor.empty) cursor.newPage();
        },
      },
    ],
  });
}

/** Moves its children to the next page together. @public */
export function KeepTogether(props: KeepTogetherProps): PdfElement {
  const children = convertToPdfElements(props.children);
  const inner = stack(children, props.gap ?? 0);
  return sealPdfElement({
    ...pdfContainer(children),
    measure: (width, set) => inner.measure(width, set),
    fragments(box, set) {
      const own = inner.fragments(box, set);
      const advance = own.reduce((total, fragment) => total + fragment.advance, 0);
      if (advance > box.height) return own;
      return [
        {
          reserve: advance,
          advance,
          paint(cursor) {
            for (const fragment of own) fragment.paint(cursor);
          },
        },
      ];
    },
  });
}
