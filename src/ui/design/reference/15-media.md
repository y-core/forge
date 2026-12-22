---
title: Media
description: "Photographs and glyphs — the two things that arrive on a surface no token controls, and how to keep them from defeating the theme."
---

# Media

Forge ships no image component. Its one image element, `Avatar.Image`, sits in a root that is `overflow-hidden rounded-full bg-muted`, and §1
generalizes that composition.

## 1. Images on a surface

### 1a. Plates and treated images

<!-- rule:forge-ui-media-text-scrim --> A translucent plate composites with the photograph, and no audit can name the color that paints. The plate
covers the caption's box, not the image.

<!-- rule:forge-ui-media-no-text-shadow --> A wide soft halo behind text is the opposite of the tight shadow `forge-ui-depth-soft-shadow` describes.
Treating the image keeps the fix in the layer that caused the problem.

### 1b. Fixed boxes, clipped corners and `alt`

<!-- rule:forge-ui-media-fixed-crop --> Without a fixed box, a row of cards fed by uploads has a different height per card and reads as broken.

<!-- rule:forge-ui-media-container-clip --> A radius on the image rounds the picture only, so the container's border or background shows square
corners behind it.

`alt` is the Floor rule `forge-ui-media-alt-required`.

```tsx
<div class='relative aspect-video overflow-hidden rounded-lg'>
  <img src={hero.url} alt='' class='size-full object-cover' />
  <p class='absolute bottom-6 left-6 rounded-lg bg-background px-3 py-2 text-lg text-foreground'>Deployed in 40 seconds</p>
</div>
```

## 2. A carousel is the last resort

<!-- rule:forge-ui-media-carousel-last-resort --> `Carousel` hides every slide but one, so the reader has not read what it hides. That suits
same-kind media chosen between, such as product photographs, and not content written to be read. Each dot anchors a slide's `id`, so a slide can be
bookmarked and reached by keyboard with no script.

## 3. Glyphs at the size they were drawn

<!-- rule:forge-ui-media-icon-intended-size --> A sprite icon's stroke weight suits its drawn size. At four times that size, its stroke is the
thinnest line on the surface. `forge-ui-real-icons` covers provenance, not size.

<!-- rule:forge-ui-media-icon-enclosure --> The size of an icon-only `Button` is `forge-ui-hierarchy-icon-button-size`; this rule covers the glyph
inside any box.

```tsx
<div class='flex size-12 items-center justify-center rounded-full bg-muted'>
  <AppIcon name='inbox' class='size-5 text-muted-foreground' aria-hidden='true' />
</div>
```
