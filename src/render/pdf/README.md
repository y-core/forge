---
title: PDF Output
description: "The server-rendered PDF engine: a renderer that answers a Result, a palette that accepts hex and nothing else, and a page ceiling."
audience: consumer
---

# `@y-core/forge/render/pdf`

You render a printable PDF inside the Worker, with no browser and no runtime dependency.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";
```

## Getting started

Make one renderer with the options that hold for every document, and keep it. `render` is async and answers a `Result` whose error is a
`PdfRenderError`, named by its `kind`.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";
import { ContentDisposition, createFragmentResponse, createPdfResponse } from "@y-core/forge/http";
import { renderError } from "@y-core/forge/render/htmx";

const renderer = createPdfRenderer({ maxPages: 8 });

async function download() {
  const rendered = await renderer.render(doc);
  if (!rendered.ok) {
    log.error("pdf render failed", { kind: rendered.error.kind });
    return createFragmentResponse(renderError("The document could not be produced."), 500);
  }

  return createPdfResponse(rendered.data, 200, {
    "content-disposition": new ContentDisposition({ type: "attachment", filename: "declaration.pdf" }).toString(),
  });
}
```

## Composing a document

A document is a list of elements: form components such as `Heading` and `Field`, built from layout primitives such as `Stack`, `Row` and `Text`.
Wrap content in `KeepTogether` to stop a page break inside it.

```ts
import { Field, Heading, Note } from "@y-core/forge/render/pdf";

const doc = {
  title: "Declaration of interest",
  content: [
    Heading({ children: "Part A - the declarant" }),
    Field({ fields: [{ label: "Surname", value: "Du Toit" }] }),
    Field({ fields: [{ label: "Identity number" }] }), // no value: a ruled line to write on
    Note({ children: "Complete every section in black ink." }),
  ],
};
```

### Writing a document as JSX

Name this namespace in the file's JSX pragma; `@y-core/forge/render/jsx` does not work for PDF components. A `Table` takes its cells in `header` and
`rows`, and every other component takes `children`. A `Row`'s `tracks` are shares of the remaining width, or `{ points }` for a fixed width.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Field, Heading, KeepTogether, Row, Stack, Text } from "@y-core/forge/render/pdf";

const doc = {
  title: "Declaration of interest",
  content: (
    <Stack gap={6}>
      <Heading>Part A - the declarant</Heading>
      <Field fields={[{ label: "Surname", value: "Du Toit" }]} />
      <KeepTogether>
        <Row tracks={[{ points: 120 }, 1]} gap={12}>
          <Text>Email</Text>
          <Text>a@b.example</Text>
        </Row>
      </KeepTogether>
    </Stack>
  ),
};
```

`render` lowers a JSX tree itself. Call `convertToPdfElements` only when you need the elements before the render.

## Choosing page, metadata and tagging options

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({
  page: { size: "letter", orientation: "landscape", margin: { all: 40, left: 72 } },
  maxPages: 20,
  orphans: 2,
  widows: 2,
  compress: false,
  metadata: "standard",
  info: { title: "Declaration of interest", author: "Meridian Attorneys" },
  tagged: true,
  lang: "en-ZA",
});
```

- **Paper**: a named size from `pdfPageSizes`, or `points: [width, height]` in portrait. `resolvePdfPage` settles a page spec into points.
- **Page count**: a document longer than `maxPages` fails with kind `"max-pages"` and produces no bytes, and so does a `maxPages` that is `NaN` or
  below 1. The default is `DEFAULT_PDF_MAX_PAGES`.
- **Page breaks**: `orphans` and `widows` default to `DEFAULT_ORPHANS` and `DEFAULT_WIDOWS`. A word wider than its column overflows; pass
  `Text({ breakWord: true })` to let that run be cut. A title, intro or subtitle too long for its page continues on the next one.
- **Compression**: on by default. `compress: false` writes a `%PDF-1.4` file that you can read in a text editor. In a test, assert what a stream
  inflates to, not its compressed bytes.
- **Metadata**: `"standard"` writes `/Info`, `/ID`, an XMP packet and an outline built from the headings.
- **Tagging**: a structure tree for screen readers, on by default when `fonts` carries a face. `lang` defaults to `DEFAULT_PDF_LANG`. Give `alt` to
  an image, a path or a letterhead mark that a reader is meant to announce.

## Adding running headers and footers

A `header` or `footer` repeats on every page, outside the flowing content. `PageNumber` sets the current page, or with `total` the page count.

