---
title: Media
description: "Photographs and glyphs — the two things that arrive on a surface no token controls, and how to keep them from defeating the theme."
---

# Media

This file explains the rules for photographs and glyphs, for a reader who places media on a forge surface. Both arrive on a surface that no token
controls, and both defeat the rules the rest of this corpus relies on in the same way: a photograph is a color that the theme did not choose, and a
glyph is a shape whose size is not the size of the box it was put in.

Forge ships no image component and no aspect-ratio primitive. The one image element it owns is `Avatar.Image`:
`aspect-square size-full object-cover` inside a root that is `overflow-hidden rounded-full bg-muted`. Every rule in §1 generalizes that
composition.

## 0. Quick Reference

- §1 Images on a surface: putting a token surface back under text, and boxing an image you do not control
- §1a Plates and treated images: why the pair is token against token again
- §1b Fixed boxes, clipped corners and `alt`: what `Avatar.Image` already composes, generalized
- §1c Before / after — a caption over a hero image: contrast the gate cannot compute, and the fix
- §2 A carousel is the last resort: same-kind media the reader chooses between, never content to read
- §3 Glyphs at the size they were drawn: `size-4` or `size-5`, and growing the enclosure instead
- §3a Before / after — an empty-state mark: a glyph at four times its stroke, against an enclosure

---

## 1. Images on a surface

A photograph has its own light and dark regions. A foreground color measured against a token is therefore not measured against what the reader
sees. `forge-ui-contrast-floor` is a Floor rule, and this is the one composition where the gate cannot check it: the gate resolves token against
token, and no ratio exists between `--foreground` and a photograph. The fix is not a color that works over the picture. The fix is a surface back
under the text, so that the gate can measure the pair again.

### 1a. Plates and treated images

<!-- rule:forge-ui-media-text-scrim --> The plate is opaque because anything translucent composites against the photograph, and the color that
paints is then a mix of the token and whatever the image holds at that point, which no audit can name. Opaque, the plate is `--background` wherever
it sits, so the caption's pair is one `validate-contrast` already measures in both modes. The plate covers the caption's box, not the image, so the
photograph stays visible around it.

<!-- rule:forge-ui-media-no-text-shadow --> This rule refuses the usual answer elsewhere: a wide shadow with no offset behind the text. Here that
answer fails because a large soft halo is the opposite of the tight, low shadow that `forge-ui-depth-soft-shadow` describes. A treated image keeps
the decision in the layer that caused the problem.

### 1b. Fixed boxes, clipped corners and `alt`

<!-- rule:forge-ui-media-fixed-crop --> A row of cards fed by uploads shows why. Without a fixed box, each card in the row has a different height,
and the grid reads as broken, not as varied.

<!-- rule:forge-ui-media-container-clip --> A radius on the image rounds the picture alone, so the container's border or background still shows
square corners behind it.

Whether an image carries an `alt` is a Floor rule: `forge-ui-media-alt-required`, in [`../floor.md`][floor].

### 1c. Before / after — a caption over a hero image

```tsx
<div class='relative'>
  <img src={hero.url} alt='' class='w-full' />
  <p class='absolute bottom-6 left-6 text-lg text-foreground'>Deployed in 40 seconds</p>
</div>
```

This version costs the caption its contrast, and it costs the gate its ability to report that. The gate measures the text against `--background`,
which is not what is behind the text. On a light photograph the caption disappears completely. On a mixed photograph it disappears across half its
length. The image also renders at the ratio of the file, so the height of the block changes with each upload.

```tsx
<div class='relative aspect-video overflow-hidden rounded-lg'>
  <img src={hero.url} alt='' class='size-full object-cover' />
  <p class='absolute bottom-6 left-6 rounded-lg bg-background px-3 py-2 text-lg text-foreground'>Deployed in 40 seconds</p>
</div>
```

The pair is `--foreground` on `--background` again: the gate computes that ratio, and the theme moves it in dark mode. The box has one height for
every upload, and the corners come from the container.

## 2. A carousel is the last resort

<!-- rule:forge-ui-media-carousel-last-resort --> `Carousel` shows one slide and hides the rest, and the reader operates it to see any other slide.
Everything it hides is content that the reader has not read. That is a fair trade for a set of same-kind media, such as product photographs or
screenshots of one screen, where the reader chooses between slides and does not read through them. It is no trade for content written to be read.

The dots keep the platform honest. Each dot is an anchor to the `id` of a slide, so each slide is addressable, can be bookmarked and is reachable by
keyboard with no script. `forge-ui-pagination-vs-scroll` makes the same argument for a paged list.

## 3. Glyphs at the size they were drawn

<!-- rule:forge-ui-media-icon-intended-size --> Each icon in the sprite was drawn at a small size, with a stroke weight chosen for that size. At
four times that size, the stroke is visibly thinner than every other line on the surface, and the shape reads as an illustration that lost its
detail.

This rule is independent of `forge-ui-real-icons`. That Floor rule is about _provenance_: a glyph comes from `Icon` or a `createIcon` binding, not
from an inline `<svg>` or an emoji. A sprite icon at any size satisfies it. Size is a separate question, and it is a Default because a brief can
rebut it.

<!-- rule:forge-ui-media-icon-enclosure --> The size of an icon _button_ is a different rule, `forge-ui-hierarchy-icon-button-size`, which fixes the
`shape` and `size` that an icon-only `Button` takes. This rule is about the glyph inside whichever box was chosen.

### 3a. Before / after — an empty-state mark

```tsx
import { createIcon } from "@y-core/forge/ui/core";

const AppIcon = createIcon(assets.path("sprites/ui.svg"));

<AppIcon name='inbox' class='size-12 text-muted-foreground' aria-hidden='true' />;
```

This version costs the mark its weight: the stroke is the thinnest line on the surface, and the glyph reads as a low-resolution image beside crisp
type.

```tsx
import { createIcon } from "@y-core/forge/ui/core";

const AppIcon = createIcon(assets.path("sprites/ui.svg"));

<div class='flex size-12 items-center justify-center rounded-full bg-muted'>
  <AppIcon name='inbox' class='size-5 text-muted-foreground' aria-hidden='true' />
</div>;
```

The slot is the same size in both versions. The enclosure carries the size, and the glyph keeps its stroke.

[floor]: ../floor.md
