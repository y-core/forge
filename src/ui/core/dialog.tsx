/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import type { DialogNaming } from "../contracts/types";
import { createDialogParts, createDialogRootAttrs } from "./dialog-parts";
import type { DialogRootOwnProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type DialogProps = DialogNaming & DialogOwnProps;

interface DialogOwnProps extends DialogRootOwnProps {
  /** Element id — the `commandfor` target named by `Dialog.Trigger` / `Dialog.Close`. */
  id: string;
}

const DialogRoot: FC<DialogProps> = ({
  id,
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
    data-slot={slotToken("dialog", inherited)}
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
    class={cn("rounded-box border-field border-border bg-popover text-popover-foreground shadow-lg", cls)}
    {...props}>
    {children}
  </dialog>
);

/** Compound modal dialog built on the native `<dialog>` and Invoker Commands APIs. @public */
export const Dialog = Object.assign(DialogRoot, createDialogParts("dialog", "px-6 py-5"));