```ts
import { createPdfRenderer, PageNumber, Row, Text } from "@y-core/forge/render/pdf";

const renderer = createPdfRenderer({ page: { size: "a4" } });
const doc = { title: "Declaration", footer: Row({ children: [PageNumber(), Text({ children: " of " }), PageNumber({ total: true })] }), content };
```

If your `maxPages` has more digits than `DEFAULT_PDF_MAX_PAGES`, pass a matching `digits`, such as `PageNumber({ digits: 4 })`.

## Laying out a table

Use a `Table` when columns must agree across rows. Its header row repeats on each page that the table continues onto,
except where a split row continues. A row splits only when it does not fit on one page under the header. It then sets its cells one below another.
A cell that cannot break, such as an image, fails with kind `"overflow"` when it opens a row and does not fit under the header.

```ts
import { Table, Text } from "@y-core/forge/render/pdf";

Table({
  tracks: [{ points: 120 }, 1, 1],
  header: [Text({ children: "Class" }), Text({ children: "Held" }), Text({ children: "Percentage" })],
  rows: holdings.map((one) => [Text({ children: one.class }), Text({ children: one.held }), Text({ children: one.percentage })]),
});
```

## Adding links

`Link` puts a link over whatever it wraps. A destination is a URI with a scheme in `LINK_SCHEMES`, or a 0-based page index such as `{ page: 2 }`.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Link, Text } from "@y-core/forge/render/pdf";

<Link to={{ uri: "https://example.org/terms" }}>
  <Text>The full terms</Text>
</Link>;
```

A link works in a `header` or `footer` too, unless the document is tagged: `render` then fails with kind `"link"`, because page furniture has no
place in the structure tree. Move the link into `content`, or set `tagged: false`.

In a tagged document, wrap a `Link` around something a screen reader can announce as a link: text, a drawing with `alt`, or a row or table holding
them. A drawing without `alt` renders as a link too, but a screen reader finds no name for it. These do not count:

- space, such as a `Spacer`, a `Stack`'s `gap` or blank text;
- decoration, such as a `Divider` or the background of a `Panel`;
- the items of a `TickList` or `OptionGroup`, which the structure tree holds as list items;
- a `Link` inside it, which stays a link to its own target.

A `Link` around nothing else fails the render with kind `"link"`. Beside text, a line or element that holds nothing else is left out of the link.

Keep linked content on one page, with no `PageBreak` inside. A screen reader then announces each cell of a `Table` as a link of its
own. It announces a `Row`, `KeepTogether` or `Panel` as one link, which also covers the space and any inner `Link` it holds. Content that breaks
across pages is announced as several links.

## Setting colors with a palette

`createPdfPalette` takes colors as `#rrggbb` or `#rrggbbaa`, keyed by the names in `pdfInkNames`. A role the palette does not name keeps the default
color.

```ts
import { createPdfPalette, createPdfRenderer } from "@y-core/forge/render/pdf";

const palette = createPdfPalette({ heading: "#1f4e79", rule: "#1f4e79", letterhead: "#1f4e79" });
if (!palette.ok) throw new Error(palette.error.message);

createPdfRenderer({ palette: palette.data });
```

## Drawing shapes and gradients

Record a path with `createPdfPen`, then fill or stroke it with `Path`. `Panel` draws a filled box, with optional rounded corners, behind its
children and keeps them on one page.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { createPdfPen, Panel, Path, Text } from "@y-core/forge/render/pdf";

const chevron = createPdfPen().move(0, 0).line(6, 6).line(0, 12).commands();

<>
  <Path commands={chevron} height={12} stroke={[0.2, 0.2, 0.2]} weight={1.5} />
  <Panel radius={{ topLeft: 12, bottomRight: 4 }} padding={12} fill={[0.96, 0.96, 0.96]}>
    <Text>Declared under oath</Text>
  </Panel>
</>
```

For a gradient, pass a shading as `fill` in place of an ink, such as
`{ kind: "axial", from: [0, 0], to: [0, 12], stops: [{ at: 0, ink: [1, 1, 1] }, { at: 1, ink: [0, 0, 0] }] }`. Its coordinates start at the top-left
of the shape's box.

## Drawing a QR code

`QrCode` encodes `value` and draws the symbol with its quiet zone. Give it `size`, the whole side in points, or `moduleSize`, one module's side.
`alt` is what a reader announces. A `value` too long for any symbol fails the render with kind `"qr-code"`.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { QrCode } from "@y-core/forge/render/pdf";

<QrCode value={invoiceUrl} alt='QR code for invoice 42' size={72} />;
```

## Adding a mark to the letterhead

A letterhead mark is an SVG that `@y-core/forge/tooling/assets` converts to paths at build time. Read the artifact it writes with `readPdfArtwork`:

