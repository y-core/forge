/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { ACTIVE_COMPOSITE_ITEM } from "../contracts/composite-contract";
import { createNameAttrs, deriveTabId } from "../contracts/naming";
import { createStateAttrs } from "../contracts/state-attrs";
import { TABS_ACTIVATION_ATTR, TABS_SCOPE } from "../contracts/tabs-contract";
import type { ContainerNaming, Orientation } from "../contracts/types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { mergeIdRefs } from "./utils/id-refs";
import { fillPartProps } from "./utils/part-props";

interface TabsRootProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  orientation?: Orientation | undefined;
  /** Select a tab as soon as it receives focus; `manual` waits for Enter, Space or a click; defaults to `"automatic"`. */
  activation?: "automatic" | "manual" | undefined;
  children?: JSXNode | undefined;
}

type TabsListProps = ContainerNaming & TabsListOwnProps;

interface TabsListOwnProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  orientation?: Orientation | undefined;
  children?: JSXNode | undefined;
}

interface TabProps extends Omit<JSX.IntrinsicElements["a"], "children" | "href"> {
  /** id of the `Tabs.Content` this tab controls; also the fragment its `href` navigates to. */
  for: string;
  selected?: boolean | undefined;
  /** Keeps the tab in the navigation ring but inert, as `aria-disabled` does — an anchor has no `disabled`. */
  disabled?: boolean | undefined;
  children?: JSXNode | undefined;
}

interface TabsContentProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  id: string;
  selected?: boolean | undefined;
  /** Pairs the panel with a disabled `Tabs.Tab`, hiding it as `hidden=""`. */
  disabled?: boolean | undefined;
  children?: JSXNode | undefined;
}

const TabsRoot: FC<TabsRootProps> = ({
  orientation = "horizontal",
  activation = "automatic",
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <div
    data-slot={slotToken("tabs", inherited)}
    data-scope={TABS_SCOPE}
    {...{ [TABS_ACTIVATION_ATTR]: activation }}
    {...createStateAttrs({ orientation })}
    class={cn("flex", orientation === "vertical" ? "flex-row gap-4" : "flex-col gap-3", cls)}
    {...rest}>
    {fillPartProps(children, new Map([[TabsList, { orientation }]]))}
  </div>
);

const TabsList: FC<TabsListProps> = ({ orientation = "horizontal", label, labelledby, class: cls, children, "data-slot": inherited, ...rest }) => (
  <div
    role='tablist'
    // APG asks a tablist for a name, and a page with two tab sets gives a reader nothing to tell them
    // apart without one — so it is required rather than forwarded if the caller happens to pass it.
    {...createNameAttrs({ label, labelledby })}
    data-slot={slotToken("tabs-list", inherited)}
    aria-orientation={orientation}
    {...createStateAttrs({ orientation })}
    class={cn(
      "group/tabs-list flex gap-1",
      orientation === "vertical" ? "flex-col border-e border-border pe-2" : "border-b border-border pb-1",
      cls,
    )}
    {...rest}>
    {children}
  </div>
);

const tabBase = cn(
  "cursor-pointer rounded-field border-b-2 border-transparent bg-transparent px-3 py-1.5 text-sm font-medium text-muted-foreground no-underline " +
    "group-data-[orientation=vertical]/tabs-list:border-e-2 group-data-[orientation=vertical]/tabs-list:border-b-0 " +
    "focus-ring hover:text-foreground " +
    "state-disabled data-selected:not-tabs-revealed:border-current data-selected:not-tabs-revealed:bg-accent data-selected:not-tabs-revealed:text-accent-foreground",
);

const Tab: FC<TabProps> = ({ for: panelId, selected = false, disabled = false, class: cls, children, "data-slot": inherited, ...rest }) => (
  <a
    // A disabled tab renders no `href`: with the controller absent, the `:target` fallback in
    // `forge-ui.css` would reveal its panel and hide the selected one.
    {...(disabled ? {} : { href: `#${panelId}` })}
    // An `<a href="#panel">`, not a `<button>`: the fragment keeps a tab set operable with no script,
    // through the `:target` rules in `forge-ui.css` that `mountTabs` then takes over from.
    role='tab'
    data-slot={slotToken("tab", inherited)}
    aria-selected={selected}
    aria-controls={panelId}
    {...(disabled ? { "aria-disabled": "true" } : {})}
    {...createStateAttrs({ selected, disabled })}
    {...(selected ? { [ACTIVE_COMPOSITE_ITEM]: "" } : {})}
    class={cn(tabBase, cls)}
    {...rest}
    id={deriveTabId(panelId)}>
    {children}
  </a>
);

const TabsContent: FC<TabsContentProps> = ({
  id,
  selected = false,
  disabled = false,
  class: cls,
  children,
  "data-slot": inherited,
  "aria-labelledby": ownLabelledBy,
  ...rest
}) => (
  <div
    id={id}
    role='tabpanel'
    data-slot={slotToken("tabs-content", inherited)}
    tabindex={selected ? 0 : -1}
    aria-labelledby={mergeIdRefs(ownLabelledBy, [deriveTabId(id)])}
    // A disabled tab's panel is plain `hidden`, which find-in-page cannot reveal before `mountTabs` runs.
    {...(selected ? {} : { hidden: disabled ? true : ("until-found" as const) })}
    {...createStateAttrs({ selected })}
    class={cn("focus-ring", cls)}
    {...rest}>
    {children}
  </div>
);

/** Compound tabs whose list is a single Tab stop with arrow-key navigation, selection following focus unless `activation="manual"`. @public */
export const Tabs = Object.assign(TabsRoot, { List: TabsList, Tab, Content: TabsContent });
