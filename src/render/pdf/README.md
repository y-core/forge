---
title: PDF Output
description: "The server-rendered PDF engine: a renderer that answers a Result, a palette that accepts hex and nothing else, and a page ceiling."
audience: consumer
---

# `@y-core/forge/render/pdf`

Your Worker renders a page, and you need a printable copy of it. This namespace renders that PDF on the server, inside the Worker, with no
browser, no headless Chromium and no runtime dependency.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";
```

---

## Getting started

`createPdfRenderer` takes the decisions that hold for every document — the page ceiling, the color scheme — and returns a renderer you keep.
`render` is **async and answers a `Result`**: a document that cannot be rendered comes back as a named error to handle, never an exception to catch.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";
import { ContentDisposition, createFragmentResponse, createPdfResponse } from "@y-core/forge/http";
import { renderError } from "@y-core/forge/render/htmx";

const renderer = createPdfRenderer({ maxPages: 8 });

async function download() {
  const rendered = await renderer.render(doc);
  if (!rendered.ok) {
    log.error("pdf render failed", { kind: rendered.error.kind, message: rendered.error.message });
    return createFragmentResponse(renderError("The document could not be produced."), 500);
  }

  return createPdfResponse(rendered.data, 200, {
    "content-disposition": new ContentDisposition({ type: "attachment", filename: "declaration.pdf" }).toString(),
  });
}
```

`http` owns the response and takes bytes without knowing what made them. This namespace never reaches into the response path, and `http` never
depends on this one.

---

## Composing a document

A document is a list of elements: form-vocabulary components such as `Heading` and `Field`, built out of layout primitives such as `Stack`, `Row`
and `Text`. `Stack` puts its children one under the next and is transparent to a page break; `KeepTogether` is the one that is not.

```ts
import { Field, Heading, Note, Row, Stack, Text } from "@y-core/forge/render/pdf";

const doc = {
  title: "Declaration of interest",
  letterhead: { name: "Meridian Attorneys", tagline: "Commercial practice", email: "records@meridian.example", phone: "+27 21 555 0143" },
  content: [
    Heading({ children: "Part A - the declarant" }),
    Field({ fields: [{ label: "Surname", value: "Du Toit" }] }),
    Field({ fields: [{ label: "Identity number" }] }), // no value: ruled for the reader to write on
    Note({ children: "Complete every section in black ink." }),
  ],
};
```

The remaining components each do one thing:

- `Spacer` leaves empty vertical room.
- `Divider` rules a line across the width of its box.
- `PageBreak` starts a new page, unless the page it is on holds nothing yet.
- `TickList` sets a list of tick lines, two to a row.
- `OptionGroup` sets a question and the boxes that answer it.
- `SignatureRow` sets a row of signature cells, each a label over an answer or a rule to write one on.

**A heading keeps its section with it.** Everything after a `Heading` travels with it to the next page, so the head is never stranded at the foot
of a page. A section taller than a page breaks across pages.

### Setting column widths in a row

A `Row` divides its width into **tracks**: a number is a share of what is left, `{ points }` is a fixed width, and `gap` is the only spacing. There
is no `grow`, `shrink`, `basis` or `justify`, so a document is never laid out half in one model and half in another.

```ts
import { Row } from "@y-core/forge/render/pdf";

Row({ tracks: [{ points: 120 }, 1, 1], gap: 12, children: [label, first, second] });
```

### Writing a document as JSX

Every component takes **one props object with `children` inside it**, which is what forge's JSX runtime calls. A `Table` is the exception: it takes
its cells in `header` and `rows`, and each cell takes any content that `children` takes. So the tree above can be written as markup, in a file that
names this namespace's runtime as its JSX source:

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Field, Heading } from "@y-core/forge/render/pdf";

const doc = {
  title: "Declaration of interest",
  content: (
    <>
      <Heading>Part A - the declarant</Heading>
      <Field fields={[{ label: "Surname", value: "Du Toit" }]} />
    </>
  ),
};
```

A container takes JSX children the same way, one or several:

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Box, KeepTogether, Row, Stack, Text } from "@y-core/forge/render/pdf";

const contact = (
  <Stack gap={6}>
    <Box padding={4}>
      <KeepTogether>
        <Row tracks={[{ points: 120 }, 1]} gap={12}>
          <Text>Email</Text>
          <Text>a@b.example</Text>
        </Row>
      </KeepTogether>
    </Box>
  </Stack>
);
```

