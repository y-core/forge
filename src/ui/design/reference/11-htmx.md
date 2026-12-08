---
title: HTMX Surfaces
description: "The design consequences of swapping fragments: what a partial update does to focus, state and the reader's sense of place."
---

# HTMX surfaces

This page states the _design_ consequences of swapping fragments, for an author who designs a swap target. The API — `createHxAttrs`,
`createHxHeaders`, the pattern helpers, `isPartial` for choosing between a page and a fragment, the trust posture on selector-valued attributes —
belongs to [`HTMX.md`][h] and `src/render/htmx/README.md`, and is not restated here.

The one idea everything below follows from: **a swapped region is a surface, not a hole.** It is rendered by its own handler, it can be requested
directly, and it arrives in a page that was laid out before its content was known. Each of those facts is a design obligation.

Every rule here is a Tier 2 Default. The page depends on two Floor rules — `forge-ui-empty-state` and `forge-ui-focus-ring` — which are in
[`../floor.md`][floor] and are not rebuttable.

---

## 0. Quick Reference

- §1 The fragment is a surface: its own boundary, its own three states, and the smallest region that changed
- §2 The wait before the swap: the placeholder ships in the initial render, before any request goes out
- §3 Indicators — which element is busy: the control the reader touched, disabled in flight
- §4 Where a result lands: out-of-band into the flash region, at a stable id with one writer
- §5 Focus after a swap: a swap over the focused element drops focus to `<body>`

---

## 1. The fragment is a surface

<!-- rule:forge-ui-htmx-fragment-is-a-surface --> A bookmark, a retry or a reload can request the handler that renders a fragment directly, and the
reader then sees its response without the page around it.

<!-- rule:forge-ui-htmx-fragment-states --> `forge-ui-empty-state` is the Floor for the empty one; this rule extends the obligation to the other
two. A fragment's error path is a _response body_, not an exception that the page handles.

<!-- rule:forge-ui-htmx-empty-fragment --> A zero-row response that swaps in nothing leaves the previous contents or an empty box in place, and the
reader cannot tell which one they see.

<!-- rule:forge-ui-htmx-swap-granularity --> `SWAP` names the strategies. A coarse strategy destroys and rebuilds everything inside the target,
including scroll position, selection and focus.

---

## 2. The wait before the swap

The request happens first and the swap second. What the page does during the request is a design decision.

Which placeholder a wait takes, and that it occupies the box the result will, are [`07-states.md`][states]'s — `forge-ui-state-skeleton-shape`,
`forge-ui-state-spinner-scope` and `forge-ui-state-preserve-layout`. What is specific to a swap is _when_ the placeholder exists.

<!-- rule:forge-ui-htmx-reserve-space --> An empty `<div id="results" />` is a zero-height box. The first response pushes everything below it down,
and a reader who is clicking on something below it hits the wrong target. The placeholder gives the region a height before any request goes out.

```tsx
import { createLiveSearchAttrs } from "@y-core/forge/render/htmx";
import { Input, Skeleton } from "@y-core/forge/ui/core";

// Wrong — the target empties on request, so the page jumps twice per search keystroke.
<Input name="q" {...createLiveSearchAttrs({ get: "/search", target: "#results" })} />;
<div id="results" />;

// Costs: every debounced keystroke reflows the page below the results, and a reader who cannot see
// the spinner has no signal at all.

// Right — the box is held open at the shape of what is coming, and the wait is announced once.
<Input name="q" {...createLiveSearchAttrs({ get: "/search", target: "#results" })} />;
<div id="results" class="min-h-48 space-y-2" aria-busy="false">
  <Skeleton class="h-16 w-full" />
  <Skeleton class="h-16 w-full" />
  <Skeleton class="h-16 w-full" />
</div>;
```

---

## 3. Indicators — which element is busy

<!-- rule:forge-ui-htmx-indicator-on-control --> The reader looks at the control they clicked. A spinner two hundred pixels away, in a region they
are not looking at, does not reach them.

