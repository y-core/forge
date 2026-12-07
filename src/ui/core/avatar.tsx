/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, PropsWithChildren } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type AvatarImageProps = Omit<JSX.IntrinsicElements["img"], "children"> & { alt: string };

interface AvatarProps extends Omit<JSX.IntrinsicElements["span"], "children"> {
  size?: Size | undefined;
}

type AvatarFallbackProps = Omit<JSX.IntrinsicElements["span"], "children">;

const SIZE_CLASSES: Record<Size, string> = { sm: "size-8 text-xs", md: "size-10 text-sm", lg: "size-14 text-base" };

const AvatarRoot: FC<PropsWithChildren<AvatarProps>> = ({ size = "md", class: cls, children, "data-slot": inherited, ...rest }) => (
  <span
    data-slot={slotToken("avatar", inherited)}
    {...createPresentationAttrs({ size })}
    class={cn("relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted", SIZE_CLASSES[size], cls)}
    {...rest}>
    {children}
  </span>
);

const AvatarImage: FC<AvatarImageProps> = ({ class: cls, alt, "data-slot": inherited, ...props }) => (
  <img data-slot={slotToken("avatar-image", inherited)} class={cn("aspect-square size-full object-cover", cls)} alt={alt} {...props} />
);

const AvatarFallback: FC<PropsWithChildren<AvatarFallbackProps>> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <span
    data-slot={slotToken("avatar-fallback", inherited)}
    class={cn("flex size-full items-center justify-center font-medium text-muted-foreground", cls)}
    {...rest}>
    {children}
  </span>
);

/** A circular user avatar, with `Image` and `Fallback` subcomponents. @public */
export const Avatar = Object.assign(AvatarRoot, { Image: AvatarImage, Fallback: AvatarFallback });