**A file of PDF components names `@y-core/forge/render/pdf` in its pragma; `@y-core/forge/render/jsx` does not work.** TypeScript resolves the
`JSX` namespace through `jsxImportSource`. The HTML runtime's namespace requires a component to answer with a `JSXElement`, and a PDF component
answers with a `PdfElement`. `@y-core/forge/render/pdf/jsx-runtime` declares the namespace that admits one. It declares no intrinsic elements, so
`<div>` in a document is a compile error rather than something that silently renders nothing.

`content` takes either spelling, and the two produce the same display list. `render` lowers a JSX tree for you. Call `convertToPdfElements` yourself
only when you need the elements before the render.

---

## Setting the paper size and margins

`resolvePdfPage` settles a named size, an explicit point size, an orientation and per-side margins into points. Everything downstream —
measurement, pagination, `/MediaBox` — sees points only.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({ page: { size: "letter", orientation: "landscape", margin: { all: 40, left: 72 } } });
```

`PDF_PAGE_SIZES` is every size the engine names. For an unlisted size, pass `points: [width, height]` in portrait; `orientation` then swaps the two.

---

## Bounding the page count

`maxPages` **bounds pagination itself** ([`NAMESPACES.md`][n-5j] §5j): the page that would cross the ceiling is never built. A document that
overruns produces no bytes at all, not a truncated file:

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

const rendered = await createPdfRenderer({ maxPages: 2 }).render(longDocument);
rendered.ok; // false
if (!rendered.ok) rendered.error.kind; // "max-pages"
```

`DEFAULT_PDF_MAX_PAGES` is the ceiling a renderer takes when the caller names none. For a long document, raise `maxPages` in the call.

---

## Adding running headers and footers

A `header` or `footer` is laid out **once** and repeated on every page, outside the flowing content. The content box gives up exactly the room the
band takes, so a document with a footer breaks sooner.

`PageNumber` is the one value the writer knows and layout does not. A band cannot know which page it lands on, so the component reserves the room
and the writer substitutes the number as it emits:

```ts
import { createPdfRenderer, PageNumber, Row, Text } from "@y-core/forge/render/pdf";

const renderer = createPdfRenderer({ page: { size: "a4" } });
const doc = { title: "Declaration", footer: Row({ children: [PageNumber(), Text({ children: " of " }), PageNumber({ total: true })] }), content };
```

The room is reserved for as many digits as `DEFAULT_PDF_MAX_PAGES` has, so a band's layout does not shift between page 9 and page 10. If a
renderer's `maxPages` has more digits, pass a matching `digits`: `PageNumber({ digits: 4 })`.

---

## Laying out a table

A `Table` is the one construct whose columns agree across every row. They are resolved **once** for the whole table. A header row repeats at the
top of every page the table continues onto, and a row moves whole rather than splitting across the page break.

```ts
import { Table, Text } from "@y-core/forge/render/pdf";

Table({
  tracks: [{ points: 120 }, 1, 1],
  header: [Text({ children: "Class" }), Text({ children: "Held" }), Text({ children: "Percentage" })],
  rows: holdings.map((one) => [Text({ children: one.class }), Text({ children: one.held }), Text({ children: one.percentage })]),
});
```

---

## Controlling where a page breaks

`orphans` and `widows` are applied **at the split index**, before anything is painted. A paragraph that would leave fewer than `orphans` lines at
the foot of a page moves whole. A paragraph that would carry fewer than `widows` lines onto the next page carries more of them. They default to
`DEFAULT_ORPHANS` and `DEFAULT_WIDOWS`.

**A word wider than its column overflows** rather than being cut mid-word ([`NAMESPACES.md`][n-5j] §5j). Pass `Text({ breakWord: true })` to let a
run be cut where a cut is the lesser evil.

---

## Choosing compression and metadata

**Compression is on by default**, and it also settles the file's shape. The default writes a `%PDF-1.5` file with object streams behind a
cross-reference stream, which is what makes a tagged document cost roughly what an untagged one does. Pass `compress: false` for a `%PDF-1.4` file
with a classic `xref` table that you can read in a text editor.

A deflate stream's bytes belong to the runtime's compressor. In a test, assert what a stream _inflates to_, not the stream's bytes.

