/** The scope name a dismissible or auto-dismissing `Toast` stamps and `ui/core/client` registers. @public */
export const TOAST_SCOPE = "toast";

/** The island-state key carrying a toast's auto-dismiss delay in milliseconds. @public */
export const TOAST_DURATION_KEY = "duration";

/** The scope name `Toast.Container` stamps, so the toasts it holds are announced. @public */
export const TOAST_CONTAINER_SCOPE = "toast-container";

/** The `data-slot` of a toast's container, of the block its announcement reads, and of its close button. @public */
export const TOAST_SLOTS: Readonly<Record<"container" | "body" | "close", string>> = {
  container: "toast-container",
  body: "toast-body",
  close: "toast-close",
};

/** The `data-slot` of one toast, which the container's announcement reads. @internal */
export const TOAST_SLOT = "toast";