```ts
import { readPdfArtwork } from "@y-core/forge/render/pdf";

const mark = readPdfArtwork(JSON.parse(markJson));
if (!mark.ok) throw new Error(mark.error.message);
const letterhead = { name: "Meridian Attorneys", tagline: "Commercial practice", email, phone, mark: mark.data, markWidth: 250 };
```

To convert an SVG outside the asset pipeline, call `convertSvgToMark` from `@y-core/forge/render/pdf/build`. It reads `path`, `circle`, `ellipse`,
`rect` and `polygon` shapes with an opaque hex `fill`, `stroke` and `stroke-width`, and moves them by the `viewBox` origin. It throws on any
other element or attribute and names it, such as `rx`, `fill-rule`, `clipPath` or a transform, and on an arc in a path. Attributes that only label,
such as `id`, `class` and `aria-*`, are allowed.

## Testing a layout without comparing bytes

`describePdfLayout` returns where each drawing landed, and `formatPdfLayout` writes that as one line per drawing. Compare the text with
`@y-core/forge/testing/snapshot`.

```ts
import { describePdfLayout, formatPdfLayout } from "@y-core/forge/render/pdf";

const described = describePdfLayout(doc, rendererOptions);
if (!described.ok) throw new Error(described.error.message);
const fixture = formatPdfLayout(described.data);
```

## Auditing a render before you make it

`auditPdf` checks a document and its options against conformance before you render. Each finding says what to change.

```ts
import { auditPdf } from "@y-core/forge/render/pdf/audit";

const findings = auditPdf(doc, rendererOptions);
if (findings.length > 0) throw new Error(findings.map((finding) => finding.message).join("\n"));
```

## Adding images

`createPdfImage` reads JPEG or PNG bytes and answers a `Result`. Build a `PdfImage` only through it. `Image` fills its box's width unless you give a
`height`.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { createPdfImage, Image } from "@y-core/forge/render/pdf";

const logo = await createPdfImage(bytes);
if (!logo.ok) throw new Error(logo.error.message);

<Image image={logo.data} width={120} />;
```

## Choosing fonts

The base-14 faces need no embedding and set WinAnsi (`winAnsiCharacters`). Text outside that set fails the render with kind `"encoding"` until you
supply a face that covers it.

Font packs come from the asset pipeline, which subsets each face to the text you name in `config/assets.config.ts`; the
[next section](#making-a-tagged-document-conform) shows the entry. Read the packs once, at module scope. `createPdfFontSet` matches a face by
family, weight and style, as CSS does, and `readPdfEmbeddedFonts` turns a whole pack into faces for `createPdfRenderer({ fonts })`:

```ts
import { createPdfFontSet, readPdfEmbeddedFonts, readPdfFontPack } from "@y-core/forge/render/pdf/fonts";

const pack = readPdfFontPack(packJson, (path) => bytesOf(path));
if (!pack.ok) throw new Error(pack.error.message);
const fonts = createPdfFontSet([pack.data]);
const face = fonts.match({ family: "Oswald", weight: 700, style: "italic" });

// Or every face in the pack, named as the document refers to it:
const embedded = readPdfEmbeddedFonts(packJson, (path) => bytesOf(path), (one) => one.postScriptName);
```

Give each face a name of its own. `readPdfEmbeddedFonts` and `render` refuse two faces under one name with kind `"font"`, because a run finds its
face by that name. For the same reason `render` refuses a `Text` whose `font` differs from the face `fonts` holds under that name.

### Making a tagged document conform

An embedded face changes where lines break. To keep the pagination you tested against Helvetica, use Arimo, which has the same metrics and an OFL
license with no Reserved Font Name.

```ts
// config/assets.config.ts
import { winAnsiCharacters } from "@y-core/forge/render/pdf";

const config = {
  fonts: {
    subsets: [{ family: "Arimo", from: "node_modules/…/Arimo-Regular.ttf", to: "fonts/arimo-400.ttf", covering: winAnsiCharacters }],
  },
};
```

Then build the face from the match. `sfnt` is optional on a matched face, so check it rather than assert it.

```ts
import type { PdfEmbeddedFont, PdfRendererOptions } from "@y-core/forge/render/pdf";

const matched = fonts.match({ family: "Arimo", weight: 400 });
if (!matched.ok) throw new Error(matched.error.message);
const { metrics, sfnt } = matched.data;
if (sfnt === undefined) throw new Error("Arimo 400 carries no sfnt: the pack ships metrics only");

const arimo: PdfEmbeddedFont = { name: "body", postScriptName: matched.data.postScriptName, sfnt, glyphs: metrics.glyphs, metrics };

const options: PdfRendererOptions = { fonts: [arimo], metadata: "standard", info: { title: doc.title } };
```

Run `auditPdf(doc, options)` before the render; it returns `[]` when the options can produce a conformant file.

### Setting text in an embedded face

Pass faces to `createPdfRenderer({ fonts })`. Then name a face for one run with `Text({ font })`, or for the whole document with `defaultFont`, one
face per weight. A list of faces falls back per code point, with the base-14 pair last.

```ts
import { createPdfRenderer, Text } from "@y-core/forge/render/pdf";

const renderer = createPdfRenderer({ fonts: [oswald, oswaldBold, fallbackFace], defaultFont: { regular: "oswald", bold: "oswald-bold" } });
const title = Text({ children: "Zürich", font: [oswald, fallbackFace] });
```

## Producing an archival copy

Pass `archival` to request PDF/A at a part 2 or part 3 level. Ask for part 3 (`a-3b`, `a-3u`, `a-3a`) when the archive asks for it or when you
attach files. A level needs `info.created`, `metadata: "standard"` and an embedded face for every run; `a-2a` and `a-3a` also need `tagged`.

```ts
import type { PdfRendererOptions } from "@y-core/forge/render/pdf";

const archivalOptions = {
  archival: "a-2b",
  metadata: "standard",
  fonts: [face],
  defaultFont: { regular: "body", bold: "body" },
  info: { title: "Declaration of interest", created: new Date("2026-09-21T09:30:00Z") },
} satisfies PdfRendererOptions;
```

Run `auditPdf` first: it reports each missing requirement. Forge does not validate the output against the PDF/A or PDF/UA specifications, so run an
external checker before you rely on conformance.

## Attaching a file

`attachments` embeds files in the document, such as the XML that an invoice was rendered from. Give each attachment a unique `name`, a `mime` type
and a `modified` date. An archival render takes attachments only at a part 3 level.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({
  ...archivalOptions,
  archival: "a-3b",
  attachments: [{ name: "invoice.xml", mime: "application/xml", bytes: xml, relationship: "Source", modified: new Date("2026-10-14T08:55:00Z") }],
});
```

## Reading a PDF's attachments

`@y-core/forge/render/pdf/attachments` reads the files that a PDF embeds, from untrusted input, in a Worker or a browser. Each file comes back as a
`PdfAttachment`, which you can attach to another render.

```ts
import { readPdfAttachments } from "@y-core/forge/render/pdf/attachments";

async function readInvoice(bytes: Uint8Array) {
  const read = await readPdfAttachments(bytes);
  if (!read.ok) {
    log.warn("pdf attachments refused", { reason: read.error.message });
    return new Response("The PDF could not be read.", { status: 422 });
  }
  const xml = read.data.find((file) => file.mime === "application/xml");
}
```

The default limits suit a Worker's memory. Pass `limits` to change them; `PdfAttachmentLimits` names each one and its default. The error message is
safe to log, because it names an attachment only by its position.

## Gotchas

- `Row`, `Table`, `Field` and `QrCode` throw a `RangeError` when called with more cells than tracks, a field outside its row, or a `QrCode`
  size that is not a finite number above 0. Fix the call.
- If you pass a face whose `sfnt` is missing to `fonts`, `render` and `auditPdf` throw a `TypeError`. Check `sfnt` before you pass the face.
- If you write an adapter for `PdfEmbeddedMetrics`, give `bbox`, `ascent` and `descent` in the face's own units. The engine scales them.
- If a tagged render writes metadata, its XMP packet declares PDF/UA whether or not `auditPdf` passes. Gate the render on an empty audit.
- If a reader must hear text, put it in `content`. `auditPdf` does not check `header` or `footer`.
- If a PNG is interlaced or carries a `tRNS` chunk, or a JPEG is progressive or ends before its image data, `createPdfImage` refuses it. Re-save an
  interlaced PNG as non-interlaced, and a `tRNS` PNG as RGBA.
- If two attachments read back share one embedded stream, they share one `bytes` array. Copy it before you write to it.
- If a PDF has no `/EmbeddedFiles` tree, `readPdfAttachments` fails. A tree that lists no file reads as `ok([])`.
- The engine takes no HTML and no CSS.

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — the rulings on `maxPages`, `tagged`, word overflow, PDF/A-1 and what the engine leaves out
- [`src/http/README.md`][http-readme] — `createPdfResponse`, which sends the rendered bytes

[http-readme]: ../../http/README.md
[n-5j]: ../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
