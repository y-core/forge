/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { findElement, findTag, findTags } from "../../testing/markup";
import { render } from "../../testing/render";
import { createIcon } from "../core/icon";
import { Navbar } from "./navbar";
import type { NavDefinition, NavGroup, NavLink, NavMegaMenu, NavMenu, NavSlot } from "./types";

const id = (key: string) => `/route/${key}`;

const MENU_ITEM =
  "flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled";

const BAR_LINK =
  "inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground";

const icon = createIcon("/sprite.svg", {
  "icon-chevron-down": "0 0 16 16",
  "icon-hamburger": "0 0 22 22",
  "icon-close": "0 0 22 22",
  "icon-panel-open": "0 0 24 24",
  "icon-panel-close": "0 0 24 24",
});

const MENU_FILE_NEW =
  '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="menu" class="relative inline-block max-md:hidden"><button type="button" data-slot="menu-trigger" command="toggle-popover" commandfor="navbar-menu-top-0" aria-controls="navbar-menu-top-0" aria-expanded="false" aria-haspopup="menu" class="state-busy state-disabled justify-center whitespace-nowrap focus-ring motion-safe:transition-colors border-transparent cursor-pointer inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground h-auto border-0" id="navbar-menu-top-0-trigger"><span>File</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-0" role="menu" aria-labelledby="navbar-menu-top-0-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="bottom" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none"><a role="menuitem" data-slot="menu-link-item" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled" href="/route/new">New</a></div></div><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>File</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><a href="/route/new" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">New</a></div></details></div></div></details></nav></div>';

const MENU_NESTED =
  '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="menu" class="relative inline-block max-md:hidden"><button type="button" data-slot="menu-trigger" command="toggle-popover" commandfor="navbar-menu-top-0" aria-controls="navbar-menu-top-0" aria-expanded="false" aria-haspopup="menu" class="state-busy state-disabled justify-center whitespace-nowrap focus-ring motion-safe:transition-colors border-transparent cursor-pointer inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground h-auto border-0" id="navbar-menu-top-0-trigger"><span>Edit</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-0" role="menu" aria-labelledby="navbar-menu-top-0-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="bottom" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none"><button type="button" role="menuitem" data-slot="menu-submenu-trigger" command="toggle-popover" commandfor="navbar-menu-top-1" aria-controls="navbar-menu-top-1" aria-expanded="false" aria-haspopup="menu" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled" id="navbar-menu-top-1-trigger"><span>More</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-1" role="menu" aria-labelledby="navbar-menu-top-1-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="inline-end" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none"><a role="menuitem" data-slot="menu-link-item" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled" href="/route/deep">Deep</a></div></div></div><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>Edit</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>More</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><a href="/route/deep" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">Deep</a></div></details></div></details></div></div></details></nav></div>';

const GROUP_DOCS =
  '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-0" class="flex flex-col gap-1"><p id="navbar-group-top-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Docs</p><a href="/route/intro" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">Intro</a></div></div></div></details></nav></div>';

const GROUP_FILTERED =
  '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[&quot;root&quot;]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-0" class="flex flex-col gap-1" data-filter="admin" hidden><p id="navbar-group-top-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Admin</p><a href="/route/users" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground" data-filter="root">Users</a></div></div></div></details></nav></div>';

describe("Navbar — links", () => {
  it("resolves href through resolveHref and never emits the raw key", async () => {
    const calls: string[] = [];
    const resolve = (k: string) => {
      calls.push(k);
      return "/secret-path";
    };
    const config: NavDefinition = { sections: [{ items: [{ label: "Dash", href: "dashboard" }] }] };
    const out = await render(<Navbar config={config} resolveHref={resolve} icon={icon} />);
    expect(calls).toEqual(["dashboard"]);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><a href="/secret-path" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">Dash</a></div></div></details></nav></div>',
    );
  });

  it("marks the current page in ARIA and in the styling hook, and neither otherwise", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { label: "Here", href: "here", current: true },
            { label: "There", href: "there" },
          ],
        },
      ],
    };

    const out = await render(<Navbar config={config} resolveHref={(k) => `/${k}`} icon={icon} />);

    expect([...out.matchAll(/<a href="\/(here|there)"[^>]*>/g)].map((match) => match[0])).toEqual([
      `<a href="/here" data-slot="navbar-link" aria-current="page" data-selected="" class="${BAR_LINK}">`,
      `<a href="/there" data-slot="navbar-link" class="${BAR_LINK}">`,
    ]);
  });
  it("marks a current link inside a menu, not only one on the bar", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "File", items: [{ label: "Here", href: "here", current: true }] }] }] };

    const out = await render(<Navbar config={config} resolveHref={(k) => `/${k}`} icon={icon} />);

    expect([...out.matchAll(/<a role="menuitem"[^>]*>/g)].map((match) => match[0])).toEqual([
      `<a role="menuitem" data-slot="menu-link-item" class="${MENU_ITEM}" href="/here" aria-current="page" data-selected="">`,
    ]);
  });
});

describe("Navbar — menus", () => {
  it("renders a bar menu as a Menu trigger and popup with the label and chevron icon", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "File", items: [{ label: "New", href: "new" }] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(out).toBe(MENU_FILE_NEW);
  });

  it("nests a submenu as a Menu.SubmenuTrigger beside its own popup, with no wrapper element", async () => {
    const config: NavDefinition = {
      sections: [{ items: [{ label: "Edit", items: [{ label: "More", items: [{ label: "Deep", href: "deep" }] }] }] }],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(out).toBe(MENU_NESTED);
  });
});

describe("Navbar — menu id scoping", () => {
  const ONE_MENU: NavDefinition = { sections: [{ items: [{ label: "File", items: [{ label: "New", href: "new" }] }] }] };
  const NESTED: NavDefinition = {
    sections: [{ items: [{ label: "Edit", items: [{ label: "More", items: [{ label: "Deep", href: "deep" }] }] }] }],
  };

  function idLinks(html: string): { ids: string[]; commandfor: string[] } {
    return {
      ids: [...html.matchAll(/ id="([^"]*)"/g)].map(([, value]) => value ?? ""),
      commandfor: [...html.matchAll(/ commandfor="([^"]*)"/g)].map(([, value]) => value ?? ""),
    };
  }

  it("namespaces each bar's menu ids by its own id, so two bars on a page never collide", async () => {
    const out = await render([
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} id='primary' />,
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} id='secondary' />,
    ]);
    expect(idLinks(out)).toEqual({
      ids: [
        "primary",
        "navbar-menu-primary-0-trigger",
        "navbar-menu-primary-0",
        "secondary",
        "navbar-menu-secondary-0-trigger",
        "navbar-menu-secondary-0",
      ],
      commandfor: ["navbar-menu-primary-0", "navbar-menu-secondary-0"],
    });
  });

  it("falls back to the placement when no id is given, so a top bar and a bottom bar stay disjoint", async () => {
    const out = await render([
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} />,
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} placement='bottom' />,
    ]);
    expect(idLinks(out)).toEqual({
      ids: ["navbar-menu-top-0-trigger", "navbar-menu-top-0", "navbar-menu-bottom-0-trigger", "navbar-menu-bottom-0"],
      commandfor: ["navbar-menu-top-0", "navbar-menu-bottom-0"],
    });
  });

  it("keeps every trigger of a single bar pointed at that bar's own popups", async () => {
    const out = await render(<Navbar config={NESTED} resolveHref={id} icon={icon} id='main' />);
    expect(idLinks(out)).toEqual({
      ids: ["main", "navbar-menu-main-0-trigger", "navbar-menu-main-0", "navbar-menu-main-1-trigger", "navbar-menu-main-1"],
      commandfor: ["navbar-menu-main-0", "navbar-menu-main-1"],
    });
  });

  it("collides when two bars share a placement and neither is given an id", async () => {
    const out = await render([
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} />,
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} />,
    ]);

    expect(idLinks(out)).toEqual({
      ids: ["navbar-menu-top-0-trigger", "navbar-menu-top-0", "navbar-menu-top-0-trigger", "navbar-menu-top-0"],
      commandfor: ["navbar-menu-top-0", "navbar-menu-top-0"],
    });
  });

  it("an id on either bar is enough to separate two same-placement bars", async () => {
    const out = await render([
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} />,
      <Navbar config={ONE_MENU} resolveHref={id} icon={icon} id='secondary' />,
    ]);

    expect(idLinks(out)).toEqual({
      ids: ["navbar-menu-top-0-trigger", "navbar-menu-top-0", "secondary", "navbar-menu-secondary-0-trigger", "navbar-menu-secondary-0"],
      commandfor: ["navbar-menu-top-0", "navbar-menu-secondary-0"],
    });
  });
});

