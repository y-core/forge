import { deriveDescriptionId, createNameAttrs, deriveTitleId } from "./naming";
import type { DialogAlertFlags } from "./types";

/** Resumable-scope name a `Dialog` asked to open modally stamps, resumed eagerly. @public */
export const DIALOG_SCOPE = "dialog";

// A marker rather than the `open` attribute: `open` means *non-modal* to the platform, so stamping
// it here would paint a dialog the CSS dresses with a backdrop it will never be given.
/** Marks a dialog the client scope opens with `showModal()` on resume. @public */
export const DIALOG_OPEN_MODAL_ATTR = "data-open-modal";

// The derived reference is reachable only through `titled`, which is the caller asserting the `.Title`
// it points at: emitted unconditionally it is a dangling IDREF, which names nothing at all.
/** How a `<dialog>` root is named — the caller's own name, else the reference derived from its `.Title`. @public */
export function createDialogNameAttrs(
  id: string,
  naming: { label?: string | undefined; labelledby?: string | undefined; titled?: true | undefined },
): Record<string, string> {
  const named = createNameAttrs(naming);
  if (Object.keys(named).length > 0) return named;
  return naming.titled === true ? { "aria-labelledby": deriveTitleId(id) } : {};
}

// Emitted on the caller's word, exactly as the title reference is: a description that resolves to
// nothing suppresses `aria-description` and `title` rather than merely being ignored.
/** The role, description reference and close mode a `<dialog>` root's alert flags decide. @internal */
export function dialogAlertAttrs(
  id: string,
  flags: DialogAlertFlags,
): { role: "alertdialog" | undefined; "aria-describedby": string | undefined; closedby: "closerequest" | "any" } {
  return {
    role: flags.alert ? "alertdialog" : undefined,
    "aria-describedby": flags.described ? deriveDescriptionId(id) : undefined,
    closedby: flags.alert ? "closerequest" : "any",
  };
}