`metadata: "standard"` writes an `/Info` dictionary from `info` and an `/ID` beside the document's root. The `/ID` goes in the trailer under
`compress: false`, and in the cross-reference stream's own dictionary otherwise. **`/ID` is derived from the uncompressed content, never random.**
Every render of one document is therefore the same file, a caller can cache on content, and the identity survives a change of compressor.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({ metadata: "standard", info: { title: "Declaration of interest", author: "Meridian Attorneys" } });
```

---

## Tagging a document for screen readers

A tagged render writes a structure tree a screen reader follows, a document language, and a request that the viewer show the title rather than the
filename.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({ tagged: true, lang: "en-ZA" });
```

**`tagged` defaults to on wherever `fonts` carries a face** ([`NAMESPACES.md`][n-5j] §5j). Name `tagged` to override the default in either
direction.

**The tree follows the components you wrote**: a heading becomes an `H2`, a paragraph a `P`, and a rule an artifact outside the reading order.

**A drawing enters the tree only with the words a reader announces in its place.** `alt` on an image, a path or a letterhead's mark makes it a
`/Figure`. A drawing without `alt` is an artifact, not a figure that a reader reaches and cannot describe. A tick box announces its own state.

`lang` defaults to `DEFAULT_PDF_LANG`. An explicit `tagged: false` writes no structure object at all: no marked content, no `/StructTreeRoot` and
no `/StructParents`. The file then makes no accessibility claim, rather than a partial one.

---

## Adding links

`Link` wraps whatever it is given and places an annotation over where that run landed. A paragraph broken across a page is therefore a link on
each page, at the rectangle it occupies there rather than the one it was measured in.

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Link, Text } from "@y-core/forge/render/pdf";

<>
  <Link to={{ uri: "https://example.org/terms" }}>
    <Text>The full terms</Text>
  </Link>
  <Link to={{ page: 2 }}>
    <Text>See Part C</Text>
  </Link>
</>
```

A destination is an address outside the document or a page inside it. `LINK_SCHEMES` lists the schemes an address may use, and any other scheme
refuses the render with kind `"link"`. In a tagged document a link is **reachable as well as clickable**: its
structure element carries an object reference to its own annotation, and a screen reader follows that reference.

---

## Writing the XMP packet and outline

`metadata: "standard"` also writes an XMP packet and an outline.

**The packet and `/Info` are derived from one title**; neither is given its own. Metadata blocks that disagree about a document's title are the
ordinary way an otherwise correct file fails a conformance check. The packet carries `dc:title`, and `pdfuaid:part` where the document is also
tagged. The packet is never compressed, because a checker reads it out of the file as it stands.

**The outline is the document's own headings**, nested as the structure tree's sections are: a `Heading({ level: 2 })` sits under the `Heading`
before it, and neither reads a level table of its own. Nothing else becomes a bookmark. A heading that sets no words is left out rather than listed
blank.

---

## Setting colors with a palette

Color enters through one object. `createPdfPalette` names the colors a document draws in, and the engine reads the names rather than carrying
values around. A color scheme is then one thing to change, not a scattering of literals.

```ts
import { createPdfPalette, createPdfRenderer } from "@y-core/forge/render/pdf";

const palette = createPdfPalette({ heading: "#1f4e79", rule: "#1f4e79", letterhead: "#1f4e79" });
if (!palette.ok) throw new Error(palette.error.message);

const renderer = createPdfRenderer({ palette: palette.data });
```

**`#rrggbb` and `#rrggbbaa` are the whole accepted notation.** A named color, `rgb()` and HSL are each refused by name. A non-opaque alpha reaches
the page as a graphics state; an opaque one carries no alpha at all, so a document of solid inks declares none.

**`PDF_INK_NAMES` is the whole set of names a palette takes.** Any other name is a color no page would ever consult. In code it is a type error;
in a palette arriving as JSON it is a refusal that names the offending key.

**A color the palette does not name draws no ink operator at all**; it does not fall back to black. One document can therefore use a brand color
for its headings and leave its rules in the default.

---

## Drawing shapes and gradients

Every shape the engine draws is one path. A pen records moves, lines, curves, rectangles and a close, and the path is then filled, stroked or both.
A rule and a rounded panel use the same mechanism, so a per-corner radius costs nothing extra.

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

`Panel` sizes its box to what its children measure and **keeps them whole**. A background that broke across a page would print on one page and not
the next.

**A gradient replaces a fill; it does not combine with one.** `fill` is an ink or a shading. A shading is axial between two points or radial
between two circles, and its type requires two stops:

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { Path } from "@y-core/forge/render/pdf";

<Path
  commands={chevron}
  height={12}
  alpha={0.4}
  fill={{ kind: "axial", from: [0, 0], to: [0, 12], stops: [{ at: 0, ink: [1, 1, 1] }, { at: 1, ink: [0, 0, 0] }] }}
/>
```

`alpha` on a path applies to that path alone. The engine sets it inside a saved graphics state (`q` … `Q`) and restores the state after the
shape, so whatever is painted after it is not made translucent.

---

## Adding a mark to the letterhead

**Forge holds no artwork of its own.** A letterhead's mark is caller data: an SVG that `@y-core/forge/tooling/assets` converts to paths at build
time, handed to the letterhead as the artifact that step wrote. Read it with `readPdfArtwork`, which checks the artifact rather than trusting it:

```ts
import { readPdfArtwork } from "@y-core/forge/render/pdf";

async function readLetterhead() {
  const mark = readPdfArtwork(JSON.parse(await markJson));
  if (!mark.ok) return mark;
  const letterhead = {
    name: "Meridian Attorneys",
    tagline: "Commercial and estate practice",
    email: "records@meridian.example",
    phone: "+27 21 555 0143",
    mark: mark.data,
    markWidth: 250,
  };
}
```

To convert an SVG outside the asset pipeline, call `convertSvgToMark` from `@y-core/forge/render/pdf/build`, which is what the pipeline runs.

A refusal has kind `"artwork"` and names the malformed field, never its value. **A render checks the mark the same way.** A mark built in code with
a zero width, a non-finite number, an ink outside 0–1 or an unknown op is refused with kind `"artwork"` before anything is written. So is a
`markWidth` that is not a positive number.

The wording is set beside the box the mark occupies, and the block is as tall as the taller of the two. A letterhead with no mark sets its wording
from the left margin. **The mark keeps its own colors**, because they are the mark. Everything set in type takes the palette's `letterhead` ink,
and emits no ink operator at all where the palette names none.

---

## Testing a layout without comparing bytes

`describePdfLayout` answers where every drawing of a document landed, and `formatPdfLayout` writes that out as one drawing per line. A test then
compares text a reviewer can read instead of bytes nobody can.

```ts
import { describePdfLayout, formatPdfLayout } from "@y-core/forge/render/pdf";

const described = describePdfLayout(doc, rendererOptions);
if (!described.ok) throw new Error(described.error.message);
const fixture = formatPdfLayout(described.data);
```

```text
page=1 kind=text tag=title x=56.000 y=74.000 size=14.000 face=bold tracking=1.100 text="DECLARATION OF INTEREST"
page=1 kind=path tag=rule
page=1 kind=image tag=artwork x=56.000 y=109.000 width=120.000 height=36.000 alt="The Meridian mark"
page=1 kind=text tag=label x=56.000 y=158.000 size=9.000 face=bold tracking=0.000 text="Surname"
page=1 kind=text tag=value x=110.511 y=158.000 size=10.000 face=regular tracking=0.000 text="Du Toit"
page=2 kind=text tag=value x=56.000 y=786.000 size=10.000 face=regular tracking=0.000 text="2"
```

**A change of one field value is one token on one line.** Every token is `key=value`, and none is positional. The words come last because they are
the only value of unbounded width. There is no node ordinal: position in the file _is_ drawing order, so inserting a paragraph does not rewrite
every line after it. Numbers are fixed to three places, so a column never moves under a value.

**`describePdfLayout` refuses exactly where a render refuses**, with the same error: an unsupported option, a character the faces cannot set, a
document over the page ceiling. A description that succeeded where `render` refuses would let you sign off on a layout that cannot be produced.

**A page number is already resolved** to the page it landed on, never to the run that reserved its width. Paint is not a drawing, so a palette
change cannot move a line of a committed fixture. Nothing of the display list reaches you: no command list, no placeholder, no embedded face name.

`@y-core/forge/testing/snapshot` compares that text against a committed fixture and reports the lines that differ.

---

## Auditing a render before you make it

`@y-core/forge/render/pdf/audit` reads the document and the options a render is about to be made with. It reports what stands between them and a
conformant file. It is a separate subpath because conformance checking is a choice, and `render` does not charge every document for it.

```ts
import { auditPdf } from "@y-core/forge/render/pdf/audit";

const findings = auditPdf(doc, rendererOptions);
if (findings.length > 0) throw new Error(findings.map((finding) => finding.message).join("\n"));
```

**Each finding says what to do as well as what is wrong.** The audit reads no bytes: it answers from the document and the options, before a render
is made.

The audit reads `content`, containers included, and says nothing about `header` or `footer`. Those are painted as artifacts, which PDF/UA-1 exempts
from `alt`. **Put anything you want a reader to hear in `content`.**

---

## Adding images

`createPdfImage` takes JPEG and PNG bytes, palette and alpha PNGs included, and answers a `Result`:

```tsx
/** @jsxImportSource @y-core/forge/render/pdf */
import { createPdfImage, Image } from "@y-core/forge/render/pdf";

const logo = await createPdfImage(bytes);
if (!logo.ok) throw new Error(logo.error.message);

<Image image={logo.data} width={120} />;
```

A PNG that declares more than `MAX_PDF_IMAGE_PIXELS` pixels is refused unread, before anything is sized from its header.
A PNG with an alpha channel is also refused unread when its rows declare more than `MAX_PDF_IMAGE_BYTES` (16 MiB), counted as height ×
(1 + width × bytes per pixel). That ceiling admits a 2000×2000 8-bit RGBA image and refuses the same image at 16 bits per channel.

`Image` fills the width of its box and scales at the image's own aspect ratio unless it is given a height.

**Some inputs are declined by name rather than handled badly:** an interlaced PNG, a progressive JPEG, and any PNG carrying a `tRNS` chunk. An
interlaced (Adam7) PNG needs a full decode of an input that a caller can re-save in one step. A `tRNS` chunk is color-key transparency, one gray
level or one RGB triple that the file declares clear. PDF carries transparency only as a soft mask, so re-save such a PNG as RGBA to embed it.

---

## Choosing fonts

The base-14 faces need no embedding and cover WinAnsi, which is Latin-1 with the usual punctuation. **A character they cannot set is refused by
name** before a byte is written, rather than printed as something else. This binds what is _set on a page_. A metadata entry is a text string, not a
run, and is written as UTF-16BE once it leaves ASCII, so what a face can draw never bounds what a document may be called.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

const rendered = await createPdfRenderer().render(docContaining("価"));
if (!rendered.ok) rendered.error.kind; // "encoding"
```

Beyond that set, `@y-core/forge/render/pdf/fonts` carries font packs. A document selects a face from them through the **CSS font-matching ladder**:
stretch, then style, then weight, in the order CSS Fonts 4 §5.2 specifies.

```ts
import { createPdfFontSet, readPdfFontPack } from "@y-core/forge/render/pdf/fonts";

const fonts = createPdfFontSet(
  packs.map((pack) => {
    const read = readPdfFontPack(pack, (path) => bytesOf(path));
    if (!read.ok) throw new Error(read.error.message);
    return read.data;
  }),
);
const face = fonts.match({ family: "Oswald", weight: 700, style: "italic" });
```

**A malformed pack is refused, not read.** Both readers take the parsed JSON as `unknown` and answer a `PdfResult`. A pack whose fields are missing,
non-finite or keyed by anything but code points is refused as `kind: "font-pack"`. The message names the field, cut at the record, so no key the
input carries reaches it. Read the packs once, at module scope, since each call checks every record.

The packs come from the asset pipeline. A `fonts.subsets` entry names the face and **the text it covers**, and the build subsets the face to exactly
those glyphs and writes `fonts/packs.json` beside the bytes. The artifact is plain JSON, and that is the whole contract between the build and the
engine: neither names the other's types, and a Worker never parses a font.

```ts
// config/assets.config.ts — the `fonts` field of the `defineAssetsConfig({ … })` call it default-exports
const config = {
  fonts: {
    subsets: [{ family: "Oswald", from: "node_modules/…/Oswald_400Regular.ttf", to: "fonts/oswald-400.ttf", covering: CORPUS }],
  },
};
```