describe("Navbar — slots", () => {
  it("renders an inline JSX node slot directly", async () => {
    const config: NavDefinition = { sections: [{ items: [{ slot: <button type='button'>Toggle</button> }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><button type="button">Toggle</button></div></div></details></nav></div>',
    );
  });

  it("resolves a string slot from the slots map", async () => {
    const config: NavDefinition = { sections: [{ items: [{ slot: "user_name" }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} slots={{ user_name: <span>Ada</span> }} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><span>Ada</span></div></div></details></nav></div>',
    );
  });

  it("renders nothing and does not throw for a missing string slot", async () => {
    const config: NavDefinition = { sections: [{ items: [{ slot: "absent" }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"></div></div></details></nav></div>',
    );
  });

  it("renders an optional label beside the slot content", async () => {
    const config: NavDefinition = { sections: [{ items: [{ slot: "x", label: "Hello" }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} slots={{ x: <i>!</i> }} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="navbar-slot" class="inline-flex items-center gap-2"><span>Hello</span><i>!</i></div></div></div></details></nav></div>',
    );
  });
  it("tells a function slot it sits in a menu, inside the popup's role=none wrapper, and at bar level that it does not", async () => {
    const slot = ({ inMenu }: { inMenu: boolean }) => <i>{inMenu ? "menu" : "bar"}</i>;
    const config: NavDefinition = { sections: [{ items: [{ slot }, { label: "More", items: [{ slot: "who", label: "Signed in" }] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} slots={{ who: slot }} />);
    const popup = out.slice(out.indexOf('role="menu"'), out.indexOf('data-slot="navbar-disclosure"'));

    expect(/<div data-slot="navbar-slot"[^>]*>.*?<\/i><\/div>/.exec(popup)?.[0]).toBe(
      '<div data-slot="navbar-slot" role="none" class="flex flex-col"><span>Signed in</span><i>menu</i></div>',
    );
    expect(out.match(/<i>[a-z]+<\/i>/g)).toEqual(["<i>bar</i>", "<i>menu</i>", "<i>bar</i>"]);
  });

  it("wraps a filtered slot holding a form in a div, at bar level and inside a menu, since a span may not hold one", async () => {
    const signout = (
      <form>
        <button type='submit'>Sign out</button>
      </form>
    );
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { slot: "out", filters: ["user"] },
            { label: "More", items: [{ slot: "out", filters: ["user"] }] },
          ],
        },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["user"]} slots={{ out: signout }} />);
    const popup = out.slice(out.indexOf('role="menu"'), out.indexOf('data-slot="navbar-disclosure"'));
    const wrapper = /<(?:div|span) data-slot="navbar-slot"[^>]*>.*?<\/form><\/(?:div|span)>/;

    expect(wrapper.exec(out)?.[0]).toBe(
      '<div data-slot="navbar-slot" class="inline-flex items-center gap-2" data-filter="user"><form><button type="submit">Sign out</button></form></div>',
    );
    expect(wrapper.exec(popup)?.[0]).toBe(
      '<div data-slot="navbar-slot" role="none" class="flex flex-col" data-filter="user"><form><button type="submit">Sign out</button></form></div>',
    );
  });

  it("stacks two filtered slots in a menu as block rows, each wrapper a column flex rather than an inline one", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            {
              label: "Account",
              items: [
                { slot: "signin", filters: ["guest"] },
                { slot: "signup", filters: ["guest"] },
              ],
            },
          ],
        },
      ],
    };
    const slots = { signin: <a href='/in'>Sign in</a>, signup: <a href='/up'>Sign up</a> };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["guest"]} slots={slots} />);
    const popup = out.slice(out.indexOf('role="menu"'), out.indexOf('data-slot="navbar-disclosure"'));

    expect(popup.match(/<div data-slot="navbar-slot"[^>]*>.*?<\/a><\/div>/g)).toEqual([
      '<div data-slot="navbar-slot" role="none" class="flex flex-col" data-filter="guest"><a href="/in">Sign in</a></div>',
      '<div data-slot="navbar-slot" role="none" class="flex flex-col" data-filter="guest"><a href="/up">Sign up</a></div>',
    ]);
  });
});

describe("Navbar — visibility filters", () => {
  it("stamps data-filter and seeds hidden when no active token matches", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "Account", href: "acct", filters: ["user"] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["guest"]} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[&quot;guest&quot;]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><a href="/route/acct" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground" data-filter="user" hidden>Account</a></div></div></details></nav></div>',
    );
  });

  it("leaves a matching filtered item visible (no hidden attribute)", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "Account", href: "acct", filters: ["user"] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["user"]} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[&quot;user&quot;]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><a href="/route/acct" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground" data-filter="user">Account</a></div></div></details></nav></div>',
    );
  });

  const link = (html: string, key: string) => html.match(new RegExp(`<a href="/route/${key}".*?</a>`))?.[0] ?? "";
  const nestedPopup = (html: string) => html.match(/<div id="navbar-menu-top-1"[^>]*>/)?.[0] ?? "";
  const GATED_POPUP =
    '<div id="navbar-menu-top-1" role="menu" aria-labelledby="navbar-menu-top-1-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="inline-end" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none" data-filter="admin" hidden>';

  it("hides an item whose filter list is empty, since no token can ever match it", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "Delete tenant", href: "danger", filters: [] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["admin"]} />);
    expect(link(out, "danger")).toBe(`<a href="/route/danger" data-slot="navbar-link" class="${BAR_LINK}" data-filter="" hidden>Delete tenant</a>`);
  });

  it("leaves an item with no filters property visible", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "Home", href: "home" }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={[]} />);
    expect(link(out, "home")).toBe(`<a href="/route/home" data-slot="navbar-link" class="${BAR_LINK}">Home</a>`);
  });

  it("stamps the filter on a gated submenu's popup, not only its trigger", async () => {
    const config: NavDefinition = {
      sections: [{ items: [{ label: "Top", items: [{ label: "Admin", items: [{ label: "Users", href: "users" }], filters: ["admin"] }] }] }],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["guest"]} />);
    expect(nestedPopup(out)).toBe(GATED_POPUP);
  });

  it("stamps the filter on a gated megamenu submenu's popup too", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { label: "Top", items: [{ label: "Products", groups: [{ heading: "G", group: [{ label: "l", href: "l" }] }], filters: ["admin"] }] },
          ],
        },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["guest"]} />);
    expect(nestedPopup(out)).toBe(GATED_POPUP);
  });

  it("serializes the initial filters into the resumable scope state", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "A", href: "a" }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["user"]} />);
    expect(out).toBe(
      '<div data-scope="navbar" data-island-state="{&quot;filters&quot;:[&quot;user&quot;]}" class="z-40 sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto"><nav><details data-slot="navbar" data-side="top" class="group bg-background/95 backdrop-blur"><summary data-slot="navbar-toggle" aria-label="Menu" class="flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden h-(--forge-navbar-row)"><span class="group-open:hidden" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-hamburger"></use></svg></span><span class="hidden group-open:inline" aria-hidden="true"><svg data-slot="icon" width="22" height="22" viewBox="0 0 22 22" class="" aria-hidden="true"><use href="/sprite.svg#icon-close"></use></svg></span></summary><div class="hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center md:h-(--forge-navbar-row)"><div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><a href="/route/a" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">A</a></div></div></details></nav></div>',
    );
  });
});

