/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { createStateAttrs } from "../contracts/state-attrs";
import type { DialogNaming, PhysicalSide } from "../contracts/types";
import { createDialogParts, createDialogRootAttrs } from "./dialog-parts";
import type { DialogRootOwnProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type DrawerProps = DialogNaming & DrawerOwnProps;

interface DrawerOwnProps extends DialogRootOwnProps {
  /** Element id — the `commandfor` target named by `Drawer.Trigger` / `Drawer.Close`. */
  id: string;
  /** Viewport edge the panel is anchored to. */
  side?: PhysicalSide | undefined;
}

const drawerBase = cn("fixed z-40 m-0 flex-col border-field border-border bg-popover p-0 text-popover-foreground shadow-lg open:flex");

const DRAWER_AXIS: Record<PhysicalSide, string> = {
  left: "h-dvh max-h-none w-80 max-w-[85vw]",
  right: "h-dvh max-h-none w-80 max-w-[85vw]",
  top: "h-auto max-h-[85vh] w-full max-w-none",
  bottom: "h-auto max-h-[85vh] w-full max-w-none",
};

const DrawerRoot: FC<DrawerProps> = ({
  id,
  side = "left",
  label,
  labelledby,
  titled,
  alert,
  described,
  open,
  openModal,
  class: cls,
  children,
  "data-slot": inherited,
  "aria-describedby": describedBy,
  "aria-labelledby": ownLabelledBy,
  ...props
}) => (
  <dialog
    id={id}
    data-slot={slotToken("drawer", inherited)}
    {...createDialogRootAttrs(id, {
      label,
      labelledby,
      titled,
      alert,
      described,
      open,
      openModal,
      "aria-labelledby": ownLabelledBy,
      "aria-describedby": describedBy,
    })}
    class={cn(drawerBase, DRAWER_AXIS[side], cls)}
    {...createStateAttrs({ side })}
    {...props}>
    {children}
  </dialog>
);

/** Edge-anchored modal panel built on the native `<dialog>` and Invoker Commands APIs. @public */
export const Drawer = Object.assign(DrawerRoot, createDialogParts("drawer", "min-h-0 flex-1 overflow-y-auto px-6 py-5"));