**A whole pack becomes the faces a document embeds in one call.** `readPdfFontPack` feeds the matching ladder. `readPdfEmbeddedFonts` feeds
`createPdfRenderer({ fonts })` directly: it names each built face the way the document refers to it, and carries the `postScriptName` that the
file's `/BaseFont` is written as.

```ts
import { readPdfEmbeddedFonts } from "@y-core/forge/render/pdf/fonts";

const read = readPdfEmbeddedFonts(pack, (path) => bytesOf(path), (face) => (face.weight >= 700 ? "bold" : "body"));
if (!read.ok) throw new Error(read.error.message);
const fonts = read.data;
```

**Hand `bbox`, `ascent` and `descent` over in the face's own units, and `advances` and `kerning` per 1000-unit em**, as `PdfEmbeddedMetrics`
documents. The engine scales the first three itself, so an adapter that also scales them shrinks every face whose em is not 1000 units.

### Making a tagged document conform

A conformance checker asks the file for the glyphs it draws with. The base-14 faces are not in the file, so a tagged document set in them conforms
only as far as whatever face the viewer substitutes. That face is not a property of the file, which is why **supplying `fonts` makes `tagged`
default to `true`**. `auditPdf` reports the tagged-on-base-14 combination, so a caller who skips this step learns it from the audit rather than from
a failed check.

**Pick a metric-compatible face, and the pagination you signed off on survives.** An embedded run is measured against the face's own advances and
its own pair table, never against the Helvetica table. An arbitrary face therefore renders correctly and _reflows_: lines break in different places,
and a two-page declaration can become three. A face drawn to Helvetica's metrics reflows nowhere.

| Face | License | Use it? |
| --- | --- | --- |
| **Arimo** | OFL 1.1 | Yes. Metric-compatible with Arial, which is drawn to Helvetica's metrics across WinAnsi. |
| Liberation Sans | OFL 1.1 | Yes, under a new name. Its license names a Reserved Font Name. |
| Nimbus Sans | AFPL/GPL + font exception | No. The exception covers the documents you produce, not the font file that a pack ships. |

Subsetting a face modifies it, so a Reserved Font Name in its license binds the subset you ship: that license lets the built face ship only under
another name. Arimo's license names no Reserved Font Name, so its subset keeps its name.

Name the face and the text it covers in `config/assets.config.ts`, then hand the built pack to the renderer:

```ts
// config/assets.config.ts — `covering` is the corpus, and WinAnsi is the whole of what the base-14 faces set
import { WIN_ANSI_CHARACTERS } from "@y-core/forge/render/pdf";

const config = {
  fonts: {
    subsets: [{ family: "Arimo", from: "node_modules/…/Arimo-Regular.ttf", to: "fonts/arimo-400.ttf", covering: WIN_ANSI_CHARACTERS }],
  },
};
```

Then match the face out of the pack, and name it as the face the document embeds. `tagged` is not named anywhere: supplying `fonts` turns it on.

```ts
import type { PdfEmbeddedFont, PdfRendererOptions } from "@y-core/forge/render/pdf";

// `fonts` is the font set built under "Choosing fonts".
const matched = fonts.match({ family: "Arimo", weight: 400 });
if (!matched.ok) throw new Error(matched.error.message);

const { metrics, sfnt } = matched.data;
// A pack may ship metrics only, and a face with no bytes is the one that cannot conform — see below.
if (sfnt === undefined) throw new Error("Arimo 400 carries no sfnt: the pack ships metrics only");

const arimo: PdfEmbeddedFont = {
  name: "body",
  postScriptName: matched.data.postScriptName,
  sfnt,
  glyphs: metrics.glyphs,
  metrics,
};

const options: PdfRendererOptions = { fonts: [arimo], metadata: "standard", info: { title: doc.title } };
```

**`PdfFace.sfnt` is optional, so check it where you build the face.** A pack that ships metrics only measures correctly and embeds nothing.
Silencing the error with `!` produces the file this section exists to prevent: `fonts` is non-empty, `tagged` therefore defaults to `true`,
`auditPdf` reports nothing, and the tagged document still carries no glyphs. Neither the engine nor the audit can see the difference, because both
read a face that says it has bytes. Pass a face to `fonts` only when it has `sfnt`.

`auditPdf(doc, options)` returns `[]` when nothing stands between those options and a conformant file. Run it before the render, not after.