describe("Navbar — groups", () => {
  const DOCS: NavDefinition = { sections: [{ items: [{ heading: "Docs", group: [{ label: "Intro", href: "intro" }] }] }] };

  const attrs = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(([, value]) => value ?? "");

  it("renders a labeled group whose children are visible bar links", async () => {
    const out = await render(<Navbar config={DOCS} resolveHref={id} icon={icon} />);
    expect(out).toBe(GROUP_DOCS);
  });

  it("associates the group with its heading by id, without asserting a heading level", async () => {
    const out = await render(<Navbar config={DOCS} resolveHref={id} icon={icon} />);
    expect(attrs(out, "aria-labelledby")).toEqual(["navbar-group-top-0"]);
    expect(attrs(out, "id")).toEqual(["navbar-group-top-0"]);
    expect(findTags(out, 'id="navbar-group-top-0"')).toEqual([
      '<p id="navbar-group-top-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">',
    ]);
  });

  it("renders a group's children as navbar links, never as menu rows", async () => {
    const out = await render(<Navbar config={DOCS} resolveHref={id} icon={icon} />);
    expect(attrs(out, "data-slot")).toEqual([
      "navbar",
      "navbar-toggle",
      "icon",
      "icon",
      "navbar-section",
      "navbar-group",
      "navbar-group-heading",
      "navbar-link",
    ]);
  });

  it("mints a distinct heading id per group", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { heading: "One", group: [{ label: "a", href: "a" }] },
            { heading: "Two", group: [{ label: "b", href: "b" }] },
          ],
        },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(attrs(out, "id")).toEqual(["navbar-group-top-0", "navbar-group-top-1"]);
    expect(attrs(out, "aria-labelledby")).toEqual(["navbar-group-top-0", "navbar-group-top-1"]);
  });

  it("shares one counter with the menus, so a group and a menu in one bar never collide", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { heading: "One", group: [{ label: "a", href: "a" }] },
            { label: "File", items: [{ label: "New", href: "new" }] },
            { heading: "Two", group: [{ label: "b", href: "b" }] },
          ],
        },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(attrs(out, "id")).toEqual(["navbar-group-top-0", "navbar-menu-top-1-trigger", "navbar-menu-top-1", "navbar-group-top-2"]);
    expect(attrs(out, "commandfor")).toEqual(["navbar-menu-top-1"]);
  });

  it("filters a group as a whole while its children keep their own filter state", async () => {
    const config: NavDefinition = {
      sections: [{ items: [{ heading: "Admin", group: [{ label: "Users", href: "users", filters: ["root"] }], filters: ["admin"] }] }],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["root"]} />);
    expect(out).toBe(GROUP_FILTERED);
  });
});

