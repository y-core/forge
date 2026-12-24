import { pdfContainer, Stack } from "./components";
import { convertToPdfElements, openPdfElement, sealPdfElement } from "./tree";
import type { LinkProps, PdfElement } from "./types";

/** Takes a reader somewhere when they activate the run it wraps, and says so to the structure tree. @public */
export function Link(props: LinkProps): PdfElement {
  const children = convertToPdfElements(props.children);
  const owner = Symbol("link");
  const inner = openPdfElement(Stack({ children }));
  return sealPdfElement({
    ...pdfContainer(children),
    audit: { link: true },
    measure: (width, set) => inner.measure(width, set),
    fragments(box, set) {
      return inner.fragments(box, set).map((fragment) => ({
        ...fragment,
        paint(cursor) {
          cursor.linked(owner, props.to, box, () => {
            fragment.paint(cursor);
          });
        },
      }));
    },
  });
}
