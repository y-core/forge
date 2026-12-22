---
title: HTMX Surfaces
description: "The design consequences of swapping fragments: what a partial update does to focus, state and the reader's sense of place."
---

# HTMX surfaces

A swapped region lands in a page laid out before its content was known. The API is in [`docs/HTMX.md`](../../../../docs/HTMX.md) and the
[`render/htmx` README](../../../render/htmx/README.md).

## 1. The fragment is a surface

<!-- rule:forge-ui-htmx-fragment-is-a-surface --> A bookmark, a retry or a reload can request the fragment's handler directly, and the reader then
sees the response without the page around it.

<!-- rule:forge-ui-htmx-fragment-states --> `forge-ui-empty-state` covers the empty state; this rule adds the other two. A fragment's error is a
response body, not an exception the page handles.

<!-- rule:forge-ui-htmx-empty-fragment --> A zero-row response that swaps in nothing leaves the old contents or an empty box, and the reader cannot
tell which.

<!-- rule:forge-ui-htmx-swap-granularity --> A coarse swap rebuilds everything in the target, including scroll position, selection and focus.

## 2. The wait before the swap

Which placeholder a wait takes is in [`07-states.md`](./07-states.md). What a swap adds is when the placeholder exists.

<!-- rule:forge-ui-htmx-reserve-space --> An empty `<div id="results" />` has no height, so the first response pushes the page down under a reader
who is clicking below it.

```tsx
import { createHxAttrs, createLiveSearchAttrs } from "@y-core/forge/render/htmx";
import { Input, Skeleton, Spinner } from "@y-core/forge/ui/core";

<Input
  name='q'
  {...createLiveSearchAttrs({ get: "/search", target: "#results" })}
  {...createHxAttrs({ indicator: "#results-loading" })}
/>;
<div class='relative min-h-48'>
  <div id='results' />
  <div id='results-loading' class='htmx-indicator absolute inset-0 space-y-2'>
    <Spinner icon={AppIcon} label='Loading results' class='sr-only' />
    <Skeleton class='h-16 w-full' />
    <Skeleton class='h-16 w-full' />
  </div>
</div>;
```

## 3. Indicators — which element is busy

<!-- rule:forge-ui-htmx-indicator-on-control --> The reader looks at the control they clicked, so a spinner in another region does not reach them.

<!-- rule:forge-ui-htmx-disable-inflight --> A `<form>` has no disabled state, which is why the helper's default disables nothing there. A
hand-built form without `hx-sync` is the usual cause of two records from one submit.

| The wait is for… | Indicator goes on | Placeholder |
| --- | --- | --- |
| A form submission | the submit `Button` (`disable: "find [type=submit]"`) | none |
| A region loading | the region | `Skeleton` at the incoming shape |
| A live search | the search `Input`'s row | `Skeleton` rows in the reserved box |
| An appended page (`createInfiniteScrollAttrs`) | the sentinel at the list's end | a `Skeleton` row |
| A background action with no visible target | nothing | `FlashOob` on completion |

## 4. Where a result lands

<!-- rule:forge-ui-htmx-oob-flash --> `FlashOob` appends into the id that `FlashContainer` renders, so the two handlers need no coordination. A
"Saved" message inside a re-rendered row disappears on the row's next swap. The redirect case is `forge-ui-state-flash-redirect`.

Where a failure renders is `forge-ui-state-error-inline` or `forge-ui-state-error-toast`. Under a swap, the inline `Alert` is the fragment body and
the toast is an out-of-band swap. A 5xx that is not marked leaves the target unchanged
([`UI_CLIENT_RUNTIME.md` §4a](../../../../docs/UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx)). Send a refusal the reader can
fix as a 4xx.

<!-- rule:forge-ui-htmx-oob-scoped --> The browser resolves an out-of-band selector, so two handlers writing one id create a hidden order
dependency.

<!-- rule:forge-ui-htmx-append-not-replace --> Re-rendering the collection rebuilds rows the reader already has, with their scroll position and
focus.

## 5. Focus after a swap

<!-- rule:forge-ui-htmx-restore-focus --> A swap that replaces the focused element drops focus to `<body>`, so the next Tab starts at the top and a
screen reader loses its place. Target the results region, not the wrapper that also holds the search field. For a form, swap a result region with
`SWAP.innerHtml` and leave the form in place. Where the control is part of the replaced content, such as an inline edit that becomes a row, the
replacement places focus on the element now representing the reader's task.