describe("Navbar — megamenu", () => {
  const groups = (n: number) => Array.from({ length: n }, (_, i) => ({ heading: `G${i}`, group: [{ label: `l${i}`, href: `l${i}` }] }));
  const MEGA: NavDefinition = { sections: [{ items: [{ label: "Products", groups: groups(2) }] }] };

  const attrs = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(([, value]) => value ?? "");
  const section = (html: string) => html.slice(html.indexOf('<div data-slot="navbar-section"'));

  const MEGA_SECTION =
    '<div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="popover navbar-megamenu" class="relative inline-block max-md:hidden"><button type="button" data-slot="popover-trigger" command="toggle-popover" commandfor="navbar-menu-top-0" aria-controls="navbar-menu-top-0" aria-expanded="false" aria-haspopup="dialog" class="state-busy state-disabled justify-center whitespace-nowrap focus-ring motion-safe:transition-colors border-transparent cursor-pointer inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground h-auto border-0"><span>Products</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-0" role="dialog" aria-label="Products" data-slot="popover-content" data-scope="popover" popover="auto" data-side="bottom" data-align="start" class="z-50 min-w-32 rounded-box border-field border-border bg-popover text-popover-foreground shadow-md w-max max-w-[calc(100vw-2rem)] p-4"><div class="grid gap-6 grid-cols-2"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-1" class="flex flex-col gap-1"><p id="navbar-group-top-1" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G0</p><a href="/route/l0" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l0</a></div><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-2" class="flex flex-col gap-1"><p id="navbar-group-top-2" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G1</p><a href="/route/l1" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l1</a></div></div></div></div><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>Products</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-d-0" class="flex flex-col gap-1"><p id="navbar-group-top-d-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G0</p><a href="/route/l0" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l0</a></div><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-d-1" class="flex flex-col gap-1"><p id="navbar-group-top-d-1" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G1</p><a href="/route/l1" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l1</a></div></div></details></div></div></details></nav></div>';

  const SUBMENU_SECTION =
    '<div data-slot="navbar-section" class="flex flex-col gap-1 md:flex-row md:items-center"><div data-slot="menu" class="relative inline-block max-md:hidden"><button type="button" data-slot="menu-trigger" command="toggle-popover" commandfor="navbar-menu-top-0" aria-controls="navbar-menu-top-0" aria-expanded="false" aria-haspopup="menu" class="state-busy state-disabled justify-center whitespace-nowrap focus-ring motion-safe:transition-colors border-transparent cursor-pointer inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground h-auto border-0" id="navbar-menu-top-0-trigger"><span>More</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-0" role="menu" aria-labelledby="navbar-menu-top-0-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="bottom" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none"><button type="button" role="menuitem" data-slot="menu-submenu-trigger" command="toggle-popover" commandfor="navbar-menu-top-1" aria-controls="navbar-menu-top-1" aria-expanded="false" aria-haspopup="menu" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled" id="navbar-menu-top-1-trigger"><span>Mega</span><span aria-hidden="true" class="text-xs"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></button><div id="navbar-menu-top-1" role="menu" aria-labelledby="navbar-menu-top-1-trigger" data-slot="menu-popup" data-scope="menu" popover="auto" data-side="inline-end" data-align="start" class="z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none"><div data-slot="menu-group" role="group" class="flex flex-col" aria-labelledby="navbar-group-top-2"><span data-slot="menu-group-label" class="block px-2 py-1.5 text-xs font-medium text-muted-foreground" id="navbar-group-top-2">G0</span><a role="menuitem" data-slot="menu-link-item" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled" href="/route/l0">l0</a></div></div></div></div><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>More</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><details data-slot="navbar-disclosure" class="md:hidden"><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>Mega</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-top-d-0" class="flex flex-col gap-1"><p id="navbar-group-top-d-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G0</p><a href="/route/l0" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l0</a></div></div></details></div></details></div></div></details></nav></div>';

  const RAIL_MEGA_SECTION =
    '<div data-slot="navbar-section" class="flex flex-col gap-1"><details data-slot="navbar-disclosure" class=""><summary data-slot="navbar-disclosure-trigger" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground w-full list-none justify-between [&amp;::-webkit-details-marker]:hidden"><span>Products</span><span aria-hidden="true" class="text-xs motion-safe:transition-transform [[open]&gt;summary&gt;&amp;]:rotate-180"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><use href="/sprite.svg#icon-chevron-down"></use></svg></span></summary><div data-slot="navbar-disclosure-content" class="ms-3 flex flex-col gap-1 border-s border-border ps-2"><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-left-0" class="flex flex-col gap-1"><p id="navbar-group-left-0" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G0</p><a href="/route/l0" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l0</a></div><div data-slot="navbar-group" role="group" aria-labelledby="navbar-group-left-1" class="flex flex-col gap-1"><p id="navbar-group-left-1" data-slot="navbar-group-heading" class="px-3 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">G1</p><a href="/route/l1" data-slot="navbar-link" class="inline-flex items-center gap-1 rounded-field px-3 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer focus-ring aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground">l1</a></div></div></details></div></div></details></nav></div>';

  it("renders a bar-level megamenu as a Popover of link columns beside its collapsed disclosure twin", async () => {
    expect(section(await render(<Navbar config={MEGA} resolveHref={id} icon={icon} />))).toBe(MEGA_SECTION);
  });

  it("renders the columns as role=group blocks and never as a role=menu", async () => {
    const out = await render(<Navbar config={MEGA} resolveHref={id} icon={icon} />);
    expect(attrs(out, "role")).toEqual(["dialog", "group", "group", "group", "group"]);
    expect(attrs(out, "data-slot").filter((slot) => slot === "navbar-link")).toHaveLength(4);
  });

  it("maps the column count to a literal grid class and caps it at four", async () => {
    const cols = async (n: number) =>
      /class="grid gap-6 (grid-cols-\d)"/.exec(
        await render(<Navbar config={{ sections: [{ items: [{ label: "P", groups: groups(n) }] }] }} resolveHref={id} icon={icon} />),
      )?.[1];
    expect(await cols(1)).toBe("grid-cols-1");
    expect(await cols(3)).toBe("grid-cols-3");
    expect(await cols(4)).toBe("grid-cols-4");
    expect(await cols(6)).toBe("grid-cols-4");
  });

  it("align=end keeps a wide panel on the last bar item inside the viewport", async () => {
    const out = await render(
      <Navbar config={{ sections: [{ items: [{ label: "P", align: "end", groups: groups(1) }] }] }} resolveHref={id} icon={icon} />,
    );
    expect(attrs(out, "data-align")).toEqual(["end"]);
  });

  it("mints one popover id and distinct heading ids per copy, in document order", async () => {
    const out = await render(<Navbar config={MEGA} resolveHref={id} icon={icon} />);
    expect(attrs(out, "id")).toEqual([
      "navbar-menu-top-0",
      "navbar-group-top-1",
      "navbar-group-top-2",
      "navbar-group-top-d-0",
      "navbar-group-top-d-1",
    ]);
    expect(attrs(out, "aria-labelledby")).toEqual(["navbar-group-top-1", "navbar-group-top-2", "navbar-group-top-d-0", "navbar-group-top-d-1"]);
  });

  it("stamps the filter on both copies, hidden together until a token is active", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "P", groups: groups(1), filters: ["user"] }] }] };
    const filtered = (html: string) => [...html.matchAll(/<(?:div|details) [^>]*data-filter="[^"]*"[^>]*>/g)].map(([tag]) => tag);

    expect(filtered(await render(<Navbar config={config} resolveHref={id} icon={icon} />))).toEqual([
      '<div data-slot="popover navbar-megamenu" class="relative inline-block max-md:hidden" data-filter="user" hidden>',
      '<details data-slot="navbar-disclosure" class="md:hidden" data-filter="user" hidden>',
    ]);
    expect(filtered(await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["user"]} />))).toEqual([
      '<div data-slot="popover navbar-megamenu" class="relative inline-block max-md:hidden" data-filter="user">',
      '<details data-slot="navbar-disclosure" class="md:hidden" data-filter="user">',
    ]);
  });

  it("renders only the disclosure form in a rail", async () => {
    const out = section(await render(<Navbar config={MEGA} resolveHref={id} icon={icon} collapsible='always' />));
    expect(out).toBe(RAIL_MEGA_SECTION);
    expect(attrs(out, "id")).toEqual(["navbar-group-left-0", "navbar-group-left-1"]);
  });

  it("degrades to a submenu of menu groups below the bar", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "More", items: [{ label: "Mega", groups: groups(1) }] }] }] };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect(section(out)).toBe(SUBMENU_SECTION);
  });
});

describe("Navbar — collapsed disclosure", () => {
  const FILE: NavDefinition = {
    sections: [
      {
        items: [
          {
            label: "File",
            items: [
              { label: "New", href: "new" },
              { slot: <b>beta</b>, label: "Labs" },
              { label: "Recent", items: [{ label: "alpha", href: "alpha" }] },
            ],
          },
        ],
      },
    ],
  };

  const TWIN = '<details data-slot="navbar-disclosure"';
  const SECTION_END = "</div></div></details></nav>";
  const section = (html: string) => html.slice(html.indexOf('<div data-slot="navbar-section"'), html.lastIndexOf(SECTION_END));
  const desktopOf = (html: string) => html.slice(0, html.indexOf(TWIN));
  const twinOf = (html: string) => html.slice(html.indexOf(TWIN), html.lastIndexOf(SECTION_END));
  const attrs = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(([, value]) => value ?? "");
  const disclosureTags = (html: string) => [...html.matchAll(/<details data-slot="navbar-disclosure"[^>]*>/g)].map(([tag]) => tag);
  const skeleton = (html: string) => [...html.matchAll(/<details\b|<\/details>|<a\b/g)].map(([tag]) => tag.replace(/[<>]/g, ""));

  it("offers the desktop menu's destinations again in a disclosure shown only where the menu is not", async () => {
    const out = await render(<Navbar config={FILE} resolveHref={id} icon={icon} />);
    expect({
      menu: findTag(out, 'data-slot="menu"'),
      twin: findTag(out, 'data-slot="navbar-disclosure"'),
      menuHrefs: attrs(desktopOf(out), "href").filter((href) => href.startsWith("/route/")),
      twinHrefs: attrs(twinOf(out), "href").filter((href) => href.startsWith("/route/")),
    }).toEqual({
      menu: '<div data-slot="menu" class="relative inline-block max-md:hidden">',
      twin: '<details data-slot="navbar-disclosure" class="md:hidden">',
      menuHrefs: ["/route/new", "/route/alpha"],
      twinHrefs: ["/route/new", "/route/alpha"],
    });
  });

  it("renders the twin's rows as bar links and its slot without a menu role", async () => {
    const twin = twinOf(await render(<Navbar config={FILE} resolveHref={id} icon={icon} />));
    expect({ roles: attrs(twin, "role"), slots: attrs(twin, "data-slot").filter((slot) => !slot.startsWith("navbar-disclosure")) }).toEqual({
      roles: [],
      slots: ["icon", "navbar-link", "navbar-slot", "icon", "navbar-link"],
    });
  });

  it("nests a submenu inside the twin as its own disclosure", async () => {
    const out = await render(<Navbar config={FILE} resolveHref={id} icon={icon} />);
    expect(skeleton(twinOf(out))).toEqual(["details", "a", "details", "a", "/details", "/details"]);
  });

  it("keeps every desktop menu id when a twin with a nested megamenu sits between two menus", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { label: "Shop", items: [{ label: "Products", groups: [{ heading: "Build", group: [{ label: "Forge", href: "forge" }] }] }] },
            { label: "Help", items: [{ label: "Docs", href: "docs" }] },
          ],
        },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} />);
    expect({ ids: attrs(out, "id"), commandfor: attrs(out, "commandfor") }).toEqual({
      ids: [
        "navbar-menu-top-0-trigger",
        "navbar-menu-top-0",
        "navbar-menu-top-1-trigger",
        "navbar-menu-top-1",
        "navbar-group-top-2",
        "navbar-group-top-d-0",
        "navbar-menu-top-3-trigger",
        "navbar-menu-top-3",
      ],
      commandfor: ["navbar-menu-top-0", "navbar-menu-top-1", "navbar-menu-top-3"],
    });
  });

  it("renders a rail's nested menus only as nested disclosures, with no popup and no menu id", async () => {
    const out = section(await render(<Navbar config={FILE} resolveHref={id} icon={icon} collapsible='always' />));
    expect({ skeleton: skeleton(out), popovers: attrs(out, "popover"), roles: attrs(out, "role"), ids: attrs(out, "id") }).toEqual({
      skeleton: ["details", "a", "details", "a", "/details", "/details"],
      popovers: [],
      roles: [],
      ids: [],
    });
  });

  it("numbers a rail's group headings from the bar's own counter", async () => {
    const config: NavDefinition = {
      sections: [
        { items: [{ label: "Shop", items: [{ label: "Products", groups: [{ heading: "Build", group: [{ label: "Forge", href: "forge" }] }] }] }] },
      ],
    };
    const out = await render(<Navbar config={config} resolveHref={id} icon={icon} collapsible='always' />);
    expect({ ids: attrs(out, "id"), labelledby: attrs(out, "aria-labelledby") }).toEqual({
      ids: ["navbar-group-left-0"],
      labelledby: ["navbar-group-left-0"],
    });
  });

  it("server-opens the disclosure over the current page and every disclosure above it, and leaves the rest shut", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            {
              label: "File",
              items: [
                { label: "New", href: "new" },
                { label: "Recent", items: [{ label: "alpha", href: "alpha", current: true }] },
              ],
            },
            { label: "Shop", groups: [{ heading: "Build", group: [{ label: "Forge", href: "forge", current: true }] }] },
            { label: "Edit", items: [{ label: "Undo", href: "undo" }] },
          ],
        },
      ],
    };
    expect(disclosureTags(await render(<Navbar config={config} resolveHref={id} icon={icon} />))).toEqual([
      '<details data-slot="navbar-disclosure" class="md:hidden" open>',
      '<details data-slot="navbar-disclosure" class="md:hidden" open>',
      '<details data-slot="navbar-disclosure" class="md:hidden" open>',
      '<details data-slot="navbar-disclosure" class="md:hidden">',
    ]);
    expect(disclosureTags(await render(<Navbar config={config} resolveHref={id} icon={icon} collapsible='always' />))).toEqual([
      '<details data-slot="navbar-disclosure" class="" open>',
      '<details data-slot="navbar-disclosure" class="" open>',
      '<details data-slot="navbar-disclosure" class="" open>',
      '<details data-slot="navbar-disclosure" class="">',
    ]);
  });

  it("marks the current page inside the twin as well as inside the desktop menu", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "File", items: [{ label: "Here", href: "here", current: true }] }] }] };
    const twin = twinOf(await render(<Navbar config={config} resolveHref={id} icon={icon} />));
    expect(findElement(twin, "a", 'href="/route/here"')).toBe(
      `<a href="/route/here" data-slot="navbar-link" aria-current="page" data-selected="" class="${BAR_LINK}">Here</a>`,
    );
  });

  it("labels a megamenu's twin with the megamenu's own label", async () => {
    const config: NavDefinition = {
      sections: [{ items: [{ label: "Products", groups: [{ heading: "Build", group: [{ label: "Forge", href: "forge" }] }] }] }],
    };
    const summary = findElement(
      await render(<Navbar config={config} resolveHref={id} icon={icon} />),
      "summary",
      'data-slot="navbar-disclosure-trigger"',
    );
    expect(/^<summary[^>]*><span>([^<]*)<\/span>/.exec(summary)?.[1]).toBe("Products");
  });

  it("stamps a gated menu's filter on both copies, hidden together until a token is active", async () => {
    const config: NavDefinition = { sections: [{ items: [{ label: "Admin", items: [{ label: "Users", href: "users" }], filters: ["admin"] }] }] };
    const filtered = (html: string) => [...html.matchAll(/<(?:div|details) [^>]*data-filter="[^"]*"[^>]*>/g)].map(([tag]) => tag);

    expect(filtered(await render(<Navbar config={config} resolveHref={id} icon={icon} />))).toEqual([
      '<div data-slot="menu" class="relative inline-block max-md:hidden" data-filter="admin" hidden>',
      '<details data-slot="navbar-disclosure" class="md:hidden" data-filter="admin" hidden>',
    ]);
    expect(filtered(await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["admin"]} />))).toEqual([
      '<div data-slot="menu" class="relative inline-block max-md:hidden" data-filter="admin">',
      '<details data-slot="navbar-disclosure" class="md:hidden" data-filter="admin">',
    ]);
  });

  it("keeps a gated submenu and a gated link inside the twin under their own filters", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            {
              label: "Top",
              items: [
                { label: "Admin", items: [{ label: "Users", href: "users" }], filters: ["admin"] },
                { label: "Billing", href: "billing", filters: ["owner"] },
              ],
            },
          ],
        },
      ],
    };
    const twin = twinOf(await render(<Navbar config={config} resolveHref={id} icon={icon} activeFilters={["guest"]} />));
    expect({ submenu: disclosureTags(twin)[1], link: findElement(twin, "a", 'href="/route/billing"') }).toEqual({
      submenu: '<details data-slot="navbar-disclosure" class="md:hidden" data-filter="admin" hidden>',
      link: `<a href="/route/billing" data-slot="navbar-link" class="${BAR_LINK}" data-filter="owner" hidden>Billing</a>`,
    });
  });
});