### Setting a run in an embedded face

`Text({ font })` takes the face itself. `createPdfRenderer({ fonts })` is given the same faces, so the writer can embed each face once and name it
in every page's resources:

```ts
import { createPdfRenderer, Text } from "@y-core/forge/render/pdf";

const renderer = createPdfRenderer({ fonts: [oswald] });
const doc = { title: "Declaration", content: [Text({ children: "Declaration of interest", font: oswald })] };
```

**The text of an embedded run stays selectable, searchable and copyable**, which a legal document requires. A kerned line breaks where the face it
is set in says it does, and the kern reaches the page.

**`font` takes a list, and a run falls back per code point.** The faces are tried in order, and the base-14 pair is the last resort. One glyph
missing from the first face therefore falls back by itself; it does not drag its neighbors with it or fail the document:

```ts
import { Text } from "@y-core/forge/render/pdf";

Text({ children: "Zürich", font: [oswald, fallbackFace] });
```

**A code point that no offered face and no base-14 face can set is refused by name.** There is no notdef box and no substitution.

### Embedding one face for the whole document

`defaultFont` names faces from `fonts`, **one per weight, and it takes both**:

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

const renderer = createPdfRenderer({
  fonts: [oswaldRegular, oswaldBold],
  defaultFont: { regular: "oswald", bold: "oswald-bold" },
});
```

Both weights are named because a run's base face is discarded once it carries an embedded one. A single default face would set every heading,
label and title in the regular weight without saying so. Naming a face that `fonts` does not carry is refused as `kind: "font"` before anything is
drawn.

The default reaches everything the document sets: the form vocabulary, the title, the intro and the letterhead alike. A run that names its own
`font` keeps it, with the base-14 pair as its last resort. A run that took the default is held to the default, so an uncovered glyph is refused,
naming the face, rather than set in Helvetica.

**The whole document reflows.** Every line is measured against the embedded face's advances, so an arbitrary face moves every break in the document
at once, not only the runs that name a `font`. The label column and the option-group widths of the form vocabulary were tuned against Helvetica,
and stop meaning what they meant. Pick a face from the metric-compatibility table above, or render the document before and after and compare the
two by eye.

**A missing italic fails by name; it is never synthesized by shearing the roman.** An oblique stands in for an italic because it is a real face. A
family that ships neither answers an error rather than setting the roman. In a legal document a sheared roman is a different typeface, not a near
miss.

---

## Producing an archival copy

**`archival` asks for PDF/A, and a document that does not ask pays nothing for it**: no output intent, no profile bytes, no page group. Ask for a
level and the file gains an `/OutputIntents` entry with an embedded sRGB profile (ICC v2, `src/render/pdf/sRGB2014.icc`), a `pdfaid` block in the
XMP packet, and a `/Group` on any page that composites. The header becomes `%PDF-1.7`.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({
  archival: "a-2b",
  metadata: "standard",
  fonts: [face],
  defaultFont: { regular: "body", bold: "body" },
  info: { title: "Declaration of interest", created: new Date("2026-09-21T09:30:00Z") },
});
```

Within a part, each level is a superset of the one before. **`b`** is visual reproducibility. **`u`** adds the Unicode mapping that every
embedded face already carries. **`a`** adds the full tagging requirement, so it needs `tagged: true`. **Ask for part 3 (`a-3b`, `a-3u`, `a-3a`)
when the archive you deliver to names it.** Part 3 differs from part 2 only in permitting an embedded file. A part 3 file with nothing attached is
therefore valid, and renders as its part 2 twin does except for the part it declares.

**A-1 is not admitted** ([`NAMESPACES.md`][n-5j] §5j): ask for a part 2 or part 3 level.

**The caller supplies the creation date.** `/ID` is derived from the content, so two renders of one document are the same file, and a wall-clock
date would destroy that. PDF/A requires a creation date, so a render that asks for a level without `info.created` is **refused by name** rather than
stamped with the moment it ran.

**Every prohibition is refused before a byte is written**, on the `pdfa` error kind, with the remedy in the message. The prohibitions are: a run
left in the base-14 pair, a face supplied without `sfnt`, `metadata` that writes no packet, a missing creation date, `a-2a` or `a-3a` without
tagging, a link scheme an archive cannot follow, a CMYK image an sRGB intent cannot explain, and an attachment at a part 2 level
([below](#attaching-a-file)). **`auditPdf` reports every one of them before you render**, and a Worker can run the audit.

**The checks hold forge's own rules, not the specifications.** Nothing checks the `pdfaid` and `pdfuaid` declarations against PDF/A and PDF/UA
themselves. Run an external checker before you rely on a file being conformant.

---

## Attaching a file

**`attachments` embeds files in the document**, each associated with the document as a whole: the XML an invoice was rendered from, for example,
or the spreadsheet behind a table. A reader lists them in its attachments pane and saves each under its `name`.

```ts
import { createPdfRenderer } from "@y-core/forge/render/pdf";

createPdfRenderer({
  archival: "a-3b",
  metadata: "standard",
  fonts: [face],
  defaultFont: { regular: "body", bold: "body" },
  info: { title: "Invoice 2026-0412", created: new Date("2026-10-14T09:00:00Z") },
  attachments: [
    {
      name: "invoice.xml",
      mime: "application/xml",
      bytes: xml,
      relationship: "Source",
      description: "The invoice as structured data",
      modified: new Date("2026-10-14T08:55:00Z"),
    },
  ],
});
```

**`relationship` says how the file stands to the document**: `Source` is what the document was made from, `Data` is what a table or chart in it
draws, `Alternative` is the same content in another form, `Supplement` adds to it, and `Unspecified` is for none of these.

**An archival render takes attachments only at a part 3 level.** PDF/A-2 forbids an embedded file, so `a-2b`, `a-2u` and `a-2a` refuse any
attachment, and the refusal names the part 3 level to ask for instead. A document that asks for no level may attach files freely.

**Each attachment carries a `name` that no other attachment uses, a `mime` type and a valid `modified` date, at any level or none.** A render that
lacks any of them, or whose `relationship` is not one of the names above, is refused on the `attachment` error kind before a byte is
written. `auditPdf` reports every one of them under the `attachment` rule.

**The `/ID` covers the attachments.** Renders of one document that differ only in an attached file's bytes, name or MIME type carry different
identifiers.

---

## Reading a PDF's attachments

`@y-core/forge/render/pdf/attachments` reads back the files a PDF embeds, such as the XML an invoice arrived with, from a file you did not
necessarily write. It uses only Web APIs, so it runs in a Worker and in a browser alike.

```ts
import { readPdfAttachments } from "@y-core/forge/render/pdf/attachments";

async function readInvoice(bytes: Uint8Array) {
  const read = await readPdfAttachments(bytes);
  if (!read.ok) return new Response(read.error.message, { status: 422 });
  const xml = read.data.find((file) => file.mime === "application/xml");
}
```

**Each file comes back as the `PdfAttachment` a render takes**, so a file read from one PDF can be attached to the next. Its fields are the type's.

**The read is bounded, because the bytes are hostile until proved otherwise.** Each decoded stream is charged to its own limit and to a total.
**Entries that name the same embedded stream share one `bytes` array**, so a write through one entry is seen through every other. Pass `limits` to
tighten or widen any bound. `PdfAttachmentLimits` names each bound and its default. An inflating stream is canceled at its bound, not finished and
then measured.

**The defaults are sized for a Worker isolate's memory limit**, because a read holds several times its input at its peak. A browser that reads
larger files raises `maxInputBytes`, `maxInflatedBytes` and `maxTotalDecodedBytes` together, and will hold the same multiple of whatever it allows.

**Every refusal is a failed `Result`, never a throw.** A refusal is one of: a limit passed, a malformed or encrypted file, an attachment the reader
cannot decode, an attachment with no valid `/ModDate`, and an attachment encoded with any filter but `/FlateDecode`. **A PDF with nothing attached
is a failure too**, not an empty list.

---

## Gotchas

- **The engine takes no HTML and no CSS.** A document is composed from components. What else it leaves out of scope is ruled in
  [`NAMESPACES.md`][n-5j] §5j.

---

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — why `render/pdf` is a child of the `render/` container, and the rulings on what it leaves out
- [`src/http/README.md`][http-readme] — `createPdfResponse`, which sends the rendered bytes
- [`src/render/README.md`][render-readme] — the other renderers beside this one

[http-readme]: ../../http/README.md
[n-5j]: ../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[render-readme]: ../README.md