<!-- rule:forge-ui-htmx-disable-inflight --> `createFormSubmitAttrs` writes `hx-sync="this:drop"`, so an HTMX form built with it drops a second
submit while the first is in flight. Its `disable` default, `"this"`, disables nothing on a `<form>`, which has no disabled state. To show the busy
state on the submitting `Button` as well, pass `disable: "find [type=submit]"`. A form built by hand without `hx-sync` is the common cause of two
records from one submit.

| The wait is for… | Indicator goes on | Placeholder |
| --- | --- | --- |
| A form submission | the submitting `Button` (`disable: "find [type=submit]"`) | none — the control's own state is the signal |
| A region of content loading | the region | `Skeleton` at the incoming shape |
| A live search | the search `Input`'s row | `Skeleton` rows in the reserved result box |
| An appended page (`createInfiniteScrollAttrs`) | the sentinel at the list's end | `Skeleton` row where the next item lands |
| A background action with no visible target | nothing on the page | `FlashOob` on completion |

---

## 4. Where a result lands

<!-- rule:forge-ui-htmx-oob-flash --> `FlashOob` defaults to a `beforeend` swap into `#flash-container`, the id that `FlashContainer` renders. A
result therefore reaches the notification region without coordination between the two handlers. This rule is the no-redirect sibling of
`forge-ui-state-flash-redirect` in [`07-states.md`][states]. A "Saved" message inside the row that was just re-rendered disappears the next time
that row is swapped.

Where a failure renders is [`07-states.md`][states]'s — `forge-ui-state-error-inline` for a failure that belongs to a visible surface,
`forge-ui-state-error-toast` for one the reader is not watching. Under a swap the two map onto the two response shapes: the in-place `Alert` is the
fragment body, and the toast is an out-of-band swap. A 4xx fragment and a marked failure fragment land in their target. Any other 5xx leaves the
target as it was ([`UI_CLIENT_RUNTIME.md`][ucr-4a] §4a), so a refusal the reader can fix reaches them beside what they did only at 4xx.

<!-- rule:forge-ui-htmx-oob-scoped --> An out-of-band selector picks its target in the browser. Handlers that write the same id therefore create
an undeclared order dependency.

<!-- rule:forge-ui-htmx-append-not-replace --> `createInfiniteScrollAttrs` defaults to a `beforeend` swap, so the next page adds rows after the ones
on screen. A re-render of the whole collection rebuilds the rows that the reader already has, and their scroll position and focus go with them. A
changed sort or filter moves every row, so there the whole list is the region that changed.

---

## 5. Focus after a swap

**A swap that replaces the focused element drops focus to `<body>`.** The reader's next Tab starts from the top of the document, and a screen reader
loses its position. This design defect is prevented at layout time; a patch afterwards does not prevent it.

`forge-ui-focus-ring` guarantees that focus is _visible_. Nothing guarantees that focus still exists after the DOM under it is replaced.

<!-- rule:forge-ui-htmx-restore-focus --> The fix usually costs nothing: target the results region, not the wrapper that also holds the search
field, or target the row's content, not the row.

```tsx
import { createFormSubmitAttrs, SWAP } from "@y-core/forge/render/htmx";
import { Button, Form, Input } from "@y-core/forge/ui/core";

// Wrong — outerHTML on the form replaces the submit button the reader just pressed.
<Form {...createFormSubmitAttrs({ post: "/subscribe", target: "#subscribe-form" })} id="subscribe-form">
  <Input name="email" type="email" />
  <Button type="submit">Subscribe</Button>
</Form>;

// Costs: on every submit, success or failure, focus lands on <body>. A keyboard reader has to Tab
// back through the whole page to reach the error message about their own email address.

// Right — the form stays; only the region that reports on it is swapped.
<Form {...createFormSubmitAttrs({ post: "/subscribe", target: "#subscribe-result", swap: SWAP.innerHtml })}>
  <Input name="email" type="email" />
  <Button type="submit">Subscribe</Button>
</Form>;
<div id="subscribe-result" class="min-h-10" />;
```

Where the triggering control is part of the swapped content — an inline edit that becomes a display row — the swap drops focus unless the
replacement places it on the element that now represents what the reader was doing.

[floor]: ../floor.md
[h]: ../../../../docs/HTMX.md
[states]: ./07-states.md
[ucr-4a]: ../../../../docs/UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx
