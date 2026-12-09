/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC, JSXNode } from "../../render/jsx/types";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { NAVBAR_BACKDROP_SLOT, NAVBAR_DRAWER_ATTR, NAVBAR_SCOPE } from "../contracts/navbar-contract";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { createStateAttrs } from "../contracts/state-attrs";
import type { NavbarAction } from "../contracts/types";
import { slotToken } from "../core/utils/as-child";
import { cn } from "../core/utils/cn";
import { Resumable } from "../server/resumable";
import { barIdBase } from "./bar-id";
import { renderSection } from "./navbar-items";
import type { NavCollapsible, NavDrawerEdge, NavPlacement, NavRenderCtx, NavSectionItem } from "./types";
import type { NavbarProps } from "./types";

const PIN_BASE = "z-40";

const BAR_CLASS = "group bg-background/95 backdrop-blur";

const PLACEMENT_PIN_CLASS: Record<NavPlacement, string> = {
  top: "sticky inset-y-0 left-0 md:inset-x-0 md:top-0 md:right-auto md:bottom-auto",
  bottom: "sticky top-0 right-0 bottom-(--forge-dock-reserve,0px) md:inset-x-0 md:top-auto md:left-auto",
  left: "sticky inset-x-0 top-0 md:inset-y-0 md:right-auto md:bottom-auto md:left-0",
  right: "sticky inset-x-0 bottom-(--forge-dock-reserve,0px) md:inset-y-0 md:top-auto md:right-0 md:left-auto",
};

const RAIL_PIN_CLASS: Record<NavPlacement, string> = {
  top: "sticky inset-x-0 top-0",
  bottom: "sticky inset-x-0 bottom-(--forge-dock-reserve,0px)",
  left: "sticky top-0 left-0 max-h-dvh overflow-y-auto",
  right: "sticky top-0 right-0 max-h-dvh overflow-y-auto",
};

type NavBlockEdge = Extract<NavPlacement, "top" | "bottom">;

const NARROW_EDGE: Record<NavCollapsible, Partial<Record<NavPlacement, NavBlockEdge>>> = {
  mobile: { top: "top", left: "top", bottom: "bottom", right: "bottom" },
  always: { top: "top", bottom: "bottom" },
};

const RAIL_HEIGHT_CHAIN = "h-full";

const BAR_ROW_CLASS = "h-(--forge-navbar-row)";

const BAR_ROW_DESKTOP_CLASS = "md:h-(--forge-navbar-row)";

const DRAWER_BAR_CLASS = "max-md:bg-transparent max-md:backdrop-blur-none";

const drawerRailClass = cn(`${DRAWER_BAR_CLASS} max-md:max-h-none max-md:overflow-visible`);

const drawerPanelBase = cn(
  "max-md:invisible max-md:fixed max-md:inset-y-0 max-md:z-40 max-md:flex max-md:w-72 max-md:max-w-[85vw] max-md:flex-col max-md:overflow-y-auto max-md:border-border max-md:bg-background max-md:p-4 max-md:shadow-lg max-md:transition-[translate,opacity,visibility] max-md:duration-(--forge-motion-exit) max-md:ease-out max-md:group-open:visible max-md:group-open:transition-[translate,opacity] max-md:group-open:duration-(--forge-motion-enter) motion-safe:max-md:group-open:translate-x-0 motion-reduce:max-md:opacity-0 motion-reduce:max-md:group-open:opacity-100",
);

const DRAWER_CLEARANCE_CLASS: Record<NavBlockEdge, string> = {
  top: "max-md:pt-[max(var(--forge-navbar-row),var(--forge-nav-drawer-clear-top,0px))]",
  bottom: "max-md:pb-[max(var(--forge-navbar-row),var(--forge-nav-drawer-clear-bottom,0px))]",
};

const DRAWER_EDGE_CLASS: Record<NavDrawerEdge, string> = {
  leading: "max-md:start-0 max-md:border-e motion-safe:max-md:-translate-x-full motion-safe:max-md:rtl:translate-x-full",
  trailing: "max-md:end-0 max-md:border-s motion-safe:max-md:translate-x-full motion-safe:max-md:rtl:-translate-x-full",
};

const DRAWER_GLYPH_CLASS: Record<NavDrawerEdge, string> = { leading: "rtl:-scale-x-100", trailing: "-scale-x-100 rtl:scale-x-100" };

// A `<div>` rather than a `<button>`: it duplicates the summary's affordance, so it must not be a second tab stop.
const drawerBackdropClass = cn(
  "hidden max-md:invisible max-md:fixed max-md:inset-0 max-md:z-30 max-md:block max-md:opacity-0 max-md:duration-(--forge-motion-exit) max-md:ease-out max-md:group-open:visible max-md:group-open:opacity-100 max-md:group-open:duration-(--forge-motion-enter) motion-safe:max-md:transition-[opacity,visibility] motion-reduce:max-md:transition-[opacity,visibility]",
);

// Lifted above the scrim and the panel, which start at the same edge and would otherwise cover the one control that shuts them.
const DRAWER_SUMMARY_CLASS = "max-md:relative max-md:z-50 max-md:h-(--forge-navbar-row)";

const SUMMARY_CLASS: Record<NavCollapsible, string> = {
  mobile: "flex cursor-pointer list-none items-center justify-end p-3 focus-ring md:hidden",
  always: "sticky top-0 flex cursor-pointer list-none items-center justify-start bg-background/95 p-3 focus-ring group-open:justify-end",
};

const PANEL_CLASS: Record<NavCollapsible, string> = {
  mobile: "hidden flex-col justify-between gap-4 p-2 group-open:flex md:flex md:flex-row md:items-center",
  always: "hidden flex-col gap-4 p-2 group-open:flex",
};

const DRAWER_PANEL_CLASS: Record<NavCollapsible, string> = {
  mobile: "flex-col justify-between gap-4 p-2 md:flex md:flex-row md:items-center",
  always: "flex-col gap-4 p-2 md:hidden md:group-open:flex",
};

function renderToggleGlyphs(props: NavbarProps, edge: NavDrawerEdge): JSXNode {
  if (props.collapsedAs === "drawer" && props.collapsible === "always") {
    const Glyph = props.icon;
    const mirror = DRAWER_GLYPH_CLASS[edge];
    return [
      <span class={cn("group-open:hidden", mirror)} aria-hidden='true'>
        <Glyph name='panel-open' width={22} height={22} />
      </span>,
      <span class={cn("hidden group-open:inline", mirror)} aria-hidden='true'>
        <Glyph name='panel-close' width={22} height={22} />
      </span>,
    ];
  }
  const Glyph = props.icon;
  return [
    <span class='group-open:hidden' aria-hidden='true'>
      <Glyph name='hamburger' width={22} height={22} />
    </span>,
    <span class='hidden group-open:inline' aria-hidden='true'>
      <Glyph name='close' width={22} height={22} />
    </span>,
  ];
}

function refuseToggleLabel(items: readonly NavSectionItem[], toggleLabel: string): void {
  const taken = toggleLabel.trim().toLowerCase();
  for (const item of items) {
    if ("label" in item && item.label?.trim().toLowerCase() === taken) {
      throw new Error(`Navbar: a nav entry may not be labeled "${item.label}"; the bar's toggle owns that name.`);
    }
    if ("items" in item) refuseToggleLabel(item.items, toggleLabel);
    if ("group" in item) refuseToggleLabel(item.group, toggleLabel);
    if ("groups" in item) refuseToggleLabel(item.groups, toggleLabel);
  }
}

function landmarkName(label: string | undefined, labelledby: string | undefined): string | undefined {
  if (labelledby !== undefined) return `labelledby:${labelledby}`;
  return label === undefined ? undefined : `label:${label}`;
}

/** A configuration-driven, responsive navbar built from a {@link NavDefinition}; throws on an entry named as its toggle is. @public */
export const Navbar: FC<NavbarProps> = (props) => {
  const {
    config,
    resolveHref,
    slots,
    activeFilters = [],
    placement,
    collapsible = "mobile",
    toggleLabel = LABEL_DEFAULTS.navbarToggle,
    collapsedAs = "inline",
    drawerEdge,
    defaultOpen = false,
    icon: Icon,
    class: cls,
    id,
    "data-slot": inherited,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    ...rest
  } = props;
  for (const section of config.sections) refuseToggleLabel(section.items, toggleLabel);
  const resolvedPlacement = placement ?? (collapsible === "always" ? "left" : "top");
  const ctx: NavRenderCtx = {
    resolveHref,
    slots,
    activeFilters,
    icon: Icon,
    idBase: barIdBase(resolvedPlacement, id, landmarkName(ariaLabel, ariaLabelledby)),
    seq: { n: 0 },
    disclosureSeq: { n: 0 },
    collapsible,
  };
  const pinClass = cn(PIN_BASE, collapsible === "always" ? RAIL_PIN_CLASS[resolvedPlacement] : PLACEMENT_PIN_CLASS[resolvedPlacement]);
  const pinsBar = collapsible === "always" && (resolvedPlacement === "left" || resolvedPlacement === "right");
  const heightLink: { class?: string | undefined } = collapsible === "always" ? { class: RAIL_HEIGHT_CHAIN } : {};
  const drawer = collapsedAs === "drawer";
  const horizontal = resolvedPlacement === "top" || resolvedPlacement === "bottom";
  const narrowEdge = NARROW_EDGE[collapsible][resolvedPlacement];
  const rowDesktop = horizontal && collapsible === "mobile" ? BAR_ROW_DESKTOP_CLASS : undefined;
  const edge =
    (collapsible === "always" ? undefined : drawerEdge) ??
    (resolvedPlacement === "right" || resolvedPlacement === "bottom" ? "trailing" : "leading");
  const drawerBar = collapsible === "always" ? drawerRailClass : DRAWER_BAR_CLASS;
  return (
    <Resumable name={NAVBAR_SCOPE} state={{ filters: activeFilters }} class={cn(pinsBar ? undefined : pinClass, heightLink.class)}>
      <nav aria-label={ariaLabel} aria-labelledby={ariaLabelledby} {...heightLink}>
        <details
          data-slot={slotToken("navbar", inherited)}
          {...createStateAttrs({ side: resolvedPlacement })}
          class={cn(BAR_CLASS, pinsBar ? pinClass : undefined, drawer ? drawerBar : undefined, cls)}
          id={id}
          {...(defaultOpen ? { open: true } : {})}
          {...(drawer ? { [NAVBAR_DRAWER_ATTR]: true } : {})}
          {...(collapsible === "mobile" && !horizontal ? { "data-narrow-edge": narrowEdge } : {})}
          {...rest}>
          <summary
            data-slot='navbar-toggle'
            aria-label={toggleLabel}
            class={cn(SUMMARY_CLASS[collapsible], narrowEdge !== undefined ? BAR_ROW_CLASS : undefined, drawer ? DRAWER_SUMMARY_CLASS : undefined)}>
            {renderToggleGlyphs(props, edge)}
          </summary>
          {drawer ? (
            <div
              data-slot={NAVBAR_BACKDROP_SLOT}
              {...createScopeAttrs<NavbarAction>({ onClick: "closeNav" })}
              aria-hidden='true'
              class={drawerBackdropClass}
            />
          ) : null}
          <div
            class={
              drawer
                ? cn(
                    DRAWER_PANEL_CLASS[collapsible],
                    rowDesktop,
                    drawerPanelBase,
                    DRAWER_EDGE_CLASS[edge],
                    DRAWER_CLEARANCE_CLASS[narrowEdge ?? "top"],
                  )
                : cn(PANEL_CLASS[collapsible], rowDesktop)
            }>
            {config.sections.map((section) => renderSection(section, ctx))}
          </div>
        </details>
      </nav>
    </Resumable>
  );
};