describe("NavGroup column entries", () => {
  const columnOf = (entry: NavGroup["group"][number]): NavGroup => ({ heading: "Build", group: [entry] });
  const menu: NavMenu = { label: "Tools", items: [{ label: "Forge", href: "forge" }] };
  const megamenu: NavMegaMenu = { label: "Products", groups: [{ heading: "Ship", group: [{ label: "Deploy", href: "deploy" }] }] };

  it("refuses a menu as a column entry, so a column holds no branch", () => {
    // @ts-expect-error -- a NavMenu is a branch, and a column holds only links and slots
    expect(columnOf(menu).group).toEqual([menu]);
  });

  it("refuses a megamenu as a column entry, so a column holds no branch", () => {
    // @ts-expect-error -- a NavMegaMenu is a branch, and a column holds only links and slots
    expect(columnOf(megamenu).group).toEqual([megamenu]);
  });

  it("accepts a link and a slot as column entries", () => {
    const link: NavLink = { label: "Forge", href: "forge" };
    const slot: NavSlot = { slot: "search" };
    expect([columnOf(link).group, columnOf(slot).group]).toEqual([[link], [slot]]);
  });
});

describe("Navbar — two on one page", () => {
  it("mints no id twice when each bar is given a distinct id", async () => {
    const config: NavDefinition = {
      sections: [
        {
          items: [
            { label: "File", items: [{ label: "New", href: "new" }] },
            { heading: "Docs", group: [{ label: "Intro", href: "intro" }] },
          ],
        },
      ],
    };
    const page =
      (await render(<Navbar id='primary' config={config} resolveHref={id} icon={icon} />)) +
      (await render(<Navbar id='secondary' config={config} resolveHref={id} icon={icon} />));
    const ids = findTags(page).flatMap((tag) => [...(/\sid="([^"]*)"/.exec(tag)?.slice(1) ?? [])]);

    expect({ minted: ids.length > 2, duplicates: ids.filter((value, i) => ids.indexOf(value) !== i) }).toEqual({ minted: true, duplicates: [] });
  });
});
