/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { CAROUSEL_STRIP_SLOT } from "../contracts/carousel-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import type { Size } from "../contracts/types";
import { Pagination } from "./pagination";
import type { CarouselSnap } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

interface CarouselRootProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  /** Accessible name; with it the root is a region announced as a carousel, without it a plain wrapper the strip sits in. */
  label?: string | undefined;
  /** Accessible name for the scrolling strip itself, which is a keyboard tab stop; defaults to `LABEL_DEFAULTS.carouselStrip`, never the root's `label`. */
  stripLabel?: string | undefined;
  children?: JSXNode | undefined;
}

interface CarouselItemProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  snap?: CarouselSnap | undefined;
  /** Accessible name; with it the slide announces itself as a slide, without it as a plain group. */
  label?: string | undefined;
  children?: JSXNode | undefined;
}

interface CarouselDotsProps extends Omit<JSX.IntrinsicElements["nav"], "children"> {
  /** The `id` of each item, in strip order — every dot is an anchor to one. */
  ids: readonly string[];
  /** Names one dot from its one-based position; defaults to a position after `LABEL_DEFAULTS.carouselSlide`. */
  slideLabel?: ((position: number) => string) | undefined;
  /** Zero-based index of the item on show. */
  current?: number | undefined;
  size?: Size | undefined;
  label?: string | undefined;
  /** Renders the row as a landmark; off by default. */
  landmark?: boolean | undefined;
}

const stripClass = cn(
  "flex snap-x snap-mandatory [scrollbar-width:thin] gap-4 overflow-x-auto overscroll-x-contain rounded-box motion-safe:scroll-smooth",
);
const itemClass = cn("w-full shrink-0");
const SNAP: Record<CarouselSnap, string> = { start: "snap-start", center: "snap-center" };

const CarouselRoot: FC<CarouselRootProps> = ({ label, stripLabel, class: cls, children, "data-slot": inherited, ...rest }) => (
  <div
    data-slot={slotToken("carousel", inherited)}
    // The role is what exposes the other two: a user agent drops `aria-roledescription` on an element
    // with no role, and `aria-label` is prohibited on `generic`.
    {...(label !== undefined ? { role: "region", "aria-roledescription": LABEL_DEFAULTS.carouselRoleDescription, "aria-label": label } : {})}
    class={cn("relative", cls)}
    {...rest}>
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1 requires a scrollable region to be a keyboard tab stop; the rule does not model overflow. */}
    <div data-slot={CAROUSEL_STRIP_SLOT} role='group' aria-label={stripLabel ?? LABEL_DEFAULTS.carouselStrip} tabindex={0} class={stripClass}>
      {children}
    </div>
  </div>
);

const CarouselItem: FC<CarouselItemProps> = ({ snap = "start", label, class: cls, children, "data-slot": inherited, ...rest }) => (
  <div
    data-slot={slotToken("carousel-item", inherited)}
    role='group'
    {...(label !== undefined ? { "aria-roledescription": LABEL_DEFAULTS.carouselSlideRoleDescription, "aria-label": label } : {})}
    class={cn(itemClass, SNAP[snap], cls)}
    {...rest}>
    {children}
  </div>
);

function currentIndex(current: number, count: number): number {
  if (!Number.isFinite(current) || count === 0) return 0;
  return Math.min(Math.max(Math.trunc(current), 0), count - 1);
}

const defaultSlideLabel = (position: number): string => `${LABEL_DEFAULTS.carouselSlide} ${position}`;

const CarouselDots: FC<CarouselDotsProps> = ({
  ids,
  current = 0,
  size = "sm",
  label = LABEL_DEFAULTS.carouselDots,
  slideLabel = defaultSlideLabel,
  landmark = false,
  class: cls,
  "data-slot": inherited,
  ...rest
}) => (
  <Pagination
    label={label}
    landmark={landmark}
    data-slot={slotToken("carousel-dots", inherited)}
    class={cn("mt-3 flex justify-center", cls)}
    {...rest}>
    {ids.map((id, index) => (
      <Pagination.Item
        href={`#${id}`}
        current={index === currentIndex(current, ids.length)}
        currentAs='location'
        size={size}
        aria-label={slideLabel(index + 1)}>
        {index + 1}
      </Pagination.Item>
    ))}
  </Pagination>
);

/** A scroll-snap strip of `Item` slides the platform scrolls, with an anchor-driven `Dots` row. @public */
export const Carousel = Object.assign(CarouselRoot, { Item: CarouselItem, Dots: CarouselDots });
