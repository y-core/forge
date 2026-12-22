---
title: Navigation chrome
description: "How to render forge's navigation bar, toolbar, dock and theme toggle on the server and activate them in the browser with ui/chrome/client."
audience: consumer
---

# `@y-core/forge/ui/chrome`

You render the navigation bar, toolbar rail, phone dock and theme toggle from data, and activate them with `ui/chrome/client`.

```ts
import { Navbar, ThemeToggle, Toolbar } from "@y-core/forge/ui/chrome";
```

## Getting started

```tsx
import { Navbar, type NavDefinition } from "@y-core/forge/ui/chrome";

const nav: NavDefinition = {
  sections: [{ items: [{ label: "Home", href: "home" }, { label: "Docs", items: [{ label: "Guides", href: "guides" }] }] }],
};

<Navbar config={nav} resolveHref={routes.url} icon={UiIcon} />;
```

Add `import "@y-core/forge/ui/chrome/client";` to your client entry before `resume()`. Give each bar a distinct `id` when a page renders more than
one.

## Describe a navigation bar as data

An item is a link, a menu, a megamenu, a slot or a group. `href` is a route-map key, never a URL. A string `slot` is looked up in the `slots` prop.
`filters` shows an item only when a token is active, and `activeFilters` seeds the tokens. To change them at runtime, dispatch
`NAVBAR_FILTERS_EVENT` from `ui/contracts` with a `string[]` `detail`, on `document` or on one bar. Guard the route itself, because a filter is
not access control ([`UI_CLIENT_RUNTIME.md` §2b](../../../docs/UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention)).

## Compose the bar from contributions

```tsx
import type { AppContext } from "@y-core/forge/context";
import { Navbar, createPrimaryNav, resolveNavState, type NavContribution, type NavState } from "@y-core/forge/ui/chrome";

export const homeNav: NavContribution<"home", AppContext, NavState> = { items: [{ label: "Home", href: "home" }], hrefs: { home: "/" } };
export const nav = createPrimaryNav<"home", AppContext, NavState>([homeNav]);

<Navbar config={nav.definition()} resolveHref={nav.resolveHref} icon={UiIcon} {...(await resolveNavState(nav, c))} />;
```

Annotate each contribution with its keys so a misspelled key fails `bun check`. Bar-level menus that share a `key` merge into one.
`resolveNavState` merges each contribution's `state`, such as `renderAuthNav` from `auth/web`.

## Choose how the bar collapses

`collapsible='always'` shows the toggle at every width, `collapsedAs='drawer'` opens a drawer and `drawerEdge='trailing'` moves it. For a left
rail, put the layout classes on a wrapping box with a definite height.

## Keep the bar on screen

Render a `top` or `bottom` bar as a direct child of `<body>`. Resize it with `--forge-navbar-height` on `html`, and a `Dock` with
`--forge-dock-height`, never with a height class. Render one `Dock` per page: a second one sits in the same place and hides the first.
Include its height in any `pb-*` you put on `<body>`.

## Describe a toolbar as data

`<Toolbar config={tools} icon={UiIcon} placement='left' />` takes a `ToolbarDefinition<A, G>` typed by your action and glyph unions. Set
`dispatch: "command"` with a `commandTarget` to reach a scope the rail is not inside.

## Add a flash-free theme toggle

1. Import `@y-core/forge/ui/chrome/client` before `resume()`.
2. Stamp `<script>{markSafeHtml(FOUC_SCRIPT)}</script>` into `<head>`, and pass `FOUC_SCRIPT_HASH` to your CSP `scriptSrc`
   ([`UI_CLIENT_RUNTIME.md` §2b](../../../docs/UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention)).
3. Render `<ThemeToggle icon={UiIcon} />` with forge's stylesheet loaded.

Read the preference through `THEME_STORAGE_KEY` and the `THEME_*` names in `ui/contracts`.

## Read the resolved theme in code

```ts
import { isDark } from "@y-core/forge/ui/chrome/client";
import { createEffect } from "@y-core/forge/ui/client";

createEffect(() => renderer.setBackground(isDark.value ? "#111" : "#fff"));
```

## See also

- [`src/ui/design/reference/08-navigation.md`](../design/reference/08-navigation.md) — navigation design rules.
