import { programmaticStop, removeRehomingFocus } from "./dismiss";

function rehomeTarget(root: HTMLElement): HTMLElement | null {
  // Not the next tabbable element, which would move the reader past content they have not read; not
  // `<body>`, where focus falls anyway and a stop written on it stays.
  const parent = root.parentElement;
  if (!parent || parent === parent.ownerDocument.body) return null;
  return programmaticStop(parent);
}

/** Removes a dismissible alert, rehoming focus first when its dismiss button holds it. @internal */
export function dismissAlert(root: HTMLElement): void {
  removeRehomingFocus(root, rehomeTarget);
}
